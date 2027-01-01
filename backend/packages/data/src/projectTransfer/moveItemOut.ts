// The move of one item from a space back into its person's personal tenant. The space goes on: the rows of the item's
// set leave it as the move back takes a whole project, and nothing else of it changes. The lock order is the one of
// docs/architecture/transactions-and-side-effects.md.
import type { PoolClient } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../calendar/eventOccurrenceId.js";
import { enqueueRemindersResync } from "../calendar/remindersResync.js";
import { lockTrashPurge } from "../chokePoint/itemTrash.js";
import { withTransaction } from "../db/pool.js";
import { THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { EVENTS_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  deleteSharedProjectPlace,
  listSharedProjectPlaces,
  type SharedProjectPlace,
} from "../projects/sharedProjectPlacesStore.js";
import { publishSyncReset } from "../sync/syncChangeLog.js";
import { deleteBlobIfUnreferenced } from "../blobs/blobsStore.js";
import { deleteValueLinksWithoutSources } from "../chokePoint/valueLinksStore.js";
import { deleteCopiesById, listCopies } from "./copiesStore.js";
import { attachToProject, detachFromFormerProjects, readItemSet, type ItemSet, type SpaceFacts } from "./itemSet.js";
import { logger } from "./logger.js";
import { moveBetweenOwnTenants, type TransferHalf } from "./moveBetweenOwnTenants.js";
import { movedParkedRows } from "./parkedRowsStore.js";
import { insertPersonalSpaceLinks, type PersonalSpaceLinkInput } from "./personalSpaceLinksStore.js";
import { prepareContentBack } from "./returnContent.js";
import { keepTrashInSpace } from "./parts/inlineDatabases.js";
import { skipMovedDays, skipStayingDays } from "./parts/series.js";
import { propagateFromRemainingSources, readFollowersOfMoved } from "./parts/valueLinks.js";
import { askForKeptBodies, endMemberMailLinks, listMailItemsOfProjects } from "./returnMail.js";
import { bringContent } from "./returnMove.js";
import { readWaitingOriginals, type WaitingOriginal } from "./returnPages.js";
import {
  takeSpaceContent,
  type LeavingSet,
  type SpaceContent,
  type TakeDocuments,
  type TakeOverrides,
} from "./returnTake.js";
import {
  handBackLeftHealthRecords,
  takeHealthRecordsOfProjects,
  type LeftHealthRecords,
} from "./sharedHealthRecords/lifecycle.js";
import { lockSharing } from "./sharedHealthRecords/follow.js";
import { requireTargetProject } from "./shareMove.js";
import { DATABASE_KEY_SQL, requireDatabaseId, requireDefinition } from "./systemSchema.js";
import { TRANSFER_PARTS } from "./transferParts.js";
import { listUnclassified, listUnclassifiedTasks } from "./transferTables.js";
import { enqueueProjectTransfer } from "./transferQueue.js";
import { NotPreparedError } from "./transferStorage.js";
import type { TransferRun, TransferStep } from "./transferSteps.js";
import { insertDiscarded } from "./transferBlobsStore.js";
import { deleteSharedPagesOfItems } from "./transferPagesStore.js";
import { settleTransfer, TransferFailedError } from "./transferStore.js";

interface LeavingItemSet {
  item: ItemSet;
  set: LeavingSet;
  /** The projects among the items that leave. */
  projectIds: readonly string[];
}

/**
 * What leaves the space in scope with the item: its set, and the kept mail of the projects among it; `null` when the item
 * is not there to move. With `trashStays` the rows in the trash of its databases are not of it.
 */
export async function readLeavingSet(
  client: PoolClient,
  itemId: string,
  spaceTenantId: string,
  { trashStays = false }: { trashStays?: boolean } = {},
): Promise<LeavingItemSet | null> {
  // Nothing of the space is copied on the way out.
  const facts: SpaceFacts = { copyProjectId: itemId, knownCopyIds: new Set(), presentCopyIds: new Set() };
  const item = await readItemSet(client, { itemId, spaceTenantId, facts }, TRANSFER_PARTS);
  if (!item) return null;
  const { set } = item;
  const projects = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND database_id = $2",
    [set.itemIds, requireDatabaseId(set.schema, PROJECTS_MODULE_ID)],
  );
  const projectIds = projects.rows.map((row) => row.id);
  const threads = set.schema.properties.get(`${THREADS_MODULE_ID}.project`)?.definition;
  const mail = threads ? await listMailItemsOfProjects(client, threads.id, projectIds) : { taken: [], copied: [] };
  // To the person a database leaves whole, with the rows in its trash.
  const trashed = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE tenant_id = app_tenant_default() AND database_id = ANY($1::uuid[]) AND deleted_at IS NOT NULL`,
    [trashStays ? [] : set.databaseIds],
  );
  // A series leaves with the days cancelled in it, or they would come back.
  const cancelled = await client.query<{ id: string }>(
    `SELECT day.id FROM items day
      WHERE day.tenant_id = app_tenant_default() AND day.database_id = $2 AND day.deleted_at IS NOT NULL
        AND day.properties ->> $3 = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM item_relations own WHERE own.tenant_id = day.tenant_id
                          AND own.relation_definition_id = $4 AND own.item_b = day.id
                          AND NOT EXISTS (SELECT 1 FROM item_relations master WHERE master.tenant_id = own.tenant_id
                                AND master.relation_definition_id = $4 AND master.item_a = own.item_a
                                AND master.item_b::text = day.properties ->> $3))`,
    [
      set.itemIds,
      requireDatabaseId(set.schema, EVENTS_MODULE_ID),
      EVENT_SERIES_ID_PROPERTY_KEY,
      requireDefinition(set.schema, "projects.events").id,
    ],
  );
  return {
    item,
    projectIds,
    set: {
      itemIds: [
        ...new Set([...set.itemIds, ...mail.taken, ...[...trashed.rows, ...cancelled.rows].map((row) => row.id)]),
      ].sort(),
      databaseIds: set.databaseIds,
      copiedMailIds: mail.copied,
    },
  };
}

/** Nothing of an item is prepared or moved out of a space its person does not own any more. */
async function requireOwnerOfSpace({ pool, transfer }: TransferRun): Promise<void> {
  const role = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, (client) => lockSharing(client, transfer.spaceTenantId, transfer.ownerUserId)),
  );
  if (role !== "owner") throw new TransferFailedError("space_closed");
}

/** Copies the files and prepares the pages of what leaves the space, which stays usable meanwhile. */
export const prepareLeavingContent: TransferStep = {
  name: "prepareLeavingContent",
  async run(run) {
    await requireOwnerOfSpace(run);
    const { projectItemId, spaceTenantId } = run.transfer;
    await prepareContentBack(run, async (client) => {
      const leaving = await readLeavingSet(client, projectItemId, spaceTenantId);
      if (!leaving) throw new TransferFailedError("project_unavailable");
      return [...leaving.set.itemIds, ...leaving.set.copiedMailIds];
    });
  },
};

/** Asks once more for the bodies of the kept mail that leaves, which the person's tenant cannot read afterwards. */
export const fetchLeavingKeptBodies: TransferStep = {
  name: "fetchKeptBodies",
  async run(run) {
    await requireOwnerOfSpace(run);
    const { projectItemId, spaceTenantId } = run.transfer;
    const leaving = await runInTenant(spaceTenantId, () =>
      withTransaction(run.pool, (client) => readLeavingSet(client, projectItemId, spaceTenantId)),
    );
    if (!leaving) throw new TransferFailedError("project_unavailable");
    await askForKeptBodies(run, [...leaving.set.itemIds, ...leaving.set.copiedMailIds]);
  },
};

/** Ends the links other members had from their mail to projects that left the space. */
export const removeLeftMemberMailLinks: TransferStep = {
  name: "removeMemberMailLinks",
  run: (run) =>
    endMemberMailLinks(run, (projectIds) =>
      runInTenant(run.transfer.spaceTenantId, () =>
        withTransaction(run.pool, (client) => existing(client, projectIds)),
      ),
    ),
};

/** Moves the item out of the space and makes the transfer `settling`, in one transaction. */
export const moveOutOfSpace: TransferStep = {
  name: "moveOutOfSpace",
  async run(run) {
    try {
      await moveOnce(run);
    } catch (error) {
      if (!(error instanceof NotPreparedError)) throw error;
      logger.info({ transferId: run.transfer.id, errorName: error.name }, "Item is not prepared for its move");
    }
  },
};

/** The relation a definition stands for, as a pointer names it. */
interface Relation {
  databaseKey: string;
  relationKey: string;
}

export async function readRelations(client: PoolClient): Promise<Map<string, Relation>> {
  const { rows } = await client.query<{ id: string; database_key: string; relation_key: string }>(
    `SELECT rd.id, coalesce(${DATABASE_KEY_SQL}, d.id::text) AS database_key, p.key AS relation_key
       FROM relation_definitions rd
       JOIN properties p ON p.tenant_id = rd.tenant_id AND p.id = rd.property_id_a
       JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
      WHERE rd.tenant_id = app_tenant_default()`,
  );
  return new Map(rows.map((row) => [row.id, { databaseKey: row.database_key, relationKey: row.relation_key }]));
}

export interface Taken {
  content: SpaceContent;
  relations: ReadonlyMap<string, Relation>;
  health: LeftHealthRecords;
  /** The files in the space that nothing there names any more. */
  releasedKeys: readonly string[];
  /** The members of the item that go into the target project. */
  attached: ItemSet["members"];
  /** `ProjectSet.withheldEdgeIds` of what leaves. */
  withheldEdgeIds: ReadonlySet<string>;
}

/** Takes what leaves the space of the transfer with the item, in the scope of that space. */
export async function takeItem(
  half: TransferHalf,
  waiting: ReadonlyMap<string, WaitingOriginal>,
  { trashStays, ...taking }: { trashStays?: boolean; overrides?: TakeOverrides; takeDocuments?: TakeDocuments } = {},
): Promise<Taken> {
  const { client, transfer } = half;
  await lockTrashPurge(client);
  const leaving = await readLeavingSet(client, transfer.projectItemId, transfer.spaceTenantId, { trashStays });
  if (!leaving) throw new TransferFailedError("project_unavailable");
  const { item, set, projectIds } = leaving;
  if (trashStays) await keepTrashInSpace(client, set.databaseIds, set.itemIds);
  const relations = await readRelations(client);
  // The item is put into another project, so no pointer is left of the old one.
  // A day whose series stays is not to be shown again by it.
  await skipMovedDays(half, item.set);
  await skipStayingDays(half, item.set);
  const detached = await detachFromFormerProjects(client, item);
  const attached = item.members.filter((member) => item.headIds.includes(member.id) || detached.includes(member.id));
  const health = await takeHealthRecordsOfProjects(client, transfer.ownerUserId, {
    itemIds: set.itemIds,
    projectIds,
  });
  const followers = await readFollowersOfMoved(client, set.itemIds);
  const content = await takeSpaceContent(half, waiting, set, taking);
  await settleFollowers(client, followers);
  const releasedKeys = await releaseBlobs(client, content);
  await publishSyncReset(client);
  await enqueueRemindersResync(client, transfer.spaceTenantId);
  return { content, relations, health, releasedKeys, attached, withheldEdgeIds: item.set.withheldEdgeIds };
}

/** Deletes the space's rows of the files that left and that nothing staying there names, and answers their keys. */
async function releaseBlobs(client: PoolClient, content: SpaceContent): Promise<string[]> {
  const keys: string[] = [];
  for (const id of content.blobs.map((blob) => blob.id).sort()) {
    const key = await deleteBlobIfUnreferenced(client, id);
    if (key !== null) keys.push(key);
  }
  return keys;
}

/** The copies of the space by what they stand for in the person's tenant, where that is still there. */
export async function readOriginals({
  client,
  transfer,
}: {
  client: PoolClient;
  transfer: Pick<TransferHalf["transfer"], "spaceTenantId">;
}): Promise<Map<string, string>> {
  const originals = new Map<string, string>();
  for (const kind of ["person", "company", "file", "page"] as const) {
    for (const [original, copy] of await listCopies(client, transfer.spaceTenantId, kind))
      originals.set(copy, original);
  }
  const present = await existing(client, [...originals.values()]);
  return new Map([...originals].filter(([, original]) => present.has(original)));
}

async function existing(client: PoolClient, itemIds: readonly string[]): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [itemIds],
  );
  return new Set(rows.map((row) => row.id));
}

/**
 * Makes a pointer of every edge between an item that arrived and one that stayed in the space, and answers the others.
 * The calendar an Event left is not pointed to: the return of its part gives it one of the person's own.
 */
async function splitEdges(
  { client, transfer }: TransferHalf,
  relations: ReadonlyMap<string, Relation>,
  content: SpaceContent,
  ids: ReadonlyMap<string, string>,
  arriving: ReadonlySet<string>,
): Promise<SpaceContent> {
  const mapped = (id: string): string => ids.get(id) ?? id;
  const present = await existing(
    client,
    content.edges.flatMap((edge) => [mapped(edge.itemA), mapped(edge.itemB)]),
  );
  const calendar = content.schema.properties.get("events.calendar")?.definition?.id;
  const pointers: PersonalSpaceLinkInput[] = [];
  const edges = content.edges.filter((edge) => {
    const ends = [edge.itemA, edge.itemB].map(mapped);
    if (ends.every((end) => present.has(end))) return true;
    const relation = relations.get(edge.definitionId);
    if (edge.definitionId === calendar || !relation || !ends.some((end) => arriving.has(end))) return false;
    const [itemA = edge.itemA, itemB = edge.itemB] = ends.map((end) => (present.has(end) ? end : undefined));
    pointers.push({
      id: edge.id,
      ...relation,
      itemATenantId: present.has(ends[0] ?? "") ? transfer.personalTenantId : transfer.spaceTenantId,
      itemA,
      itemBTenantId: present.has(ends[1] ?? "") ? transfer.personalTenantId : transfer.spaceTenantId,
      itemB,
      metadata: edge.metadata,
    });
    return false;
  });
  await insertPersonalSpaceLinks(client, pointers);
  return { ...content, edges };
}

/**
 * The rows that come with the items and name nothing that stayed: a source of a followed value, a grant or a picked
 * item of a view that does has no place in the person's tenant. A copy that stayed stands for its original.
 */
export async function prune(
  client: PoolClient,
  content: SpaceContent,
  ids: ReadonlyMap<string, string>,
  shortened: Set<string>,
): Promise<SpaceContent> {
  const parsed = (rows: readonly string[]) => rows.map((row) => ({ row, fields: namedSchema.parse(JSON.parse(row)) }));
  const mapped = (id: string): string => ids.get(id) ?? id;
  const sources = parsed(content.valueLinkSources);
  const grants = parsed(content.grants);
  const viewItems = parsed(content.viewItems);
  const present = await existingRows(
    client,
    [...sources, ...grants, ...viewItems].flatMap(({ fields }) =>
      Object.values(fields).flatMap((id) => (typeof id === "string" ? [mapped(id)] : [])),
    ),
  );
  // The views and links that come along are inserted with these rows.
  for (const row of [...content.views, ...content.valueLinks]) present.add(idOfRow(row, "id"));
  const kept = (rows: typeof sources): string[] =>
    rows
      .filter(({ fields }) => Object.values(fields).every((id) => typeof id !== "string" || present.has(mapped(id))))
      .map(({ row, fields }) =>
        Object.values(fields).reduce<string>(
          (next, id) => (typeof id === "string" ? next.replaceAll(id, mapped(id)) : next),
          row,
        ),
      );
  const valueLinkSources = kept(sources);
  const keptRows = new Set(valueLinkSources);
  for (const { row, fields } of sources) {
    if (fields.link_id && !keptRows.has(row)) shortened.add(fields.link_id);
  }
  return { ...content, valueLinkSources, grants: kept(grants), viewItems: kept(viewItems) };
}

/** The columns of those rows that name what may have stayed. */
const namedSchema = z.object({
  link_id: z.uuid().optional(),
  source_item_id: z.uuid().nullish(),
  project_item_id: z.uuid().optional(),
  database_id: z.uuid().optional(),
  view_id: z.uuid().optional(),
  item_id: z.uuid().optional(),
});

/** A link with no source left goes, and the item keeps the value as its own; the others are computed again. */
export async function settleFollowers(client: PoolClient, linkIds: string[]): Promise<void> {
  await deleteValueLinksWithoutSources(client, linkIds);
  await propagateFromRemainingSources(client, linkIds);
}

/** The places the person gave the projects that leave; a project keeps its areas and gets no parent from them. */
async function takePlaces(
  { client, transfer }: TransferHalf,
  itemIds: ReadonlySet<string>,
): Promise<SharedProjectPlace[]> {
  const places = (await listSharedProjectPlaces(client, transfer.spaceTenantId)).filter((place) =>
    itemIds.has(place.projectId),
  );
  for (const place of places) await deleteSharedProjectPlace(client, place.projectId);
  return places.map((place) => ({ ...place, parentProjectId: null }));
}

async function putItem(half: TransferHalf, taken: Taken): Promise<void> {
  const { content, relations, health, releasedKeys, attached } = taken;
  const { client, transfer } = half;
  const targetId = transfer.targetProjectId;
  if (targetId !== null) await requireTargetProject(client, targetId);
  const itemIds = new Set(content.items.map((item) => item.id));
  const moved = new Set([
    ...itemIds,
    ...[...content.databases, ...content.properties, ...content.views].map((row) => idOfRow(row, "id")),
    ...content.series.map((row) => idOfRow(row, "series_id")),
  ]);
  const parked = movedParkedRows(client, transfer.spaceTenantId, moved, (ids) => existingRows(client, ids));
  // An edge to a copy of the person's own record is taken as the record's, which the content must not name twice.
  const edges = content.edges.filter((edge) => !health.originals.has(edge.itemA) && !health.originals.has(edge.itemB));
  const originals = new Map([...(await readOriginals(half)), ...health.originals]);
  // The links of moved items that lose a source which stayed.
  const shortened = new Set<string>();
  await bringContent(
    half,
    { ...content, edges: [...edges, ...health.edges] },
    {
      first: true,
      places: await takePlaces(half, itemIds),
      parked: parked.read,
      health: { owners: [], handBack: () => handBackLeftHealthRecords(client, transfer.spaceTenantId, health) },
      leaving: {
        originals,
        splitEdges: (taken, ids, arriving) => splitEdges(half, relations, taken, ids, arriving),
        prune: (taken, ids) => prune(client, taken, ids, shortened),
        attach: async () => {
          if (targetId !== null) await attachToProject(client, targetId, attached);
        },
        forget: async (foldedCopyIds, hiddenIds) => {
          // Not every folded item is a copy of the map: kept mail has its own books.
          const mapped = foldedCopyIds.filter((id) => originals.has(id));
          await deleteCopiesById(client, transfer.spaceTenantId, [...mapped, ...hiddenIds]);
          await parked.deleteRead();
        },
      },
    },
  );
  for (const key of releasedKeys) await insertDiscarded(client, transfer.id, key);
  // Only now are the parked sources back.
  await settleFollowers(client, [...shortened]);
  await deleteSharedPagesOfItems(client, transfer.spaceTenantId, [...itemIds]);
  await publishSyncReset(client);
  await enqueueRemindersResync(client, transfer.personalTenantId);
  // This run goes on with what is left; the job takes over at the end of its lease if it dies.
  await enqueueProjectTransfer(client, transfer.id, { runAt: await settleTransfer(client, transfer.id) });
}

function idOfRow(row: string, column: "id" | "series_id"): string {
  return z.uuid().parse(z.record(z.string(), z.unknown()).parse(JSON.parse(row))[column]);
}

/** Which of `ids` are rows of the tenant in scope that a parked row can hang on. */
async function existingRows(client: PoolClient, ids: readonly string[]): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])
     UNION SELECT id FROM databases WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])
     UNION SELECT id FROM properties WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])
     UNION SELECT id FROM views WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])
     UNION SELECT id FROM value_links WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])`,
    [ids],
  );
  return new Set(rows.map((row) => row.id));
}

async function moveOnce({ pool, transfer, hold }: TransferRun): Promise<void> {
  const { unknown, waiting } = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, async (client) => ({
      unknown: [...(await listUnclassified(client)), ...listUnclassifiedTasks()],
      waiting: await readWaitingOriginals(client, transfer),
    })),
  );
  if (unknown.length > 0) throw new Error(`The move of an item does not know: ${unknown.join(", ")}`);
  await moveBetweenOwnTenants(pool, transfer.id, {
    readHalf: async (half) => {
      await hold(half.client);
      return takeItem(half, waiting);
    },
    writeHalf: putItem,
  });
}
