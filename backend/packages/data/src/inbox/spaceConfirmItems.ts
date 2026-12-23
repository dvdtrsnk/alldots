import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { EVENT_TIME_ZONE_PROPERTY_KEY, withZoneOfOtherTenant } from "../calendar/syncedEventFields.js";
import { assertDatabaseAppModuleOpen } from "../chokePoint/databaseGuards.js";
import { getDatabase, getDatabaseByKey, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { runItemDeletePreLockHooks } from "../chokePoint/hooks.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { collectCascadeRows } from "../chokePoint/itemSubtreeAccess.js";
import { itemDeleteWithClient } from "../chokePoint/itemTrash.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { assertRelationTargetLinkableWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { relationTargetBlock } from "../chokePoint/relationTargetState.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { listPropertiesByDatabase } from "../chokePoint/propertiesStore.js";
import { withTransaction } from "../db/pool.js";
import { collectSubpageTree } from "../docs/pageTrash.js";
import { ConflictError, ValidationError } from "../errors.js";
import { spacePersonalKeys } from "../personalValues/personalWriteGuard.js";
import { createActionQueueAffinity, type ActionQueueAffinity } from "../scheduler/actions.js";
import { findProjectVisibleToPerson } from "../scheduler/heartbeatRunScope.js";
import { COMPANIES_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../systemSettings.js";
import { requireActiveSpaceOwner } from "../tenancy/membershipsStore.js";
import type { DatabaseRow, ItemRow } from "../types.js";
import { CONFIRMING_USER_WRITER, confirmationResultOf, type ConfirmationResult } from "./proposalActions.js";
import type { ProposalStep } from "./proposalEnvelope.js";
import { assertValidStepProperties, withStepRef } from "./proposalEnvelopeValidation.js";
import { buildPageSectionBlocks, insertProposalPageSections } from "./proposalPageSections.js";
import { requireRelationPropertyId } from "./proposalItemOrigin.js";
import { projectRelationOf, withProject, type SpaceConfirmPlan } from "./proposalSpaceFit.js";
import { executeProposalSteps } from "./proposalSteps.js";
import { withTimesInSpace } from "./spaceConfirmTimes.js";

// The transactions a card's confirmation into a space, and its undo, make in the space.

export interface SpaceDestination {
  spaceId: string;
  projectId: string;
}

/** One transaction of the space, entered as its active owner: 404 for no active member, 403 `space_owner_required`. */
export async function inOwnedSpace<T>(
  pool: Pool,
  spaceId: string,
  userId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  await requireActiveSpaceOwner(pool, spaceId, userId);
  return runDetachedAsSystem("inbox-space-confirm", () =>
    runInSpace(spaceId, { userId, role: "owner", ownerOnly: true }, () => withTransaction(pool, work)),
  );
}

async function stepDatabase(client: PoolClient, step: ProposalStep): Promise<DatabaseRow> {
  const database = step.databaseKey === undefined ? null : await getDatabaseByKey(client, step.databaseKey);
  if (!database) throw new Error(`The space has no database for step '${step.ref}'`);
  return database;
}

/**
 * Refuses a project that is archived or not live in the space or that a disabled app module hides (400), a step whose
 * database is closed there (403 `app_module_disabled`), a value the space's database refuses and a company for a project
 * that has one, in the trash or not (409 `cardinality_violation`). Holds the project's row to the end of the
 * transaction, so it is not trashed before the items commit.
 */
export async function assertSpaceTakesPlan(
  client: PoolClient,
  plan: SpaceConfirmPlan,
  projectId: string,
): Promise<void> {
  const projects = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  if (!projects) throw new Error("The space has no Projects database");
  await itemsStore.lockItemById(client, projects.id, projectId);
  const project = await findProjectVisibleToPerson(client, projectId);
  if (project === null || relationTargetBlock(project, PROJECTS_MODULE_ID) !== null) {
    throw new ValidationError("'space.projectId' is no project of the space to link to", { field: "projectId" });
  }
  for (const step of plan.steps) {
    const database = await stepDatabase(client, step);
    await assertDatabaseAppModuleOpen(client, database.id);
    const properties = new Map(
      (await listPropertiesByDatabase(client, database.id)).map((property) => [property.key, property]),
    );
    const relationPropertyId = await requireRelationPropertyId(client, database.id, projectRelationOf(step));
    await withStepRef(step.ref, async () => {
      assertValidStepProperties(step.properties ?? {}, properties, database.id, null);
      await assertRelationTargetLinkableWithClient(
        client,
        { relationPropertyId, targetItemId: projectId },
        undefined,
        CONFIRMING_USER_WRITER,
      );
    });
  }
}

/** The reservation of the item a step creates; it outlives the stored answer of the request. */
function stepReservationKey(attemptId: string, ref: string): string {
  return `inboxSpaceConfirm:${attemptId}:${ref}`;
}

/** The version a result gets when its item was changed after the attempt; versions start at 1. */
const NO_ITEM_VERSION = "0";

export interface SpaceConfirmWrite extends SpaceDestination {
  attemptId: string;
  plan: SpaceConfirmPlan;
  /** The zone the card's wall-clock times are in. */
  personalZone: string;
  userId: string;
}

/** The items the attempt created, in the trash or not; empty when it created none or they are purged. */
async function findCreatedItems(client: PoolClient, write: SpaceConfirmWrite): Promise<Map<string, ItemRow>> {
  const created = new Map<string, ItemRow>();
  for (const step of write.plan.steps) {
    const database = await stepDatabase(client, step);
    const item = await itemsStore.findIdempotentReplay(
      client,
      database.id,
      stepReservationKey(write.attemptId, step.ref),
    );
    if (item) created.set(step.ref, item);
  }
  return created;
}

/**
 * Creates a step's item under its reservation, with its times as the space stores them. Values of personal properties
 * become the owner's own.
 */
async function createStepItem(
  client: PoolClient,
  write: SpaceConfirmWrite,
  step: ProposalStep,
  database: DatabaseRow,
  queueAffinity: ActionQueueAffinity,
): Promise<ItemRow> {
  const personalKeys = await spacePersonalKeys(client, await listPropertiesByDatabase(client, database.id));
  const entries = Object.entries(step.properties ?? {});
  const properties = await withTimesInSpace(
    database.ownerModuleId,
    Object.fromEntries(entries.filter(([key]) => !personalKeys.has(key))),
    { personal: write.personalZone, space: await getSystemTimezone(client) },
  );
  const personalValues = Object.fromEntries(entries.filter(([key, value]) => personalKeys.has(key) && value !== null));
  const options = {
    writer: CONFIRMING_USER_WRITER,
    actingUserId: write.userId,
    humanWriterUserId: write.userId,
    queueAffinity,
  };
  const input = {
    databaseId: database.id,
    properties,
    idempotencyKey: stepReservationKey(write.attemptId, step.ref),
  };
  const item = Object.hasOwn(properties, EVENT_TIME_ZONE_PROPERTY_KEY)
    ? await withZoneOfOtherTenant(() =>
        createItemWithClient(client, input, { ...options, allowedSystemKeys: [EVENT_TIME_ZONE_PROPERTY_KEY] }),
      )
    : await createItemWithClient(client, input, options);
  if (Object.keys(personalValues).length > 0) {
    await setPersonalValuesWithClient(client, { itemId: item.id, values: personalValues }, options);
  }
  return item;
}

async function projectLabel(client: PoolClient, projectId: string): Promise<string[]> {
  const [project] = await itemsStore.getItemsByIdsIncludingDeleted(client, [projectId]);
  return typeof project?.properties.name === "string" ? [project.properties.name] : [];
}

/** The results in the plan's order, the primary first. */
async function resultsOf(
  client: PoolClient,
  write: SpaceConfirmWrite,
  items: ReadonlyMap<string, ItemRow>,
  blockIds: string[],
  versionOf: (item: ItemRow) => string,
): Promise<ConfirmationResult[]> {
  const results: ConfirmationResult[] = [];
  for (const step of write.plan.steps) {
    const item = items.get(step.ref);
    if (!item) continue;
    const linkLabels: string[] = [];
    for (const target of Object.values(step.relations ?? {}).flat()) {
      const linked = typeof target === "string" ? undefined : items.get(target.ref);
      if (linked && typeof linked.properties.name === "string") linkLabels.push(linked.properties.name);
    }
    const result = await confirmationResultOf(client, {
      ref: step.ref,
      item,
      database: await stepDatabase(client, step),
      role: step.role,
      linkLabels: [...linkLabels, ...(await projectLabel(client, write.projectId))],
      followUp: null,
      blockIds: step.role === "primary" ? blockIds : [],
    });
    results.push({ ...result, spaceId: write.spaceId, version: versionOf(item) });
  }
  return results.sort((a, b) => Number(b.role === "primary") - Number(a.role === "primary"));
}

/**
 * Creates the attempt's items in the caller's transaction of the space, or answers those a run before it created: the
 * attempt's lock makes concurrent runs wait for each other, and an item in the trash counts as created. An item changed
 * since its creation then gets `NO_ITEM_VERSION`, which no undo accepts.
 */
export async function writeSpaceItems(client: PoolClient, write: SpaceConfirmWrite): Promise<ConfirmationResult[]> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
    `inboxSpaceConfirm:${write.attemptId}`,
  ]);
  const { plan, attemptId } = write;
  const earlier = await findCreatedItems(client, write);
  if (earlier.size > 0) {
    const blockIds = buildPageSectionBlocks(attemptId, plan.pageSections ?? []).map((block) => block.id);
    return resultsOf(client, write, earlier, blockIds, (item) =>
      item.updatedAt === item.createdAt ? item.version : NO_ITEM_VERSION,
    );
  }

  await assertSpaceTakesPlan(client, plan, write.projectId);
  const queueAffinity = createActionQueueAffinity();
  const executed = await executeProposalSteps(client, withProject(plan, write.projectId), {
    writer: CONFIRMING_USER_WRITER,
    actingUserId: write.userId,
    sourceInboxItemId: null,
    createItem: (step, database) => createStepItem(client, write, step, database, queueAffinity),
  });
  const blockIds =
    plan.pageSections === null
      ? []
      : await insertProposalPageSections(client, attemptId, executed.primaryItemId, plan.pageSections);
  const items = new Map(
    (await itemsStore.getItemsByIds(client, executed.createdItemIds)).map((item) => [item.id, item]),
  );
  const byRef = new Map<string, ItemRow>();
  for (const step of executed.executedSteps) {
    const item = items.get(step.itemId);
    if (!item) throw new Error(`Item ${step.itemId} disappeared during the confirmation into a space`);
    byRef.set(step.ref, item);
  }
  return resultsOf(client, write, byRef, blockIds, (item) => item.version);
}

/**
 * Trashes the items a confirmation created, in the caller's transaction of the space. All of them are locked in id order
 * first, after the locks a trash of their database takes before a row. One changed since, or one whose trash would take
 * along a live item the confirmation did not create, refuses with 409 `version_conflict`; one that is in the trash or
 * purged counts as undone. A company, one in the trash too, also loses its relation to the project, which would otherwise
 * refuse the company of the next confirmation.
 */
export async function trashSpaceItems(
  client: PoolClient,
  results: readonly ConfirmationResult[],
  { projectId, userId }: { projectId: string; userId: string },
): Promise<void> {
  const ids = [...new Set(results.map((result) => result.itemId))].sort();
  const databaseIds = new Map(
    (await itemsStore.getItemsByIdsIncludingDeleted(client, ids)).map((item) => [item.id, item.databaseId]),
  );
  for (const databaseId of [...new Set(databaseIds.values())].sort()) {
    const database = await getDatabase(client, databaseId);
    if (!database?.ownerModuleId) throw new Error(`Database ${databaseId} of a confirmation's item has no module`);
    for (const itemId of ids.filter((id) => databaseIds.get(id) === databaseId)) {
      await runItemDeletePreLockHooks(database.ownerModuleId, { client, database, itemId });
    }
  }
  const live = new Map<string, ItemRow>();
  for (const id of ids) {
    const databaseId = databaseIds.get(id);
    const item = databaseId === undefined ? null : await itemsStore.lockItemById(client, databaseId, id);
    if (item && item.deletedAt === null) live.set(id, item);
  }
  for (const result of results) {
    const item = live.get(result.itemId);
    if (!item) continue;
    const takesOthers = async () =>
      (await collectCascadeRows(client, item)).some((row) => row.deletedAt === null && !ids.includes(row.id)) ||
      (await collectSubpageTree(client, item.id)).length > 0;
    if (item.version !== result.version || (await takesOthers())) {
      throw new ConflictError("An item the confirmation wrote was changed since, so the undo would overwrite it", {
        itemId: result.itemId,
        databaseKey: result.databaseKey,
        label: result.label,
      });
    }
  }
  const companies = await getDatabaseByModuleId(client, COMPANIES_MODULE_ID);
  for (const id of ids) {
    if (!companies || databaseIds.get(id) !== companies.id) continue;
    await deleteRelationWithClient(
      client,
      {
        relationPropertyId: await requireRelationPropertyId(client, companies.id, "projects"),
        callerItemId: id,
        targetItemId: projectId,
      },
      undefined,
      CONFIRMING_USER_WRITER,
      userId,
    );
  }
  const queueAffinity = createActionQueueAffinity();
  for (const result of [...results].reverse()) {
    const item = live.get(result.itemId);
    if (!item) continue;
    await itemDeleteWithClient(client, item.databaseId, item.id, {
      queueAffinity,
      actingUserId: userId,
      writer: CONFIRMING_USER_WRITER,
    });
  }
}
