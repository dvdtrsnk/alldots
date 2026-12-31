// The move of a shared project back from its space into its owner's personal tenant, and the search work after it. The
// lock order is the one of docs/architecture/transactions-and-side-effects.md.
import { ensurePagesDatabase, PAGES_MODULE_ID } from "../docs/pagesDatabase.js";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { enqueueRemindersResync } from "../calendar/remindersResync.js";
import { softDeleteItem } from "../chokePoint/itemsStore.js";
import { lockTrashPurge } from "../chokePoint/itemTrash.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError } from "../errors.js";
import { parseAddressListProperty } from "../mail/addressListParsing.js";
import { reindexPersonEmailsWithClaims } from "../mail/personEmailIndexStore.js";
import { settleProposalsOfReturnedProject } from "../inbox/proposalReferenceInvalidation.js";
import { EMAILS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { enqueueTenantSearchReindex } from "../search/itemSearchFanout.js";
import { CALENDARS_MODULE_ID } from "../seed/calendarsKeys.js";
import { PEOPLE_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { publishSyncReset } from "../sync/syncChangeLog.js";
import { beginTenantDeletion } from "../tenancy/deleteAccount.js";
import { endMembership, lockAllSpaceMemberships } from "../tenancy/membershipsStore.js";
import { deleteBlobIfUnreferenced } from "../blobs/blobsStore.js";
import { adoptBlobs, restorePreparations, rewriteBlobReferences } from "./blobReferences.js";
import { deleteCopies, listCopies, listCopyValues, type CopyValues } from "./copiesStore.js";
import { keepMovedIds, type MovedId, type MovedIdKind } from "./movedIdsStore.js";
import {
  createReturnedPages,
  foldCopies,
  noteDifferences,
  planReturnedPages,
  type CopyToFold,
  type FoldedCopies,
  type ReturnedPagePlan,
} from "./foldCopies.js";
import { logger } from "./logger.js";
import { moveBetweenOwnTenants, type TransferHalf } from "./moveBetweenOwnTenants.js";
import { insertRows } from "./movedRows.js";
import { deleteMovedCreateKeys } from "./movedCreateKeysStore.js";
import { deleteParkedRows, insertParkedRows, listParkedRows, type ReadParked } from "./parkedRowsStore.js";
import { bringAgent } from "./parts/agentReturn.js";
import { enqueueRollups } from "./parts/items.js";
import { enqueueMovedTaskJobs } from "./parts/series.js";
import { replaceIds } from "./parts/viewConfigTransfer.js";
import { restoreParked, Unrestored } from "./restoreParked.js";
import { restoreNewOwnersParent, restorePlaces } from "./restorePlaces.js";
import {
  deleteSharedProjectPlacesOfSpace,
  listSharedProjectPlaces,
  type SharedProjectPlace,
} from "../projects/sharedProjectPlacesStore.js";
import { bringPages, readWaitingOriginals } from "./returnPages.js";
import { COMPANIES_PROPERTY_KEY, insertReturnedValues } from "./returnedValuesStore.js";
import { settleReturnedValueLinks } from "./returnValueLinks.js";
import { insertReturnedEdges, readPointerEdges } from "./returnEdges.js";
import {
  foldedThreadIds,
  insertKeptMail,
  linkKeptThreads,
  planKeptMail,
  type KeptMailPlan,
  settleOwnThreadLinks,
  withoutKeptMailEdges,
} from "./returnMail.js";
import { addReturnedOptions, insertReturnedSchema, takeBackTrashedRows, type OptionKeys } from "./returnSchema.js";
import {
  endSharedHealthRecords,
  handBackHealthRecords,
  type EndedHealthRecords,
} from "./sharedHealthRecords/lifecycle.js";
import { takeSpaceContent, type ReturnedEdge, type ReturnedItem, type SpaceContent } from "./returnTake.js";
import {
  mapSystemIds,
  readSystemSchema,
  requireDatabaseId,
  requireDefinition,
  type SystemSchema,
} from "./systemSchema.js";
import { insertDiscarded, readPreparedBlobs, type PreparedBlob } from "./transferBlobsStore.js";
import { readPreparedPages, takeSharedPageItems } from "./transferPagesStore.js";
import { enqueueProjectTransfer } from "./transferQueue.js";
import { NotPreparedError } from "./transferStorage.js";
import type { TransferRun, TransferStep } from "./transferSteps.js";
import {
  recordRemovedMembers,
  recordUnrestored,
  settleTransfer,
  TransferFailedError,
  hasSharedSpace,
} from "./transferStore.js";
import { listUnclassified, listUnclassifiedTasks } from "./transferTables.js";

/** What only a space has; an item of a personal tenant carries none of it. */
const SPACE_ONLY_KEYS = ["assignees", "response", "timelineVisibility"];
const PRIVATE_NOTE_KEY = "privateNote";
const databaseRowSchema = z.object({ id: z.uuid() });

/**
 * Brings the project back, makes its space `deleting` and the transfer `settling`, all in one transaction. A space with
 * content no part can move ends the transfer; an owner whose account is not active leaves it `preparing`.
 */
export const moveBackFromSpace: TransferStep = {
  name: "moveBackFromSpace",
  async run(run) {
    try {
      await moveSpaceBack(run);
    } catch (error) {
      if (error instanceof NotPreparedError) {
        logger.info({ transferId: run.transfer.id, missing: error.message }, "Project is not prepared to come back");
        return;
      }
      if (error instanceof ConflictError && error.code === "project_not_shareable") {
        logger.info({ transferId: run.transfer.id, details: error.details }, "Project cannot be brought back yet");
        throw new TransferFailedError("project_not_shareable", { cause: error });
      }
      throw error;
    }
  },
};

/**
 * The move itself. A transfer that is `preparing` ends the space and settles; one that has moved already brings what a
 * write left in the space since, and changes neither the space nor the transfer.
 */
export async function moveSpaceBack({ pool, transfer, hold }: Pick<TransferRun, "pool" | "transfer" | "hold">) {
  const { unknown, waiting } = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, async (client) => ({
      unknown: [...(await listUnclassified(client)), ...listUnclassifiedTasks()],
      waiting: await readWaitingOriginals(client, transfer),
    })),
  );
  if (unknown.length > 0) throw new Error(`The move of a project does not know: ${unknown.join(", ")}`);
  const first = transfer.state === "preparing";
  let health: EndedHealthRecords | null = null;
  return moveBetweenOwnTenants(pool, transfer.id, {
    readHalf: async (half) => {
      await hold(half.client);
      await lockTrashPurge(half.client);
      // Before the content leaves: no copy of a health record comes to the owner.
      health = await endSharedHealthRecords(half.client, half.transfer.ownerUserId);
      const content = await takeSpaceContent(half, waiting);
      await publishSyncReset(half.client);
      if (first) await endSpace(half);
      return content;
    },
    writeHalf: async (half, content) => {
      if (!health) throw new Error("The read half of a move did not run");
      const places = first ? await takePlaces(half) : [];
      const { client: target, transfer: returning } = half;
      const ended = health;
      await bringContent(half, content, {
        first,
        places,
        parked: (table) => listParkedRows(target, returning.spaceTenantId, table),
        health: {
          owners: ended.owners,
          // Before the pointers become edges: a task linked to a copy is linked to its original again.
          handBack: () => handBackHealthRecords(target, returning.spaceTenantId, returning.personalTenantId, ended),
        },
      });
      const { client, transfer: moving } = half;
      await publishSyncReset(client);
      await enqueueRemindersResync(client, moving.personalTenantId);
      if (first) {
        // This run goes on with what is left; the job takes over at the end of its lease if it dies.
        await enqueueProjectTransfer(client, moving.id, { runAt: await settleTransfer(client, moving.id) });
      }
    },
  });
}

/** Ends every membership, then the space: a writer that waited finds no membership. */
async function endSpace({ client, transfer }: TransferHalf): Promise<void> {
  const memberships = await lockAllSpaceMemberships(client, transfer.spaceTenantId);
  const removed: string[] = [];
  for (const [userId, membership] of memberships) {
    if (membership.state !== "active") continue;
    await endMembership(client, transfer.spaceTenantId, userId, "removed");
    // The owner gets the project back.
    if (membership.role !== "owner") removed.push(userId);
  }
  await recordRemovedMembers(client, transfer.id, removed);
  await beginTenantDeletion(client, transfer.spaceTenantId);
}

/**
 * The owner's places of the project, deleted as they are read. The memberships are locked and ended by then, so no
 * write of a place is left behind.
 */
async function takePlaces({ client, transfer }: TransferHalf): Promise<SharedProjectPlace[]> {
  const places = await listSharedProjectPlaces(client, transfer.spaceTenantId);
  await deleteSharedProjectPlacesOfSpace(client, transfer.spaceTenantId);
  return places;
}

/** What the move of one item adds to the way back, where the space goes on. */
export interface LeavingItem {
  /** By a copy that stays in the space, the original it stands for in the tenant in scope. */
  originals: ReadonlyMap<string, string>;
  /**
   * Of the edges that came with the items, those whose ends are both in the tenant in scope once the items are in;
   * every other one becomes the owner's pointer.
   */
  splitEdges: (
    content: SpaceContent,
    ids: ReadonlyMap<string, string>,
    arriving: ReadonlySet<string>,
  ) => Promise<SpaceContent>;
  /** Without the rows that name what stayed in the space, once the items and databases are in. */
  prune: (content: SpaceContent, ids: ReadonlyMap<string, string>) => Promise<SpaceContent>;
  /** Puts the item into its project, before any other edge takes its place there. */
  attach: () => Promise<void>;
  /** Removes what was read of the parked rows, and the rows of the copies that folded. */
  forget: (foldedCopyIds: readonly string[], hiddenIds: readonly string[]) => Promise<void>;
}

export interface Arrival {
  /** Whether the content arrives with the move itself, not with a later look for late rows. */
  first: boolean;
  places: readonly SharedProjectPlace[];
  parked: ReadParked;
  health: {
    owners: EndedHealthRecords["owners"];
    handBack: () => Promise<void>;
  };
  leaving?: LeavingItem;
}

/** Puts what `takeSpaceContent` took into the owner's tenant in scope. */
export async function bringContent(
  half: TransferHalf,
  content: SpaceContent,
  { first, places, parked: readParked, health, leaving }: Arrival,
): Promise<void> {
  const { client, transfer } = half;
  const { ownerUserId, spaceTenantId } = transfer;
  // A member's subpage needs the owner's Pages database, which a tenant gets with its first subpage.
  const spacePages = content.schema.databases.get(PAGES_MODULE_ID);
  if (content.items.some((item) => item.database_id === spacePages)) await ensurePagesDatabase(client);
  const target = await readSystemSchema(client);
  const unrestored = new Unrestored();
  const systemIds = mapSystemIds(content.schema, target);
  await mapCalendarProjects(client, content.calendarProjectIds, systemIds);

  const options = await addReturnedOptions(client, content, target);
  const renamedColumns = await insertReturnedSchema(client, content, systemIds);
  const everyHidden = await listCopies(client, spaceTenantId, "database");
  // A space that goes on keeps the databases that did not leave, and what was hidden for them.
  const leavingDatabases =
    leaving && new Set(content.databases.map((row) => databaseRowSchema.parse(JSON.parse(row)).id));
  const hiddenDatabases = leavingDatabases
    ? new Map([...everyHidden].filter(([original]) => leavingDatabases.has(original)))
    : everyHidden;
  await takeBackTrashedRows(client, hiddenDatabases);

  const preparedBlobs = await readPreparedBlobs(client, transfer.id);
  const mail = await planKeptMail(client, content, ownerUserId);
  const blobIds = await adoptBlobs(client, blobsThatArrive(content, mail), preparedBlobs);
  const items = prepareItems(withBlobs(content, blobIds), target, options, ownerUserId);
  const fold = await foldReturnedCopies(client, spaceTenantId, items, content, transfer.projectItemId);
  const { originals: folded, addressed, originalsOfPages, plans, dropped, differences, persons } = fold;
  for (const [copy, original] of mail.folded) folded.set(copy, original);
  const arriving = items.filter((item) => !folded.has(item.id) && !dropped.has(item.id));
  const arrivingIds = arriving.map((item) => item.id);
  // A copy that leaves the space and does not fold is itself from here on, not its original.
  const stayingCopies = [...(leaving?.originals ?? [])].filter(([copy]) => !arrivingIds.includes(copy));
  const ids = new Map([...systemIds, ...stayingCopies, ...folded]);
  await insertItems(client, arriving, systemIds, ownerUserId);
  await createReturnedPages(client, plans, { title: projectNameOf(content, transfer.projectItemId), ownerUserId });
  const returnedPages = new Map(plans.map((plan) => [plan.copyId, plan.pageId]));
  await repointSubpages(client, arrivingIds, new Map([...folded, ...returnedPages]));
  const arrives = new Set(arrivingIds);
  await insertKeptMail(client, content.mail, mail, blobIds, requireDatabaseId(target, EMAILS_MODULE_ID));
  await restorePreparations(client, new Map([...content.preparations].filter(([itemId]) => arrives.has(itemId))));
  await rewriteBlobReferences(
    client,
    content.blobReferences.filter((reference) => arrives.has(reference.itemId)),
    blobIds,
  );
  const writtenRoots = plans.filter((plan) => plan.written);
  const documents = new Map(writtenRoots.map((plan) => [plan.copyId, plan.pageId]));
  await bringPages(client, {
    pages: content.pages,
    taken: content.docs,
    folded,
    returnedPages: documents,
    leftBehind: new Set([...dropped, ...fold.copies.filter((copyId) => !documents.has(copyId))]),
    originalsOfPages,
    arrivingIds,
    prepared: await readPreparedPages(client, transfer.id),
    ownerUserId,
    spaceTenantId,
    renameDocs: leaving !== undefined,
  });
  await noteDifferences(client, plans, differences);
  await parkPrivateNotes(
    client,
    spaceTenantId,
    items.filter((item) => folded.has(item.id) || !dropped.has(item.id)),
  );
  await indexEmailsOfPeople(client, target, [...arrivingIds, ...addressed]);
  const named = leaving ? await leaving.prune(content, ids) : content;
  await insertRest(client, named, ids, folded, new Set([...dropped].filter((id) => !folded.has(id))));
  await releaseUnusedBlobs(client, transfer.id, preparedBlobs);
  if (first && !leaving) await dropOriginalsOfPurgedItems(client, spaceTenantId);
  const parked = await restoreParked(client, { spaceTenantId, ids, arrivingIds }, unrestored, readParked);
  if (!leaving) await settleProposalsOfReturnedProject(client, spaceTenantId);

  await health.handBack();
  const left = leaving && new Set(arrivingIds);
  const droppedLinks = await settleOwnThreadLinks(client, spaceTenantId, content, mail, target, transfer, left);
  for (let i = 0; i < droppedLinks; i += 1) unrestored.add("pointers");
  // A pointer to a copy that folded left with it.
  const pointersTo = left && new Set([...left, ...folded.values()]);
  const pointers = await readPointerEdges(
    client,
    spaceTenantId,
    transfer.personalTenantId,
    folded,
    unrestored,
    pointersTo,
  );
  if (!leaving) await deleteMovedCreateKeys(client, spaceTenantId);
  await enqueueRollups(client);
  await leaving?.attach();
  const arrivingEdges = leaving ? await leaving.splitEdges(content, ids, new Set(arrivingIds)) : content;

  // Last, but for what follows from the edges: the cardinality trigger locks each relation of the owner until the commit.
  const { own, touching } = sortEdges(
    { ...content, edges: withoutKeptMailEdges(arrivingEdges.edges, mail, content.schema) },
    target,
    ids,
    new Set(arrivingIds),
    unrestored,
  );
  const others = [...touching, ...parked.edges];
  const linked = await insertReturnedEdges(
    client,
    { own, touching: others, pointers },
    transfer.projectItemId,
    unrestored,
  );
  await rememberLinkedCompanies(client, target, linked, persons, transfer.projectItemId);
  await restorePlaces(client, target, { rootItemId: transfer.projectItemId, arrivingIds, places, first });
  if (first && !(await hasSharedSpace(client, ownerUserId, spaceTenantId))) {
    const restore = { rootItemId: transfer.projectItemId, personalTenantId: transfer.personalTenantId, places };
    await restoreNewOwnersParent(client, target, restore, unrestored);
  }
  // A task that is in an event again takes its day from it.
  const hosted = tasksOfHostEdges(target, [...others, ...pointers]);
  await enqueueMovedTaskJobs(client, { itemIds: [...arrivingIds, ...hosted] }, hosted);
  for (const bring of content.partReturns) await bring(half, ids, readParked);
  await linkKeptThreads(client, content, mail, target, transfer.projectItemId);
  await settleReturnedValueLinks(client, parked.links);
  const trashAfter = transfer.trashAfter === true;
  await bringAgent(
    client,
    content.agent,
    {
      spaceTenantId,
      ownerUserId,
      trashAfter,
      itemIds: arrivingIds,
      systemIds,
      spaceLives: leaving !== undefined,
    },
    unrestored,
    readParked,
  );
  if (first && transfer.trashAfter) await trashProject(client, target, transfer.projectItemId);

  await recordUnrestored(client, transfer.id, unrestored.counts);
  const moved = movedIds(content, target, {
    systemIds,
    folded,
    documents,
    hiddenDatabases,
    blobIds,
    renamedOptions: options,
  });
  if (leaving) {
    // The space goes on and is asked for by its own words; only a page needs to say where it went.
    await keepMovedIds(
      client,
      spaceTenantId,
      moved.filter((row) => row.kind === "document"),
    );
    await leaving.forget(
      [...folded.keys()].filter((id) => content.items.some((item) => item.id === id)),
      [...hiddenDatabases.values()],
    );
    return;
  }
  await deleteParkedRows(client, spaceTenantId);
  // A device that still talks to the space names these.
  await keepMovedIds(client, spaceTenantId, [
    ...renamedColumns,
    ...moved,
    ...health.owners.map((owner): MovedId => ({
      kind: owner.file ? "file" : "item",
      scope: "",
      oldId: owner.copyId,
      newId: owner.originalId,
    })),
    ...foldedThreadIds(mail).map(([oldId, newId]): MovedId => ({ kind: "item", scope: "", oldId, newId })),
  ]);
  await deleteCopies(client, spaceTenantId);
  await deleteSharedProjectPlacesOfSpace(client, spaceTenantId);
}

/** Everything the space named that the owner's tenant names otherwise, but for the keys of columns. */
function movedIds(
  content: SpaceContent,
  target: SystemSchema,
  moved: {
    systemIds: ReadonlyMap<string, string>;
    /** Originals by copy. */
    folded: ReadonlyMap<string, string>;
    /** Returned pages by the copy whose document they took. */
    documents: ReadonlyMap<string, string>;
    /** Hidden copies by original database. */
    hiddenDatabases: ReadonlyMap<string, string>;
    /** The owner's blob by the space's. */
    blobIds: ReadonlyMap<string, string>;
    renamedOptions: OptionKeys;
  },
): MovedId[] {
  const id = (kind: MovedIdKind, oldId: string, newId: string): MovedId => ({ kind, scope: "", oldId, newId });
  const databases = new Set(content.schema.databases.values());
  const properties = new Set([...content.schema.properties.values()].map((property) => property.id));
  const definitions = new Set(
    [...content.schema.properties.values()].flatMap((property) => property.definition?.id ?? []),
  );
  const files = new Set(content.blobReferences.map((reference) => reference.itemId));
  const system = [...moved.systemIds].map(([oldId, newId]) =>
    id(
      databases.has(oldId)
        ? "database"
        : properties.has(oldId)
          ? "property"
          : definitions.has(oldId)
            ? "relationDefinition"
            : "item",
      oldId,
      newId,
    ),
  );
  const options = [...moved.renamedOptions].flatMap(([name, keys]) => {
    const property = content.schema.properties.get(name);
    if (!property || !target.properties.has(name)) return [];
    return [...keys].map(([oldId, newId]): MovedId => ({ kind: "optionKey", scope: property.id, oldId, newId }));
  });
  return [
    ...system,
    ...options,
    ...[...moved.folded].map(([copy, original]) => id(files.has(copy) ? "file" : "item", copy, original)),
    ...[...moved.hiddenDatabases].map(([original, hidden]) => id("database", hidden, original)),
    ...content.pages.map((page) => id("document", page.docId, moved.documents.get(page.itemId) ?? page.itemId)),
    ...[...moved.blobIds].map(([oldId, newId]) => id("blob", oldId, newId)),
  ];
}

/** The space's system project of the calendar stays behind; what hangs on it goes to the owner's own. */
export async function mapCalendarProjects(
  client: PoolClient,
  spaceProjects: readonly string[],
  ids: Map<string, string>,
): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT owner_project_item_id AS id FROM databases
      WHERE tenant_id = app_tenant_default() AND owner_module_id = $1 AND system AND owner_project_item_id IS NOT NULL`,
    [CALENDARS_MODULE_ID],
  );
  const own = rows[0];
  if (own) for (const id of spaceProjects) ids.set(id, own.id);
}

/** The blobs of the space but those only a message names that the owner has already. */
function blobsThatArrive(content: SpaceContent, mail: KeptMailPlan): SpaceContent["blobs"] {
  const named = new Set(content.blobReferences.map((reference) => reference.blobId));
  const folded = new Set<string>();
  for (const { messageItemId, blobId } of content.mail.attachments) {
    if (blobId !== null) (mail.folded.has(messageItemId) ? folded : named).add(blobId);
  }
  return content.blobs.filter((blob) => named.has(blob.id) || !folded.has(blob.id));
}

/** The content with each item naming the owner's blobs. */
export function withBlobs(content: SpaceContent, blobIds: ReadonlyMap<string, string>): SpaceContent {
  const items = new Map(content.items.map((item) => [item.id, { ...item, properties: { ...item.properties } }]));
  for (const reference of content.blobReferences) {
    const blobId = blobIds.get(reference.blobId);
    const item = items.get(reference.itemId);
    if (reference.in !== "properties" || blobId === undefined || !item) continue;
    const value = z.record(z.string(), z.unknown()).parse(item.properties[reference.key]);
    item.properties[reference.key] = { ...value, blobId };
  }
  return { ...content, items: [...items.values()] };
}

/** A copy that folded leaves the bytes made for it without a row naming them. */
async function releaseUnusedBlobs(
  client: PoolClient,
  transferId: string,
  prepared: ReadonlyMap<string, PreparedBlob>,
): Promise<void> {
  for (const blobId of [...prepared.values()].map((blob) => blob.newBlobId).sort()) {
    const key = await deleteBlobIfUnreferenced(client, blobId);
    if (key !== null) await insertDiscarded(client, transferId, key);
  }
}

/**
 * The originals still detached once every returned page has its own back are those of items purged in the space. They go
 * as the documents of a purged item do, so the trashed subpages under them can be restored or purged.
 */
async function dropOriginalsOfPurgedItems(client: PoolClient, spaceTenantId: string): Promise<void> {
  const itemIds = await takeSharedPageItems(client, spaceTenantId);
  await client.query("DELETE FROM docs WHERE tenant_id = app_tenant_default() AND detached_item_id = ANY($1::uuid[])", [
    itemIds,
  ]);
}

/** A page under a copy that folded stays under the original. */
async function repointSubpages(
  client: PoolClient,
  itemIds: readonly string[],
  folded: ReadonlyMap<string, string>,
): Promise<void> {
  if (folded.size === 0) return;
  await client.query(
    `UPDATE items SET properties = jsonb_set(properties, '{parentItemId}',
            to_jsonb($2::jsonb ->> lower(properties ->> 'parentItemId')))
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])
        AND $2::jsonb ? lower(properties ->> 'parentItemId')`,
    [itemIds, JSON.stringify(Object.fromEntries(folded))],
  );
}

export interface PreparedItem extends ReturnedItem {
  /** The keys that leave `properties`, and the values that come into it. */
  removed: readonly string[];
  set: Record<string, unknown>;
  changed: boolean;
  privateNote: unknown;
}

/** What each item gets on the way: the owner's personal values, renamed options, and without what only a space has. */
function prepareItems(
  content: SpaceContent,
  target: SystemSchema,
  options: OptionKeys,
  ownerUserId: string,
): PreparedItem[] {
  const names = new Map<string, string>();
  for (const [key, id] of content.schema.databases) names.set(id, key);
  const personal = new Map<string, Record<string, unknown>>();
  for (const value of content.memberValues) {
    if (value.userId !== ownerUserId) continue;
    personal.set(value.itemId, { ...personal.get(value.itemId), [value.propertyKey]: value.value });
  }
  return content.items.map((item) => {
    const databaseKey = names.get(item.database_id);
    const system = databaseKey !== undefined;
    const removed: string[] = [];
    const set: Record<string, unknown> = {};
    let privateNote: unknown = item.properties[PRIVATE_NOTE_KEY];
    if (system) {
      for (const key of [...SPACE_ONLY_KEYS, PRIVATE_NOTE_KEY]) if (key in item.properties) removed.push(key);
      for (const [key, value] of Object.entries(item.properties)) {
        const renamed = options.get(`${databaseKey}.${key}`);
        if (!renamed) continue;
        const next = renamedValue(value, renamed);
        if (!isDeepStrictEqual(next, value)) set[key] = next;
      }
    }
    for (const [key, value] of Object.entries(personal.get(item.id) ?? {})) {
      if (system && key === PRIVATE_NOTE_KEY) {
        privateNote = value;
        continue;
      }
      if (system && !target.properties.has(`${databaseKey}.${key}`)) continue;
      set[key] = value;
    }
    const changed =
      removed.length > 0 ||
      Object.keys(set).length > 0 ||
      [item.created_by, item.last_edited_by].some((userId) => userId !== null && userId !== ownerUserId);
    return { ...item, removed, set, changed, privateNote: system ? privateNote : undefined };
  });
}

function renamedValue(value: unknown, renamed: ReadonlyMap<string, string>): unknown {
  const one = (entry: unknown): unknown => (typeof entry === "string" ? (renamed.get(entry) ?? entry) : entry);
  return Array.isArray(value) ? value.map((entry: unknown) => one(entry)) : one(value);
}

function projectNameOf(content: SpaceContent, projectItemId: string): string {
  const name = z.string().safeParse(content.items.find((item) => item.id === projectItemId)?.properties.name);
  return name.success ? name.data : "";
}

interface ReturnedFold extends FoldedCopies {
  originalsOfPages: Map<string, string>;
  /** The copies of people and companies that folded. */
  copies: string[];
  /** The originals of people among them. */
  persons: Set<string>;
  plans: ReturnedPagePlan[];
  dropped: Set<string>;
}

/**
 * Folds the copies of people, companies and files among the returned items into their originals; `originals` lists them
 * and the subpage copies that stay behind, by copy.
 */
async function foldReturnedCopies(
  client: PoolClient,
  spaceTenantId: string,
  items: readonly PreparedItem[],
  content: SpaceContent,
  projectItemId: string,
): Promise<ReturnedFold> {
  const originals = new Map<string, string>();
  const people = await listCopies(client, spaceTenantId, "person");
  for (const [original, copy] of [...people, ...(await listCopies(client, spaceTenantId, "company"))]) {
    originals.set(copy, original);
  }
  const made = await listCopyValues(client, spaceTenantId);
  const copies: CopyToFold[] = items.flatMap((item) => {
    const originalId = originals.get(item.id);
    if (originalId === undefined) return [];
    const taken = made.get(item.id);
    if (!taken) throw new Error("A copy of a person or company has no values it was made with");
    const values = { ...item.properties, ...item.set };
    for (const key of item.removed) delete values[key];
    // Only what a member changed: what the copy still has as it was taken, or got from an offer whose confirmation is
    // still to come, says nothing about the original.
    for (const key of Object.keys(values)) {
      // Read before the way back renames an option; the owner's personal values are not in `properties`.
      // The offer is in the owner's words, `values` after the way back renamed an option.
      const asTaken = key in item.properties && isDeepStrictEqual(item.properties[key], taken.base?.[key]);
      const asOffered = taken.offer !== null && key in taken.offer && isDeepStrictEqual(values[key], taken.offer[key]);
      if (asTaken || asOffered) delete values[key];
    }
    return [{ copyId: item.id, originalId, values }];
  });
  const folded = await foldCopies(client, copies, projectItemId);
  const records = new Map(folded.originals);

  const pageCopies = await listCopies(client, spaceTenantId, "page");
  const { pages: plans, dropped } = planReturnedPages({
    items,
    folded: records,
    differences: folded.differences,
    written: new Set(content.pages.filter((page) => page.written).map((page) => page.itemId)),
    pageCopies: new Set(pageCopies.values()),
  });

  // A subpage copy that stays behind is its original to whoever names it; a copied file folds only as it was copied and
  // with nothing recorded about it.
  const originalsOfPages = await originalsStillThere(
    client,
    new Map([...pageCopies].filter(([, copy]) => dropped.has(copy))),
    items,
  );
  const files = await originalsStillThere(client, await listCopies(client, spaceTenantId, "file"), items);
  // As the space holds them, before the blobs were renamed for this tenant.
  const written = new Map(content.items.map((item) => [item.id, item.properties]));
  for (const item of items) {
    const file = files.get(item.id);
    if (file === undefined || content.recordedIds.has(item.id)) continue;
    const properties = written.get(item.id) ?? item.properties;
    if (isAsCopied(properties, item.removed, made.get(item.id))) folded.originals.set(item.id, file);
  }
  for (const [copy, original] of originalsOfPages) folded.originals.set(copy, original);
  const persons = new Set([...people.keys()].filter((original) => [...records.values()].includes(original)));
  return { ...folded, originalsOfPages, copies: [...records.keys()], persons, plans, dropped };
}

/** The companies the fold linked to the owner's people, which a copy for another project leaves out. */
async function rememberLinkedCompanies(
  client: PoolClient,
  target: SystemSchema,
  linked: readonly ReturnedEdge[],
  persons: ReadonlySet<string>,
  projectId: string,
): Promise<void> {
  const property = target.properties.get(`${PEOPLE_MODULE_ID}.${COMPANIES_PROPERTY_KEY}`);
  const definition = property?.definition;
  if (!property || !definition) throw new Error("The owner has no companies of a person");
  await insertReturnedValues(
    client,
    projectId,
    linked
      .filter((edge) => edge.definitionId === definition.id)
      .map((edge) => (definition.side === "a" ? [edge.itemA, edge.itemB] : [edge.itemB, edge.itemA]))
      .flatMap(([itemId, companyId]) =>
        itemId !== undefined && persons.has(itemId) ? [{ itemId, propertyId: property.id, value: companyId }] : [],
      ),
  );
}

/** Of the copies among `items`, those whose original the owner still has; returns the originals by copy. */
async function originalsStillThere(
  client: PoolClient,
  copies: ReadonlyMap<string, string>,
  items: readonly PreparedItem[],
): Promise<Map<string, string>> {
  const returned = new Set(items.map((item) => item.id));
  const present = [...copies].filter(([, copy]) => returned.has(copy));
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND deleted_at IS NULL
      ORDER BY id FOR NO KEY UPDATE`,
    [present.map(([original]) => original)],
  );
  const there = new Set(rows.map((row) => row.id));
  return new Map(present.filter(([original]) => there.has(original)).map(([original, copy]) => [copy, original]));
}

/** Whether every value of a copy is the one it was made with. */
function isAsCopied(
  written: Readonly<Record<string, unknown>>,
  removed: readonly string[],
  copy: CopyValues | undefined,
): boolean {
  const base = copy?.base;
  if (!base) throw new Error("A copy of a file has no values it was made with");
  const values: Record<string, unknown> = { ...written };
  for (const key of removed) delete values[key];
  const copied = { ...base };
  for (const key of [...SPACE_ONLY_KEYS, PRIVATE_NOTE_KEY]) delete copied[key];
  return isDeepStrictEqual(values, copied);
}

export async function insertItems(
  client: PoolClient,
  items: readonly PreparedItem[],
  systemIds: ReadonlyMap<string, string>,
  ownerUserId: string,
): Promise<void> {
  const by = <T>(value: (item: PreparedItem) => T): string =>
    JSON.stringify(Object.fromEntries(items.map((item) => [item.id, value(item)])));
  await insertRows(
    client,
    "items",
    items.map((item) => item.row),
    {
      database_id: "coalesce(($2::jsonb ->> x.database_id::text)::uuid, x.database_id)",
      properties: `(x.properties - ARRAY(SELECT jsonb_array_elements_text($3::jsonb -> x.id::text)))
        || ($4::jsonb -> x.id::text)`,
      // Only values the server computes stand there; the jobs of the target compute them again.
      computed: "'{}'::jsonb",
      created_by: "CASE WHEN x.created_by = $5::uuid THEN x.created_by END",
      last_edited_by: "CASE WHEN x.last_edited_by = $5::uuid THEN x.last_edited_by END",
      version: "x.version + CASE WHEN x.id = ANY($6::uuid[]) THEN 1 ELSE 0 END",
      updated_at: "CASE WHEN x.id = ANY($6::uuid[]) THEN now() ELSE x.updated_at END",
    },
    [
      JSON.stringify(Object.fromEntries(systemIds)),
      by((item) => item.removed),
      by((item) => item.set),
      ownerUserId,
      items.filter((item) => item.changed).map((item) => item.id),
    ],
  );
}

/** The owner's private notes wait for the next sharing: a personal tenant has no property for them. */
async function parkPrivateNotes(
  client: PoolClient,
  spaceTenantId: string,
  items: readonly PreparedItem[],
): Promise<void> {
  await insertParkedRows(
    client,
    spaceTenantId,
    "private_notes",
    items.flatMap((item) => {
      if (item.privateNote === undefined || item.privateNote === null) return [];
      return [{ itemId: item.id, row: JSON.stringify({ item_id: item.id, value: item.privateNote }) }];
    }),
  );
}

/** Mail finds people by an index of their addresses, which the rows written by the move are not in yet. */
export async function indexEmailsOfPeople(
  client: PoolClient,
  target: SystemSchema,
  itemIds: readonly string[],
): Promise<void> {
  const { rows } = await client.query<{ id: string; emails: unknown }>(
    `SELECT id, properties -> 'emails' AS emails FROM items
      WHERE tenant_id = app_tenant_default() AND database_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL
      ORDER BY id`,
    [requireDatabaseId(target, PEOPLE_MODULE_ID), itemIds],
  );
  for (const person of rows) {
    const { claimed } = await reindexPersonEmailsWithClaims(client, person.id, parseAddressListProperty(person.emails));
    if (claimed.length === 0) continue;
    await enqueueJob(
      client,
      CORE_TASK_NAMES.MAIL_LINK_PERSON_EMAILS,
      { personId: person.id },
      { jobKey: `mail-link-person-emails:${person.id}` },
    );
  }
}

const viewRowSchema = z.object({
  id: z.uuid(),
  database_id: z.uuid().nullable(),
  config: z.record(z.string(), z.unknown()),
});
const itemIdRowSchema = z.object({ item_id: z.uuid() });
const linkRowSchema = z.object({ id: z.uuid(), item_id: z.uuid() });
const sourceRowSchema = z.object({ link_id: z.uuid() });

/** Views, series, create keys, value links, grants and provenance of the returned items; `gone` name none of them. */
export async function insertRest(
  client: PoolClient,
  content: SpaceContent,
  ids: ReadonlyMap<string, string>,
  folded: ReadonlyMap<string, string>,
  gone: ReadonlySet<string>,
): Promise<void> {
  const named = (rows: readonly string[]): string[] => rows.filter((row) => ![...gone].some((id) => row.includes(id)));
  const map = JSON.stringify(Object.fromEntries(ids));
  const toOriginal = (row: string): string => {
    let next = row;
    for (const [copy, original] of folded) next = next.replaceAll(copy, original);
    return next;
  };

  const configs: Record<string, unknown> = {};
  for (const row of content.views) {
    const view = viewRowSchema.parse(JSON.parse(row));
    configs[view.id] = replaceIds(view.config, ids);
  }
  await insertRows(
    client,
    "views",
    content.views,
    {
      database_id: "coalesce(($2::jsonb ->> x.database_id::text)::uuid, x.database_id)",
      config: "coalesce($3::jsonb -> x.id::text, x.config)",
      // A database has one default view; the owner's stays it.
      is_default: `x.is_default AND NOT EXISTS (SELECT 1 FROM views v WHERE v.tenant_id = app_tenant_default()
        AND v.database_id = coalesce(($2::jsonb ->> x.database_id::text)::uuid, x.database_id) AND v.is_default)`,
    },
    [map, JSON.stringify(configs)],
  );
  await insertRows(client, "view_items", named(content.viewItems.map(toOriginal)), {}, [], "skip");
  await insertRows(client, "task_recurrence", content.series);
  await insertRows(client, "project_kept_dates", content.keptDates);
  await insertRows(
    client,
    "idempotency_keys",
    named(content.createKeys.map(toOriginal)),
    { database_id: "coalesce(($2::jsonb ->> x.database_id::text)::uuid, x.database_id)" },
    [map],
    "skip",
  );

  // The values of a folded copy are read from its original again.
  const links = content.valueLinks.map((row) => ({ row, link: linkRowSchema.parse(JSON.parse(row)) }));
  const kept = links.filter(({ link }) => !folded.has(link.item_id) && !gone.has(link.item_id));
  const keptLinks = new Set(kept.map(({ link }) => link.id));
  await insertRows(
    client,
    "value_links",
    kept.map(({ row }) => row),
  );
  await insertRows(
    client,
    "value_link_sources",
    content.valueLinkSources
      .filter((row) => keptLinks.has(sourceRowSchema.parse(JSON.parse(row)).link_id))
      .map(toOriginal),
    {},
    [],
    "skip",
  );
  await insertRows(
    client,
    "agent_database_grants",
    content.grants,
    { database_id: "coalesce(($2::jsonb ->> x.database_id::text)::uuid, x.database_id)" },
    [map],
    "skip",
  );
  await insertRows(
    client,
    "item_origins",
    named(content.origins).filter((row) => !folded.has(itemIdRowSchema.parse(JSON.parse(row)).item_id)),
    {},
    [],
    "skip",
  );
  await insertRows(client, "project_mail_signals", content.signals, {}, [], "skip");
  await insertRows(client, "idempotent_responses", content.responses, {}, [], "skip");
}

/**
 * The edges that came with the space: between two returned items, which stayed consistent there, or reaching an item the
 * owner had already. An edge of a relation a personal tenant does not have cannot be restored.
 */
function sortEdges(
  content: SpaceContent,
  target: SystemSchema,
  ids: ReadonlyMap<string, string>,
  arriving: ReadonlySet<string>,
  unrestored: Unrestored,
): { own: ReturnedEdge[]; touching: ReturnedEdge[] } {
  const made = new Set(content.definitions.map((row) => z.object({ id: z.uuid() }).parse(JSON.parse(row)).id));
  const known = new Set([...target.properties.values()].flatMap((property) => property.definition?.id ?? []));
  const own: ReturnedEdge[] = [];
  const touching: ReturnedEdge[] = [];
  for (const edge of content.edges) {
    const definitionId = ids.get(edge.definitionId) ?? edge.definitionId;
    if (!made.has(definitionId) && !known.has(definitionId)) {
      unrestored.add("item_relations");
      continue;
    }
    const mapped = {
      ...edge,
      definitionId,
      itemA: ids.get(edge.itemA) ?? edge.itemA,
      itemB: ids.get(edge.itemB) ?? edge.itemB,
    };
    const within = arriving.has(mapped.itemA) && arriving.has(mapped.itemB);
    (within ? own : touching).push(mapped);
  }
  return { own, touching };
}

export function tasksOfHostEdges(target: SystemSchema, edges: readonly ReturnedEdge[]): string[] {
  const hostEvents = requireDefinition(target, "tasks.hostEvents");
  return edges
    .filter((edge) => edge.definitionId === hostEvents.id)
    .map((edge) => (hostEvents.side === "a" ? edge.itemA : edge.itemB));
}

/**
 * Only the project's row, as the ordinary trash of a project leaves its subprojects and content live. No delete hook
 * runs, so nothing is pushed, mailed or cancelled.
 */
async function trashProject(client: PoolClient, target: SystemSchema, projectItemId: string): Promise<void> {
  const trashed = await softDeleteItem(client, requireDatabaseId(target, PROJECTS_MODULE_ID), projectItemId);
  if (!trashed) throw new Error("The returned project is not there to trash");
}

/** Queues the search documents of everything the owner has, which includes what came back. */
export const queueSearchAfterReturn: TransferStep = {
  name: "queueSearchAfterReturn",
  async run({ pool, transfer, hold }) {
    await runInTenant(transfer.personalTenantId, () =>
      withTransaction(pool, async (client) => {
        await hold(client);
        await enqueueTenantSearchReindex(client);
      }),
    );
  },
};
