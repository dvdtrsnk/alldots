// The request that moves one item to a project of another tenant of the person: who may, what is refused, what the
// person is told before, and the start of the transfer. `dryRun` and the move are decided by the same function. An item
// moves from the personal tenant into a shared project, out of one into the personal tenant, and between two shared
// projects of one owner.
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { retryingTransientConflicts, withTransaction } from "../db/pool.js";
import { listUnfilledSourceThreads } from "../mail/sharedMail/sharedMailStore.js";
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from "../errors.js";
import { listProjectAncestorIds, lockProjectTree } from "../projects/projectTree.js";
import { spaceOwnerRequiredError } from "../tenancy/membershipsStore.js";
import { getSpaceProject } from "../tenancy/spaceProfilesStore.js";
import { getUserTenantBinding } from "../tenancy/tenantsStore.js";
import { listBlobReferences, listMailBlobIds } from "./blobReferences.js";
import {
  changeProject,
  detachableProjectIds,
  readItemKind,
  readItemSet,
  readSpaceFacts,
  requireLiveProject,
  type MovableKind,
  type SpaceFacts,
} from "./itemSet.js";
import { locateProject, type ProjectPlace } from "./locateProject.js";
import {
  itemsHeldIn,
  listPlaces,
  inPlace,
  personalPlace,
  type MovedItemUser,
  type TenantPlace,
} from "./locateMovedItem.js";
import { readPageSources } from "./pageDocs.js";
import { blobOwnerIds } from "./parts/files.js";
import { classifyEvents, eventsInTheWayOf } from "./parts/eventKinds.js";
import { needsOriginalsPrepared } from "./moveItemBetween.js";
import { readLeavingSet } from "./moveItemOut.js";
import { readEventsInTheWayBetween } from "./betweenEventsInTheWay.js";
import { listPageOwnerIds } from "./preparePages.js";
import { readContents, withSharedSubprojects, type OwnContents, type SharingContents } from "./preview.js";
import { handleProjectTransferTask } from "./transferJob.js";
import { TRANSFER_PARTS } from "./transferParts.js";
import { enqueueProjectTransfer } from "./transferQueue.js";
import {
  getTransfer,
  hasUnfinishedTransfer,
  insertItemTransfer,
  listPreparingTransfers,
  type ProjectTransfer,
} from "./transferStore.js";

/** How long the job of a move that the request makes itself leaves it alone. */
const REQUEST_RUNS_MS = 60_000;

export interface MoveItemInput {
  userId: string;
  itemId: string;
  /** `null` is the person's personal tenant without a project. */
  projectId: string | null;
  dryRun: boolean;
}

export type MoveItemResult =
  | { kind: "preview"; changesAudience: boolean; contents: SharingContents }
  /** Done; `place` is where the item is now. */
  | { kind: "moved"; place: TenantPlace }
  | { kind: "transfer"; transferId: string };

/** 409 `item_not_shareable`; `reason` is `null` for what no move takes. */
function notShareable(reason: string | null = null, events: readonly unknown[] = []): ConflictError {
  return new ConflictError("The item cannot be moved there", { reason, events }, "item_not_shareable");
}

const running = (itemId: string): ConflictError =>
  new ConflictError("The item is part of a transfer", { itemId }, "project_transfer_running");

interface Target {
  tenantId: string;
  /** The project of a space the item would go into. */
  shared: Extract<ProjectPlace, { kind: "shared" }> | null;
}

async function findSource(pool: Pool, user: MovedItemUser, itemId: string): Promise<TenantPlace> {
  for (const place of await listPlaces(pool, user)) {
    if ((await itemsHeldIn(pool, user, place, [itemId])).has(itemId)) return place;
  }
  throw new NotFoundError("Item not found", { itemId });
}

/**
 * The tenant the item would be in. A project the item's own tenant holds is found there, in a space made by hand too;
 * every other one among the person's projects.
 */
async function findTarget(
  pool: Pool,
  user: MovedItemUser,
  source: TenantPlace,
  projectId: string | null,
): Promise<Target> {
  if (projectId === null) return { tenantId: user.personalTenantId, shared: null };
  if ((await itemsHeldIn(pool, user, source, [projectId])).has(projectId)) {
    return { tenantId: source.tenantId, shared: null };
  }
  const place = await locateProject(pool, user.userId, projectId);
  return place.kind === "own" ? { tenantId: place.tenantId, shared: null } : { tenantId: place.spaceId, shared: place };
}

/**
 * The refusals of a move out of a space, in the order the person is told them. Its owner alone makes it, and one into
 * another space needs that one owned too.
 */
async function refuseOutOfSpace(
  pool: Pool,
  user: MovedItemUser,
  source: TenantPlace,
  target: Target,
  item: { itemId: string; kind: MovableKind | "notMovable" },
): Promise<void> {
  const { itemId } = item;
  const role = source.member?.role;
  if (role === "viewer")
    throw new ForbiddenError("You can only read this shared project", undefined, "space_read_only");
  // Between two shared projects the person has to own both.
  if (role !== "owner" || (target.shared !== null && target.shared.role !== "owner")) throw spaceOwnerRequiredError();
  const root = await inPlace(user, source, () => withTransaction(pool, (client) => getSpaceProject(client)));
  if (root?.id === itemId) {
    throw new ConflictError(
      "This is the shared project itself, which stays where it is",
      { projectId: itemId },
      "project_shared",
    );
  }
  await refuseWhileSharingChanges(pool, [source.tenantId, ...(target.shared ? [target.tenantId] : [])], itemId);
  // A space made by hand has no project to leave.
  if (!root || item.kind === "notMovable") throw notShareable();
}

async function refuseWhileSharingChanges(pool: Pool, spaceIds: readonly string[], itemId: string): Promise<void> {
  for (const spaceId of spaceIds) {
    if (await hasUnfinishedTransfer(pool, spaceId, { returnInPreparationOnly: false })) throw running(itemId);
  }
}

/** What the person's own tenant says about a move into `target`, read in the transaction of the caller. */
interface PersonalSide {
  /** The same move, already under way. */
  underWay: ProjectTransfer | null;
  /** Whether files or pages have to be prepared before the item can cross. */
  needsPreparation: boolean;
  contents: () => Promise<OwnContents>;
}

async function readPersonalSide(
  client: PoolClient,
  input: { itemId: string; spaceId: string; projectId: string; facts: SpaceFacts },
): Promise<PersonalSide> {
  const { itemId, spaceId, projectId, facts } = input;
  const item = await readItemSet(client, { itemId, spaceTenantId: spaceId, facts }, TRANSFER_PARTS);
  if (!item) throw notShareable();
  const { set } = item;
  const projects = await detachableProjectIds(client, item);
  for (const id of [...projects]) projects.push(...(await listProjectAncestorIds(client, id)));
  const preparing = await listPreparingTransfers(client, [...set.itemIds, ...projects]);
  const underWay =
    preparing.find(
      (transfer) =>
        transfer.direction === "item" && transfer.projectItemId === itemId && transfer.targetProjectId === projectId,
    ) ?? null;
  if (preparing.some((transfer) => transfer.id !== underWay?.id)) throw running(itemId);
  const classified = await classifyEvents(client, set.schema, set.itemIds);
  const inTheWay = await eventsInTheWayOf(client, classified);
  if (inTheWay) throw notShareable(inTheWay.reason, inTheWay.events);
  const needsPreparation =
    (await listBlobReferences(client, blobOwnerIds(set))).length > 0 ||
    (await readPageSources(client, await listPageOwnerIds(client, set))).length > 0;
  return { underWay, needsPreparation, contents: () => readContents(client, set, classified.series) };
}

interface IntoSpace {
  source: TenantPlace;
  target: Target & { shared: NonNullable<Target["shared"]> };
  facts: SpaceFacts;
}

interface OutOfSpace {
  source: TenantPlace;
  /** `null` for no project in the person's tenant. */
  projectId: string | null;
  /** The other space of theirs the item goes into; `null` for their own tenant. */
  into: IntoSpace["target"]["shared"] | null;
}

type Decision =
  | { kind: "sameTenant"; place: TenantPlace; itemKind: MovableKind }
  | ({ kind: "intoSpace" } & IntoSpace)
  | ({ kind: "outOfSpace" } & OutOfSpace);

/** Who may, between which tenants, and what is refused before the content of the item is looked at. */
async function decide(pool: Pool, user: MovedItemUser, input: MoveItemInput): Promise<Decision> {
  const { itemId } = input;
  const source = await findSource(pool, user, itemId);
  const itemKind = await inPlace(user, source, () => withTransaction(pool, (client) => readItemKind(client, itemId)));
  if (itemKind === null) throw new NotFoundError("Item not found", { itemId });
  const target = await findTarget(pool, user, source, input.projectId);
  if (source.tenantId === target.tenantId) {
    if (source.member?.role === "viewer") {
      throw new ForbiddenError("You can only read this shared project", undefined, "space_read_only");
    }
    if (itemKind === "notMovable") throw notShareable();
    const { projectId } = input;
    if (projectId !== null) {
      await inPlace(user, source, () => withTransaction(pool, (client) => requireLiveProject(client, projectId)));
    }
    return { kind: "sameTenant", place: source, itemKind };
  }
  const { shared } = target;
  if (shared?.role === "viewer") {
    throw new ForbiddenError("You can only read this shared project", undefined, "space_read_only");
  }
  if (source.member !== null) {
    await refuseOutOfSpace(pool, user, source, target, { itemId, kind: itemKind });
    const { projectId } = input;
    if (shared !== null) await refuseEventsBetween(pool, user, source.tenantId, itemId);
    else if (projectId !== null) {
      await runInTenant(user.personalTenantId, () =>
        withTransaction(pool, (client) => requireLiveProject(client, projectId)),
      );
    }
    return { kind: "outOfSpace", source, projectId, into: shared };
  }
  if (shared === null) throw new NotFoundError("Project not found", { projectId: input.projectId });
  await refuseWhileSharingChanges(pool, [shared.spaceId], itemId);
  if (itemKind === "notMovable") throw notShareable();
  const facts = await readSpaceFacts(pool, {
    personalTenantId: user.personalTenantId,
    spaceTenantId: shared.spaceId,
  });
  return { kind: "intoSpace", source, target: { ...target, shared }, facts };
}

/** A move between two spaces is refused for an Event that the person's calendars keep where it is. */
async function refuseEventsBetween(pool: Pool, user: MovedItemUser, spaceId: string, itemId: string): Promise<void> {
  const leaving = await runInTenant(spaceId, () =>
    withTransaction(pool, (client) => readLeavingSet(client, itemId, spaceId)),
  );
  if (!leaving) throw notShareable();
  const inTheWay = await readEventsInTheWayBetween(pool, user, spaceId, leaving.set.itemIds);
  if (inTheWay) throw notShareable(inTheWay.reason, inTheWay.events);
}

/**
 * Refuses a change of project for an item that waits to cross to another tenant, which would take it away afterwards. The
 * tree lock is the one the start of such a move holds.
 */
async function refuseWhileItemCrosses(client: PoolClient, itemId: string): Promise<void> {
  await lockProjectTree(client);
  const preparing = await listPreparingTransfers(client, [itemId]);
  if (preparing.some((transfer) => transfer.direction === "item")) throw running(itemId);
}

/** What a dry run answers for an item that stays in its tenant: what hangs on it, counted the same way. */
async function previewInTenant(
  pool: Pool,
  user: MovedItemUser,
  place: TenantPlace,
  itemId: string,
): Promise<OwnContents> {
  const facts: SpaceFacts = { copyProjectId: itemId, knownCopyIds: new Set(), presentCopyIds: new Set() };
  return inPlace(user, place, () =>
    withTransaction(pool, async (client) => {
      const item = await readItemSet(client, { itemId, spaceTenantId: place.tenantId, facts }, TRANSFER_PARTS);
      if (!item) throw notShareable();
      const { series } = await classifyEvents(client, item.set.schema, item.set.itemIds);
      return readContents(client, item.set, series);
    }),
  );
}

/**
 * Writes the transfer of the item, or returns the one that is already under way. The person's project tree lock is held
 * to the end, so of two moves at once the second sees what the first wrote.
 */
async function startTransfer(
  pool: Pool,
  user: MovedItemUser,
  itemId: string,
  { target, facts }: IntoSpace,
): Promise<{ transfer: ProjectTransfer; fresh: boolean; needsPreparation: boolean }> {
  const { spaceId, projectId } = target.shared;
  return runInTenant(user.personalTenantId, () =>
    retryingTransientConflicts(() =>
      withTransaction(pool, async (client) => {
        await lockProjectTree(client);
        const side = await readPersonalSide(client, { itemId, spaceId, projectId, facts });
        if (side.underWay) {
          return { transfer: side.underWay, fresh: false, needsPreparation: side.needsPreparation };
        }
        const transfer = await insertItemTransfer(client, {
          userId: user.userId,
          personalTenantId: user.personalTenantId,
          spaceTenantId: spaceId,
          sourceSpaceId: null,
          itemId,
          targetProjectId: projectId,
        });
        // A move the request makes itself is the job's only once the request has had its time.
        const runAt = side.needsPreparation ? undefined : new Date(Date.now() + REQUEST_RUNS_MS);
        await enqueueProjectTransfer(client, transfer.id, { runAt });
        return { transfer, fresh: true, needsPreparation: side.needsPreparation };
      }),
    ),
  );
}

/** The conversations among the items; a space holds only kept mail. */
async function listLiveThreadItems(client: PoolClient, itemIds: readonly string[]): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT t.item_id AS id FROM mail_threads t
       JOIN items i ON i.tenant_id = t.tenant_id AND i.id = t.item_id AND i.deleted_at IS NULL
      WHERE t.tenant_id = app_tenant_default() AND t.item_id = ANY($1::uuid[])`,
    [itemIds],
  );
  return rows.map((row) => row.id);
}

/** What the space says about a move out of it, read in the transaction of the caller. */
async function readSpaceSide(
  client: PoolClient,
  input: { itemId: string; spaceId: string; projectId: string | null },
): Promise<PersonalSide> {
  const { itemId, spaceId, projectId } = input;
  const leaving = await readLeavingSet(client, itemId, spaceId);
  if (!leaving) throw notShareable();
  const { item, set } = leaving;
  const projects = await detachableProjectIds(client, item);
  for (const id of [...projects]) projects.push(...(await listProjectAncestorIds(client, id)));
  const preparing = await listPreparingTransfers(client, [...set.itemIds, ...projects]);
  const underWay =
    preparing.find(
      (transfer) =>
        transfer.direction === "item" && transfer.projectItemId === itemId && transfer.targetProjectId === projectId,
    ) ?? null;
  if (preparing.some((transfer) => transfer.id !== underWay?.id)) throw running(itemId);
  const mailIds = [...set.itemIds, ...set.copiedMailIds];
  const needsPreparation =
    (await listBlobReferences(client, set.itemIds)).length > 0 ||
    (await listMailBlobIds(client, mailIds)).length > 0 ||
    (await listUnfilledSourceThreads(client, mailIds)).length > 0 ||
    (await readPageSources(client, set.itemIds)).length > 0;
  return {
    underWay,
    needsPreparation,
    // A way out locks no Event and connects none. A space holds no calendars or folders of mail to tell kinds by.
    contents: () => readContents(client, item.set, [], () => listLiveThreadItems(client, mailIds)),
  };
}

/**
 * Writes the transfer of an item that leaves its space, for the person's tenant or for another space of theirs, or returns the one already under way. The space's project tree
 * lock is held to the end, so of two moves at once the second sees what the first wrote.
 */
async function startWayOut(
  pool: Pool,
  user: MovedItemUser,
  itemId: string,
  { source, projectId, into }: OutOfSpace,
): Promise<{ transfer: ProjectTransfer; fresh: boolean; needsPreparation: boolean }> {
  const spaceId = source.tenantId;
  // The originals of copies are in the person's own tenant, which the transaction below does not enter.
  const fromOriginals =
    into !== null &&
    (await needsOriginalsPrepared(
      pool,
      { personalTenantId: user.personalTenantId, sourceSpaceId: spaceId, targetSpaceId: into.spaceId },
      itemId,
    ));
  return inPlace(user, source, () =>
    retryingTransientConflicts(() =>
      withTransaction(pool, async (client) => {
        await lockProjectTree(client);
        const side = await readSpaceSide(client, { itemId, spaceId, projectId });
        const needsPreparation = side.needsPreparation || fromOriginals;
        if (side.underWay) {
          return { transfer: side.underWay, fresh: false, needsPreparation };
        }
        const transfer = await insertItemTransfer(client, {
          userId: user.userId,
          personalTenantId: user.personalTenantId,
          spaceTenantId: into?.spaceId ?? spaceId,
          sourceSpaceId: spaceId,
          itemId,
          targetProjectId: projectId,
        });
        const runAt = needsPreparation ? undefined : new Date(Date.now() + REQUEST_RUNS_MS);
        // The job is the person's: one of the space would go with it.
        await runDetachedAsSystem("movedItems", () =>
          runInTenant(user.personalTenantId, () => enqueueProjectTransfer(client, transfer.id, { runAt })),
        );
        return { transfer, fresh: true, needsPreparation };
      }),
    ),
  );
}

/**
 * Moves the item to the project, or says what that would do with `dryRun`. A move without files and pages is done before this returns; one that could not
 * finish then, and one with them, goes on in the job of its transfer. The caller is in a system scope.
 *
 * Refused, with nothing written, in this order: `NotFoundError` for an item or project the person cannot read;
 * `space_read_only`; `space_owner_required`; `project_shared` for the root of a shared project;
 * `project_transfer_running`; `item_not_shareable`.
 */
export async function moveItemToProject(pool: Pool, input: MoveItemInput): Promise<MoveItemResult> {
  const binding = await getUserTenantBinding(pool, input.userId);
  if (binding?.status !== "active") throw new UnauthorizedError();
  const user: MovedItemUser = { userId: input.userId, personalTenantId: binding.tenantId };
  const { itemId } = input;
  const decision = await decide(pool, user, input);

  if (decision.kind === "sameTenant") {
    const { place, itemKind } = decision;
    if (!input.dryRun) {
      const change = { itemId, kind: itemKind, projectId: input.projectId, userId: input.userId };
      await inPlace(user, place, () =>
        retryingTransientConflicts(() =>
          withTransaction(pool, async (client) => {
            await refuseWhileItemCrosses(client, itemId);
            await changeProject(client, change);
          }),
        ),
      );
      return { kind: "moved", place };
    }
    await inPlace(user, place, () => withTransaction(pool, (client) => refuseWhileItemCrosses(client, itemId)));
    const own = await previewInTenant(pool, user, decision.place, itemId);
    return { kind: "preview", changesAudience: false, contents: await withSharedSubprojects(pool, user.userId, own) };
  }
  if (input.dryRun) {
    const own = await previewAcross(pool, user, itemId, decision);
    return { kind: "preview", changesAudience: true, contents: await withSharedSubprojects(pool, user.userId, own) };
  }
  const { transfer, fresh, needsPreparation } =
    decision.kind === "intoSpace"
      ? await startTransfer(pool, user, itemId, decision)
      : await startWayOut(pool, user, itemId, decision);
  if (fresh && !needsPreparation) {
    await handleProjectTransferTask(pool, { transferId: transfer.id });
    const state = (await getTransfer(pool, transfer.id))?.state;
    // A `settling` transfer has moved the item; its job finishes the rest.
    if (state === "done" || state === "settling") {
      return { kind: "moved", place: placeAfter(user, decision) };
    }
    if (state === "failed" || state === "cancelled") throw notShareable();
  }
  return { kind: "transfer", transferId: transfer.id };
}

async function previewAcross(
  pool: Pool,
  user: MovedItemUser,
  itemId: string,
  decision: Exclude<Decision, { kind: "sameTenant" }>,
): Promise<OwnContents> {
  if (decision.kind === "outOfSpace") {
    const { source, projectId } = decision;
    return inPlace(user, source, () =>
      withTransaction(pool, async (client) => {
        const side = await readSpaceSide(client, { itemId, spaceId: source.tenantId, projectId });
        return side.contents();
      }),
    );
  }
  const { spaceId, projectId } = decision.target.shared;
  return runInTenant(user.personalTenantId, () =>
    withTransaction(pool, async (client) => {
      const side = await readPersonalSide(client, { itemId, spaceId, projectId, facts: decision.facts });
      return side.contents();
    }),
  );
}

/** Where the item is once it has moved. */
function placeAfter(user: MovedItemUser, decision: Exclude<Decision, { kind: "sameTenant" }>): TenantPlace {
  if (decision.kind === "outOfSpace" && decision.into === null) return personalPlace(user);
  const shared = decision.kind === "intoSpace" ? decision.target.shared : decision.into;
  if (!shared) throw new Error("A move into a space names it");
  const { spaceId, role } = shared;
  return { tenantId: spaceId, member: { userId: user.userId, role } };
}
