// The move of one item from a space of its person into another of theirs, in one transaction of three steps: the space
// it leaves takes it out, the person's own tenant keeps the books, the space it comes to writes it. Both spaces are
// locked in the order of their ids before any of the three reads, so that moves in opposite directions end.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { getSelfPersonId } from "../selfPerson.js";
import { enqueueRemindersResync } from "../calendar/remindersResync.js";
import { withTransaction } from "../db/pool.js";
import { keepMovedIds } from "./movedIdsStore.js";
import { readPageSources } from "./pageDocs.js";
import {
  deleteSharedProjectPlace,
  listSharedProjectPlaces,
  saveSharedProjectPlaces,
} from "../projects/sharedProjectPlacesStore.js";
import { rekeySpaceHandoffs } from "../semp/sempSpaceHandoffsStore.js";
import { COMPANIES_MODULE_ID, FILES_MODULE_ID, PEOPLE_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { publishSyncReset } from "../sync/syncChangeLog.js";
import { judgeEventsInTheWay, readEventsInTheWayBetween } from "./betweenEventsInTheWay.js";
import { bookEventsBetween, takeEventsBetween, type TakenEventsBetween } from "./betweenEvents.js";
import { listCopies, rekeyCopies } from "./copiesStore.js";
import { FoldedPointerError, insertBetween, type Books } from "./insertBetween.js";
import { readSpaceFacts, type SpaceFacts } from "./itemSet.js";
import { logger } from "./logger.js";
import { moveBetweenOwnTenants, type TransferHalf } from "./moveBetweenOwnTenants.js";
import {
  fetchLeavingKeptBodies,
  readLeavingSet,
  readOriginals,
  removeLeftMemberMailLinks,
  takeItem,
  type Taken,
} from "./moveItemOut.js";
import { rekeyMovedCreateKeys } from "./movedCreateKeysStore.js";
import { rekeyParkedRows } from "./parkedRowsStore.js";
import { bringNotifications, pointNotificationsToSpace } from "./parts/agentNotifications.js";
import { relinkMovedHeartbeats } from "./parts/agent.js";
import { finishHandoffs } from "./parts/agentReturn.js";
import { readEdgesOfCopies } from "./parts/edges.js";
import { readCopies, readUsedOptions, recordCompanyEdges } from "./parts/items.js";
import {
  foldPointedItems,
  insertPersonalSpaceLinks,
  listPointedSpaceItems,
  repointPersonalSpaceLinks,
  type PersonalSpaceLinkInput,
} from "./personalSpaceLinksStore.js";
import { listBlobReferences, readPreparations, readSourceBlobs } from "./blobReferences.js";
import { takeCopiedPages } from "./parts/pages.js";
import { copyBlobs } from "./prepareBlobs.js";
import { copiedOwnerIds } from "./preparePages.js";
import { listLinked, type ProjectSet } from "./projectSet.js";
import { handBackLeftHealthRecords } from "./sharedHealthRecords/lifecycle.js";
import { addShownProjects } from "./sharedHealthRecords/store.js";
import { lockSharing } from "./sharedHealthRecords/follow.js";
import { ProjectSetChangedError, refreshCopyMap, SET_ATTEMPTS } from "./shareMove.js";
import { mapSystemIds, readSystemSchema, requireDatabaseId, type SystemSchema } from "./systemSchema.js";
import { insertDiscarded, readPreparedBlobs } from "./transferBlobsStore.js";
import {
  deleteSharedPagesOfItems,
  deletePreparedPages,
  readPreparedPages,
  savePreparedPage,
  type PreparedPage,
} from "./transferPagesStore.js";
import { enqueueProjectTransfer } from "./transferQueue.js";
import { listUnclassified, listUnclassifiedTasks } from "./transferTables.js";
import {
  appendToOriginal,
  listDetachedDocs,
  readSpacePages,
  readWholeState,
  type WaitingOriginal,
} from "./returnPages.js";
import { NotPreparedError } from "./transferStorage.js";
import type { TransferRun, TransferStep } from "./transferSteps.js";
import { blockedCode, settleTransfer, TransferFailedError } from "./transferStore.js";

function spacesOf({ transfer }: TransferRun): { sourceSpaceId: string; targetSpaceId: string } {
  if (transfer.sourceTenantId === null) throw new Error("A move between two spaces names the one the item leaves");
  return { sourceSpaceId: transfer.sourceTenantId, targetSpaceId: transfer.spaceTenantId };
}

/** A step of a move out of a space, made for the space the item leaves. */
function atSource(step: TransferStep): TransferStep {
  return {
    name: step.name,
    run: (run) => step.run({ ...run, transfer: { ...run.transfer, spaceTenantId: spacesOf(run).sourceSpaceId } }),
  };
}

export const fetchKeptBodiesBetween = atSource(fetchLeavingKeptBodies);

export const removeMemberMailLinksBetween = atSource(removeLeftMemberMailLinks);

/**
 * Copies the files of what leaves one space for the other, which both stay usable meanwhile. Nothing is copied for a
 * person who does not own both, or while an Event stands in the way.
 */
export const prepareContentBetween: TransferStep = {
  name: "prepareContentBetween",
  async run(run) {
    const { pool, transfer } = run;
    const { sourceSpaceId, targetSpaceId } = spacesOf(run);
    await runInTenant(transfer.personalTenantId, () =>
      withTransaction(pool, async (client) => {
        for (const spaceId of [sourceSpaceId, targetSpaceId].sort()) {
          if ((await lockSharing(client, spaceId, transfer.ownerUserId)) !== "owner") {
            throw new TransferFailedError("space_closed");
          }
        }
      }),
    );
    const leaving = await runInTenant(sourceSpaceId, () =>
      withTransaction(pool, (client) => readLeavingSet(client, transfer.projectItemId, sourceSpaceId)),
    );
    if (!leaving) throw new TransferFailedError("project_unavailable");
    const user = { userId: transfer.ownerUserId, personalTenantId: transfer.personalTenantId };
    const inTheWay = await readEventsInTheWayBetween(pool, user, sourceSpaceId, leaving.set.itemIds);
    if (inTheWay) throw new TransferFailedError(blockedCode(inTheWay));
    const tenants = { sourceTenantId: sourceSpaceId, targetTenantId: targetSpaceId };
    await copyBlobs(run, tenants, [...leaving.set.itemIds, ...leaving.set.copiedMailIds]);
    // The take may copy these anew from their originals, whose files the space they go to needs.
    const fromOwn = { sourceTenantId: transfer.personalTenantId, targetTenantId: targetSpaceId };
    const places = { personalTenantId: transfer.personalTenantId, sourceSpaceId, targetSpaceId };
    await copyBlobs(run, fromOwn, await listLinkedOriginals(pool, places, leaving.set.itemIds));
    await prepareLeftDocs(run, leaving.set.itemIds);
  },
};

interface BetweenTenants {
  personalTenantId: string;
  sourceSpaceId: string;
  targetSpaceId: string;
}

/** Whether a file or a page of an original may have to be made for the target before the item can move. */
export async function needsOriginalsPrepared(pool: Pool, places: BetweenTenants, itemId: string): Promise<boolean> {
  const leaving = await runInTenant(places.sourceSpaceId, () =>
    withTransaction(pool, (client) => readLeavingSet(client, itemId, places.sourceSpaceId)),
  );
  // The move says itself why such an item does not go.
  if (!leaving) return false;
  const originals = await listLinkedOriginals(pool, places, leaving.set.itemIds);
  return runInTenant(places.personalTenantId, () =>
    withTransaction(
      pool,
      async (client) =>
        (await listBlobReferences(client, originals)).length > 0 ||
        (await readPageSources(client, originals)).length > 0,
    ),
  );
}

/** The person's originals of the copies the moved items are linked to, with the companies of those who are people. */
async function listLinkedOriginals(
  pool: Pool,
  { personalTenantId, sourceSpaceId, targetSpaceId }: BetweenTenants,
  itemIds: readonly string[],
): Promise<string[]> {
  const { rows } = await runInTenant(sourceSpaceId, () =>
    withTransaction(pool, (client) =>
      client.query<{ id: string }>(
        `SELECT CASE WHEN item_a = ANY($1::uuid[]) THEN item_b ELSE item_a END AS id FROM item_relations
          WHERE tenant_id = app_tenant_default() AND (item_a = ANY($1::uuid[])) <> (item_b = ANY($1::uuid[]))`,
        [itemIds],
      ),
    ),
  );
  const linked = new Set(rows.map((row) => row.id));
  const facts = await readSpaceFacts(pool, { personalTenantId, spaceTenantId: targetSpaceId });
  return runInTenant(personalTenantId, () =>
    withTransaction(pool, async (client) => {
      const originals = await readOriginals({ client, transfer: { spaceTenantId: sourceSpaceId } });
      const wanted = [...originals].flatMap(([copy, original]) => (linked.has(copy) ? [original] : []));
      const companiesId = requireDatabaseId(await readSystemSchema(client), COMPANIES_MODULE_ID);
      return [...wanted, ...(await listLinked(client, wanted, companiesId, facts.copyProjectId))];
    }),
  );
}

/** Moves the item from one space into the other and makes the transfer `settling`, in one transaction. */
export const moveBetweenTwoSpaces: TransferStep = {
  name: "moveBetweenTwoSpaces",
  async run(run) {
    const { targetSpaceId } = spacesOf(run);
    const { pool, transfer } = run;
    const target = await runInTenant(targetSpaceId, () => withTransaction(pool, readSystemSchema));
    // Which items fold shows only where the item comes to, after the books of an attempt are written.
    let folded: ReadonlyMap<string, string> = new Map();
    for (let attempt = 1; ; attempt += 1) {
      try {
        await moveOnce(run, target, folded);
        return;
      } catch (error) {
        if (error instanceof NotPreparedError) {
          logger.info({ transferId: transfer.id, errorName: error.name }, "Item is not prepared for its move");
          return;
        }
        const again = error instanceof ProjectSetChangedError || error instanceof FoldedPointerError;
        if (!again || attempt >= SET_ATTEMPTS) throw error;
        if (error instanceof FoldedPointerError) folded = error.folded;
      }
    }
  },
};

interface Moved {
  taken: Taken;
  events: TakenEventsBetween;
  books?: Books;
}

async function moveOnce(run: TransferRun, target: SystemSchema, folded: ReadonlyMap<string, string>): Promise<void> {
  const { pool, transfer, hold } = run;
  const { sourceSpaceId, targetSpaceId } = spacesOf(run);
  // Read before the transaction, which enters the space the item comes to once, and after the books are written.
  const facts = await readSpaceFacts(pool, {
    personalTenantId: transfer.personalTenantId,
    spaceTenantId: targetSpaceId,
  });
  const unknown = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, async (client) => [...(await listUnclassified(client)), ...listUnclassifiedTasks()]),
  );
  if (unknown.length > 0) throw new Error(`The move of an item does not know: ${unknown.join(", ")}`);
  const left = await readLeftDocs(run);
  await moveBetweenOwnTenants<Moved, void>(pool, transfer.id, {
    readHalf: async ({ client }) => {
      await hold(client);
      const half: TransferHalf = { client, transfer: { ...transfer, spaceTenantId: sourceSpaceId } };
      let events: TakenEventsBetween | undefined;
      const taken = await takeItem(half, left.waiting, {
        events: async (eventsHalf, itemIds, schema) => {
          events = await takeEventsBetween(eventsHalf, itemIds, schema);
          return () => Promise.resolve();
        },
      });
      if (!events) throw new Error("The take of a set did not reach its Events");
      return { taken, events };
    },
    bookHalf: async (half, moved) => ({
      ...moved,
      books: await keepBooks(half, moved, { facts, target, sourceSpaceId, folded }),
    }),
    writeHalf: async (half, { taken, events, books }) => {
      if (!books) throw new Error("A move between two spaces has its books before it writes");
      await insertBetween(half, books, { events, attached: taken.attached, preparedPages: left.prepared });
    },
  });
}

/**
 * Merges the pages of the items that come back to a space they were moved out of into the documents they left there, one
 * transaction each, so the move itself writes only what was written meanwhile. Nobody reads such a document.
 */
async function prepareLeftDocs(run: TransferRun, itemIds: readonly string[]): Promise<void> {
  const { pool, transfer, hold, progress } = run;
  const { sourceSpaceId, targetSpaceId } = spacesOf(run);
  const inTenant = <T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(tenantId, () => withTransaction(pool, work));
  const left = await inTenant(targetSpaceId, (client) => listDetachedDocs(client, itemIds));
  const prepared = await inTenant(transfer.personalTenantId, (client) => readPreparedPages(client, transfer.id));
  // One page at a time, so only one document is held in memory and locked.
  for (const [itemId, docId] of left) {
    const { page, wholeState } = await inTenant(sourceSpaceId, async (client) => {
      const [found] = await readSpacePages(client, [itemId]);
      return { page: found, wholeState: found && (await readWholeState(client, found.docId)) };
    });
    if (!page || page.lastUpdateId === preparedThrough(prepared, itemId, docId)) continue;
    await inTenant(targetSpaceId, async (client) => {
      await hold(client);
      await appendToOriginal(client, docId, page, {
        since: "0",
        wholeState,
        originalsOfCopies: new Map(),
        keepVersion: false,
      });
    });
    await inTenant(transfer.personalTenantId, (client) =>
      savePreparedPage(client, {
        transferId: transfer.id,
        itemId,
        sourceDocId: page.docId,
        sourceLastUpdateId: page.lastUpdateId,
        preparedDocId: docId,
      }),
    );
    await progress();
  }
}

/** The update of the page up to which the document left for `itemId` holds it, if it was merged into that one. */
function preparedThrough(
  prepared: ReadonlyMap<string, PreparedPage>,
  itemId: string,
  docId: string,
): string | undefined {
  const made = prepared.get(itemId);
  return made?.preparedDocId === docId ? made.sourceLastUpdateId : undefined;
}

/**
 * The items that left a detached document in the space the item comes to, and what each of those holds of the page.
 * The move reads this before its transaction, which takes the whole state of a page its document lacks something of.
 */
async function readLeftDocs(run: TransferRun): Promise<{
  waiting: Map<string, WaitingOriginal>;
  prepared: ReadonlyMap<string, PreparedPage>;
}> {
  const { pool, transfer } = run;
  const { targetSpaceId } = spacesOf(run);
  const prepared = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, (client) => readPreparedPages(client, transfer.id)),
  );
  const { rows } = await runInTenant(targetSpaceId, () =>
    withTransaction(pool, (client) =>
      client.query<{ id: string; detached_item_id: string }>(
        "SELECT id, detached_item_id FROM docs WHERE tenant_id = app_tenant_default() AND detached_item_id IS NOT NULL",
      ),
    ),
  );
  const waiting = new Map(
    rows.map((row) => [
      row.detached_item_id,
      { since: preparedThrough(prepared, row.detached_item_id, row.id), earlierShare: true },
    ]),
  );
  return { waiting, prepared };
}

/** What the person's own tenant keeps about the item, re-keyed from the space it leaves to the one it comes to. */
async function keepBooks(
  half: TransferHalf,
  { taken, events }: Moved,
  input: { facts: SpaceFacts; target: SystemSchema; sourceSpaceId: string; folded: ReadonlyMap<string, string> },
): Promise<Books> {
  const { client, transfer } = half;
  const { facts, target, sourceSpaceId } = input;
  const targetSpaceId = transfer.spaceTenantId;
  const { content, relations, health } = taken;
  await refreshCopyMap(half, facts);

  const judged = await judgeEventsInTheWay(client, sourceSpaceId, events.stuck, events.names);
  if (judged.inTheWay) throw new TransferFailedError(blockedCode(judged.inTheWay));
  if (judged.undecided) throw new NotPreparedError("a deletion at the provider is being decided");
  const bookedEvents = await bookEventsBetween(half, events, sourceSpaceId);

  const itemIds = content.items.map((item) => item.id);
  const moved = new Set(itemIds);
  const source: TransferHalf = { client, transfer: { ...transfer, spaceTenantId: sourceSpaceId } };
  const originals = await readOriginals(source);
  const copies = await copiesForTarget(half, { content, moved, originals, facts, target });

  // An edge between what moves, or to a copy the space has or gets, crosses; any other is the person's pointer.
  const calendar = content.schema.properties.get("events.calendar")?.definition?.id;
  const pointers: PersonalSpaceLinkInput[] = [];
  const here = (id: string): boolean => moved.has(id) || copies.copyIds.has(id);
  const edges = content.edges.filter((edge) => {
    if (edge.definitionId === calendar || health.originals.has(edge.itemA) || health.originals.has(edge.itemB)) {
      return false;
    }
    if (here(edge.itemA) && here(edge.itemB)) return true;
    const relation = relations.get(edge.definitionId);
    if (!relation || !(moved.has(edge.itemA) || moved.has(edge.itemB))) return false;
    pointers.push({
      id: edge.id,
      ...relation,
      itemATenantId: moved.has(edge.itemA) ? targetSpaceId : sourceSpaceId,
      itemA: edge.itemA,
      itemBTenantId: moved.has(edge.itemB) ? targetSpaceId : sourceSpaceId,
      itemB: edge.itemB,
      metadata: edge.metadata,
    });
    return false;
  });
  // A link to the person's own health record is one to the record, which stays in their tenant.
  for (const edge of health.edges) {
    const relation = relations.get(edge.definitionId);
    if (!relation) continue;
    pointers.push({
      id: edge.id,
      ...relation,
      itemATenantId: moved.has(edge.itemA) ? targetSpaceId : transfer.personalTenantId,
      itemA: edge.itemA,
      itemBTenantId: moved.has(edge.itemB) ? targetSpaceId : transfer.personalTenantId,
      itemB: edge.itemB,
      metadata: edge.metadata,
    });
  }
  await repointPersonalSpaceLinks(client, itemIds, sourceSpaceId, targetSpaceId);
  await insertPersonalSpaceLinks(client, pointers, { skipKept: true });
  await foldPointedItems(client, targetSpaceId, input.folded);
  const pointedIds = await listPointedSpaceItems(client, targetSpaceId);

  const databaseIds = content.databases.map((row) => rowId(row, "id"));
  await rekeyCopies(client, sourceSpaceId, targetSpaceId, { itemIds, databaseIds });
  await rekeyParkedRows(
    client,
    sourceSpaceId,
    targetSpaceId,
    new Set([
      ...itemIds,
      ...databaseIds,
      ...[...content.properties, ...content.views, ...content.valueLinks].map((row) => rowId(row, "id")),
      ...content.series.map((row) => rowId(row, "series_id")),
    ]),
  );
  await rekeyMovedCreateKeys(client, itemIds, sourceSpaceId, targetSpaceId);
  // The space it left says where a page is while it lives; after its end only this row does.
  await keepMovedIds(
    client,
    sourceSpaceId,
    content.pages.map((page) => ({ kind: "document", scope: "", oldId: page.docId, newId: page.itemId })),
  );

  const projects = content.schema.databases.get(PROJECTS_MODULE_ID);
  const projectIds = content.items.filter((item) => item.database_id === projects).map((item) => item.id);
  await finishHandoffs(client, { spaceTenantId: sourceSpaceId, spaceLives: true }, content.agent.handoffRuns);
  await rekeySpaceHandoffs(client, projectIds, sourceSpaceId, targetSpaceId);
  await movePlaces(client, sourceSpaceId, targetSpaceId, moved);
  const heartbeatIds = new Map(content.agent.heartbeats.map((heartbeat) => [heartbeat.id, randomUUID()]));
  await relinkMovedHeartbeats(client, targetSpaceId, heartbeatIds, mapSystemIds(content.schema, target));

  await handBackLeftHealthRecords(client, sourceSpaceId, health);
  for (const { originalId, projectIds: shownAt } of health.own) {
    await addShownProjects(client, targetSpaceId, originalId, shownAt);
  }

  for (const key of taken.releasedKeys) await insertDiscarded(client, transfer.id, key);
  await deleteSharedPagesOfItems(client, sourceSpaceId, itemIds);
  // What the person was told about an item that moved opens it where it is now.
  await bringNotifications(client, sourceSpaceId, [], itemIds);
  await pointNotificationsToSpace(client, {
    ownerUserId: transfer.ownerUserId,
    itemIds,
    spaceTenantId: targetSpaceId,
  });
  // Read before the transaction; nothing needs the rows after it.
  await deletePreparedPages(client, transfer.id);
  const preparedBlobs = await readPreparedBlobs(client, transfer.id);
  if (copies.copyBlobs.blobs.some((blob) => !preparedBlobs.has(blob.id))) throw new NotPreparedError("a file");
  await publishSyncReset(client);
  await enqueueRemindersResync(client, transfer.personalTenantId);
  // This run goes on with what is left; the job takes over at the end of its lease if it dies.
  await enqueueProjectTransfer(client, transfer.id, { runAt: await settleTransfer(client, transfer.id) });
  return { ...copies, content: { ...content, edges }, preparedBlobs, events: bookedEvents, heartbeatIds, pointedIds };
}

/** The places the person gave the projects that move are theirs in the other space, below no project of their own. */
async function movePlaces(
  client: PoolClient,
  sourceSpaceId: string,
  targetSpaceId: string,
  itemIds: ReadonlySet<string>,
): Promise<void> {
  const places = (await listSharedProjectPlaces(client, sourceSpaceId)).filter((place) => itemIds.has(place.projectId));
  for (const place of places) await deleteSharedProjectPlace(client, place.projectId);
  await saveSharedProjectPlaces(
    client,
    places.map((place) => ({ ...place, spaceId: targetSpaceId, parentProjectId: null })),
  );
}

/**
 * The copies of the people, companies and files that stay behind and that the items are linked to: those the other space
 * has, and new ones made from the originals as a share makes them, never from the copies of the space the items leave.
 */
async function copiesForTarget(
  half: TransferHalf,
  input: {
    content: Taken["content"];
    moved: ReadonlySet<string>;
    originals: ReadonlyMap<string, string>;
    facts: SpaceFacts;
    target: SystemSchema;
  },
): Promise<
  Pick<
    Books,
    "copies" | "copyOptions" | "copyEdges" | "reusedIds" | "copyIds" | "copyPages" | "copyBlobs" | "copyPreparations"
  >
> {
  const { client, transfer } = half;
  const { content, moved, originals, facts, target } = input;
  const own = await readSystemSchema(client);
  const linked = new Map<string, string>();
  for (const edge of content.edges) {
    for (const [end, other] of [
      [edge.itemA, edge.itemB],
      [edge.itemB, edge.itemA],
    ] as const) {
      const original = originals.get(end);
      // A copy that is itself in the set moves; it is not made anew from its original.
      if (original !== undefined && !moved.has(end) && moved.has(other)) linked.set(end, original);
    }
  }
  const { rows } = await client.query<{ id: string; database_id: string }>(
    "SELECT id, database_id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [[...linked.values()]],
  );
  const databaseOf = new Map(rows.map((row) => [row.id, row.database_id]));
  const peopleId = requireDatabaseId(own, PEOPLE_MODULE_ID);
  const companiesId = requireDatabaseId(own, COMPANIES_MODULE_ID);
  const ofDatabase = (databaseId: string) =>
    [...linked.values()].filter((original) => databaseOf.get(original) === databaseId);
  const personIds = [...new Set(ofDatabase(peopleId))].sort();
  const selfPersonId = await getSelfPersonId(client);
  const companyIds = [
    ...new Set([
      ...ofDatabase(companiesId),
      ...(await listLinked(
        client,
        personIds.filter((id) => id !== selfPersonId),
        companiesId,
        facts.copyProjectId,
      )),
    ]),
  ].sort();

  const fileIds = [...new Set(ofDatabase(requireDatabaseId(own, FILES_MODULE_ID)))].sort();

  const reused = new Map<string, string>();
  for (const kind of ["person", "company", "file"] as const) {
    for (const [original, copy] of await listCopies(client, transfer.spaceTenantId, kind)) {
      if (facts.presentCopyIds.has(copy)) reused.set(original, copy);
    }
  }
  const reusedCopies = new Map(
    [...reused].filter(([original]) => [...personIds, ...companyIds, ...fileIds].includes(original)),
  );
  const set: ProjectSet = {
    rootItemId: transfer.projectItemId,
    copyProjectId: facts.copyProjectId,
    reusedCopies,
    itemIds: [],
    databaseIds: [],
    fileCopyIds: fileIds.filter((id) => !reusedCopies.has(id)),
    personIds: personIds.filter((id) => !reusedCopies.has(id)),
    companyIds: companyIds.filter((id) => !reusedCopies.has(id)),
    selfPersonId,
    schema: own,
  };
  const copies = await readCopies(half, set);
  const { pages, subpageCopies } = await takeCopiedPages(client, set, transfer.spaceTenantId);
  const references = await listBlobReferences(client, [...copiedOwnerIds(set), ...set.fileCopyIds]);
  const preparations = await readPreparations(client, set.fileCopyIds);
  const copiedBlobs = await readSourceBlobs(client, [...new Set(references.map((reference) => reference.blobId))]);
  const copyOptions = await readUsedOptions(client, set, target, copies);
  const ids = new Map([
    ...mapSystemIds(own, target),
    ...reusedCopies,
    ...[...copies].map(([original, copy]) => [original, copy.id] as const),
  ]);
  const copyEdges = await readEdgesOfCopies(client, set, ids);
  await recordCompanyEdges(half, set, copies, copyEdges);
  const copyIds = new Map(
    [...linked].flatMap(([copy, original]) => {
      const here = reusedCopies.get(original) ?? copies.get(original)?.id;
      return here === undefined ? [] : [[copy, here] as const];
    }),
  );
  const allCopies = new Map([...subpageCopies, ...[...copies].map(([original, copy]) => [original, copy.id] as const)]);
  return {
    copies,
    copyOptions,
    copyEdges,
    reusedIds: [...reusedCopies.values()],
    copyIds,
    copyPages: { pages, copies: allCopies },
    copyBlobs: { blobs: copiedBlobs, references },
    copyPreparations: new Map(
      [...preparations].map(([original, prepare]) => [allCopies.get(original) ?? original, prepare]),
    ),
  };
}

function rowId(row: string, column: "id" | "series_id"): string {
  return z.uuid().parse(z.record(z.string(), z.unknown()).parse(JSON.parse(row))[column]);
}
