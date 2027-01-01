// The read half of a move out of a space. The move back takes everything the space holds that its seed did not make,
// live or trashed, whether or not it hangs in the project's tree; the move of one item takes the rows of its set.
import type { PoolClient } from "pg";
import { z } from "zod";
import { CALENDARS_MODULE_ID } from "../seed/calendarsKeys.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { SYSTEM_SETTINGS_MODULE_ID } from "../systemSettings.js";
import {
  listBlobReferences,
  listMailBlobIds,
  readPreparations,
  readSourceBlobs,
  type BlobReference,
  type SourceBlob,
} from "./blobReferences.js";
import { assertUnreferenced, takeRows } from "./movedRows.js";
import { THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { MCP_SERVERS_MODULE_ID } from "../seed/mcpModuleKeys.js";
import { takeSpaceAgent, type SpaceAgent } from "./parts/agentReturn.js";
import { listRecordedItemIds } from "./parts/recordings.js";
import type { TransferHalf } from "./moveBetweenOwnTenants.js";
import { contentNotMovable, SPACE_SEEDED_AT_SQL, type PartName, type PartReturn } from "./parts/part.js";
import { copyKeptMail, takeMail, type TakenMail } from "./returnMail.js";
import { readSpacePages, takeDocs, type SpacePage, type TakenDocs, type WaitingOriginal } from "./returnPages.js";
import { DATABASE_KEY_SQL, readSystemSchema, type SystemSchema } from "./systemSchema.js";
import { TRANSFER_PARTS } from "./transferParts.js";

export interface ReturnedEdge {
  id: string;
  definitionId: string;
  itemA: string;
  itemB: string;
  /** JSON text. */
  metadata: string;
}

export interface MemberValue {
  userId: string;
  itemId: string;
  propertyId: string;
  databaseKey: string;
  propertyKey: string;
  value: unknown;
}

const itemSchema = z.object({
  id: z.uuid(),
  database_id: z.uuid(),
  properties: z.record(z.string(), z.unknown()),
  created_by: z.uuid().nullable(),
  last_edited_by: z.uuid().nullable(),
});

/** An option of a system select of the space; `name` is `<database key>.<property key>`. */
export interface SpaceOption {
  name: string;
  key: string;
  label: string | null;
  /** JSON text. */
  option: string;
}

export type ReturnedItem = z.infer<typeof itemSchema> & {
  /** The row as it left the space, as JSON text. */
  row: string;
};

/** A stored response of the owner that a repeated request may still ask for, as JSON text. */
export type StoredResponse = string;

export interface SpaceContent {
  schema: SystemSchema;
  agent: SpaceAgent;
  items: ReturnedItem[];
  /** The system project of the space's calendar, which stays; the owner has one of their own. */
  calendarProjectIds: readonly string[];
  databases: readonly string[];
  properties: readonly string[];
  definitions: readonly string[];
  dependencies: readonly string[];
  edges: readonly ReturnedEdge[];
  views: readonly string[];
  viewItems: readonly string[];
  series: readonly string[];
  keptDates: readonly string[];
  createKeys: readonly string[];
  responses: readonly StoredResponse[];
  valueLinks: readonly string[];
  valueLinkSources: readonly string[];
  grants: readonly string[];
  origins: readonly string[];
  signals: readonly string[];
  memberValues: readonly MemberValue[];
  options: readonly SpaceOption[];
  pages: readonly SpacePage[];
  docs: TakenDocs;
  blobReferences: readonly BlobReference[];
  blobs: readonly SourceBlob[];
  /** The preparations of transcriptions, as JSON text by item. */
  preparations: ReadonlyMap<string, string>;
  /** The items something was recorded about, so a copy among them is a file of its own. */
  recordedIds: ReadonlySet<string>;
  /** What each part that brings its own content back puts into the owner's tenant, once the items are there. */
  partReturns: readonly PartReturn[];
  mail: TakenMail;
}

/**
 * Every item of the space but the settings item, the system project and the calendar its seed made, and its MCP
 * servers, which end with it.
 */
const RETURNED_ITEMS_SQL = `SELECT i.id FROM items i
   JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
  WHERE i.tenant_id = app_tenant_default()
    AND coalesce(${DATABASE_KEY_SQL}, '') <> '${SYSTEM_SETTINGS_MODULE_ID}'
    AND NOT (coalesce(${DATABASE_KEY_SQL}, '') = '${PROJECTS_MODULE_ID}' AND i.properties ->> 'systemActive' IS NOT DISTINCT FROM 'true')
    AND NOT (coalesce(${DATABASE_KEY_SQL}, '') = '${CALENDARS_MODULE_ID}' AND i.created_at = ${SPACE_SEEDED_AT_SQL})
    AND coalesce(${DATABASE_KEY_SQL}, '') <> '${MCP_SERVERS_MODULE_ID}'
  ORDER BY i.id`;

const ids = (rows: { id: string }[]): string[] => rows.map((row) => row.id);

/** The items of the space in scope that go back to the owner. */
export function listReturnedItemIds(client: PoolClient): Promise<string[]> {
  return listIds(client, RETURNED_ITEMS_SQL);
}

async function listIds(client: PoolClient, sql: string, params: unknown[] = []): Promise<string[]> {
  return ids((await client.query<{ id: string }>(sql, params)).rows);
}

/** Throws `project_not_shareable` with the part's name for content no part can bring back. */
async function assertContentCanReturn(client: PoolClient, schema: SystemSchema): Promise<void> {
  for (const part of TRANSFER_PARTS) {
    if (await part.heldBySpace?.(client, schema)) throw contentNotMovable(part.name);
  }
}

/** The part of a space that leaves it: the items, those of its kept mail among them, and their inline databases. */
export interface LeavingSet {
  itemIds: readonly string[];
  databaseIds: readonly string[];
  /** Items of kept mail that a project which stays shows too: they stay, and the content holds a copy of them. */
  copiedMailIds: readonly string[];
}

/** By part, what takes it in place of its `takeBack`, for content that does not go to the person's own tenant. */
export type TakeOverrides = Partial<
  Record<
    PartName,
    (half: TransferHalf, itemIds: readonly string[], space: SystemSchema, ofSet: boolean) => Promise<PartReturn>
  >
>;

/** Takes the documents of the items out of the space, before the items go. */
export type TakeDocuments = (
  client: PoolClient,
  itemIds: readonly string[],
) => Promise<{ pages: readonly SpacePage[]; docs: TakenDocs }>;

/**
 * Takes the space's content, or with `set` the rows of that set alone, whose pages leave a detached document behind.
 * The caller holds the space's tenant row and all its memberships, so nobody writes.
 */
export async function takeSpaceContent(
  half: TransferHalf,
  waiting: ReadonlyMap<string, WaitingOriginal>,
  set?: LeavingSet,
  { overrides = {}, takeDocuments }: { overrides?: TakeOverrides; takeDocuments?: TakeDocuments } = {},
): Promise<SpaceContent> {
  const { client } = half;
  const { ownerUserId } = half.transfer;
  const schema = await readSystemSchema(client);
  if (!set) await assertContentCanReturn(client, schema);

  const databaseIds = await listIds(
    client,
    `SELECT id FROM databases WHERE tenant_id = app_tenant_default() AND NOT system
        AND ($1::uuid[] IS NULL OR id = ANY($1)) ORDER BY id FOR UPDATE`,
    [set?.databaseIds ?? null],
  );
  const itemIds = set ? [...set.itemIds] : await listReturnedItemIds(client);
  await client.query(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
    [itemIds],
  );
  // Before anything of the set is deleted: the copy names what its original names.
  const threadsProject = schema.properties.get(`${THREADS_MODULE_ID}.project`)?.definition;
  const copies =
    set && set.copiedMailIds.length > 0 && threadsProject
      ? await copyKeptMail(client, threadsProject.id, set.copiedMailIds, itemIds)
      : undefined;
  const agent = await takeSpaceAgent(client, ownerUserId, itemIds, set !== undefined);
  // The columns of members' databases, and the columns they added to system databases to point at one of them.
  const propertyIds = await listIds(
    client,
    `SELECT p.id FROM properties p WHERE p.tenant_id = app_tenant_default() AND p.database_id = ANY($1::uuid[])
     UNION
     SELECT CASE WHEN a.database_id = ANY($1::uuid[]) THEN b.id ELSE a.id END
       FROM relation_definitions rd
       JOIN properties a ON a.tenant_id = rd.tenant_id AND a.id = rd.property_id_a
       JOIN properties b ON b.tenant_id = rd.tenant_id AND b.id = rd.property_id_b
      WHERE rd.tenant_id = app_tenant_default()
        AND (a.database_id = ANY($1::uuid[])) <> (b.database_id = ANY($1::uuid[]))`,
    [databaseIds],
  );
  const definitionIds = await listIds(
    client,
    `SELECT id FROM relation_definitions WHERE tenant_id = app_tenant_default()
        AND (property_id_a = ANY($1::uuid[]) OR property_id_b = ANY($1::uuid[]))`,
    [propertyIds],
  );

  const options = await client.query<SpaceOption>(
    `SELECT ${DATABASE_KEY_SQL} || '.' || p.key AS name, option.value ->> 'key' AS key,
            option.value ->> 'label' AS label, option.value::text AS option
       FROM databases d
       JOIN properties p ON p.tenant_id = d.tenant_id AND p.database_id = d.id AND p.type IN ('select', 'multi_select')
       CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.config -> 'options', '[]')) option
      WHERE d.tenant_id = app_tenant_default() AND d.system`,
  );

  const memberValues = await client.query<{
    user_id: string;
    item_id: string;
    property_id: string;
    database_key: string;
    property_key: string;
    value: unknown;
  }>(
    `DELETE FROM member_property_values v USING properties p, databases d
      WHERE v.tenant_id = app_tenant_default() AND v.item_id = ANY($1::uuid[])
        AND p.tenant_id = v.tenant_id AND p.id = v.property_id AND d.tenant_id = p.tenant_id AND d.id = p.database_id
      RETURNING v.user_id, v.item_id, v.property_id, coalesce(${DATABASE_KEY_SQL}, d.id::text) AS database_key, p.key AS property_key,
                v.value`,
    [itemIds],
  );
  const takenValues = memberValues.rowCount === 0 ? [] : memberValues.rows;
  // A stored response belongs to a request, not to an item: it stays with a space that goes on.
  const responses = set
    ? { rows: [] }
    : await client.query<{ row: string }>(
        `SELECT to_jsonb(r)::text AS row FROM idempotent_responses r
          WHERE r.tenant_id = app_tenant_default() AND r.user_id = $1 AND r.expires_at > now()`,
        [ownerUserId],
      );
  const calendarProjectIds = await listIds(
    client,
    `SELECT owner_project_item_id AS id FROM databases
      WHERE tenant_id = app_tenant_default() AND owner_module_id = $1 AND owner_project_item_id IS NOT NULL`,
    [CALENDARS_MODULE_ID],
  );

  const edges = await client.query<{
    id: string;
    relation_definition_id: string;
    item_a: string;
    item_b: string;
    metadata: string;
  }>(
    `DELETE FROM item_relations
      WHERE tenant_id = app_tenant_default()
        AND (item_a = ANY($1::uuid[]) OR item_b = ANY($1::uuid[]) OR relation_definition_id = ANY($2::uuid[]))
      RETURNING id, relation_definition_id, item_a, item_b, metadata::text AS metadata`,
    [itemIds, definitionIds],
  );

  const copied = new Set(set?.copiedMailIds);
  const taking: TakeDocuments =
    takeDocuments ??
    (async () => {
      const read = await readSpacePages(client, itemIds, waiting);
      return { pages: read, docs: await takeDocs(client, read, { leaveDetached: set !== undefined }) };
    });
  const { pages, docs } = await taking(client, itemIds);
  const blobReferences = await listBlobReferences(client, itemIds);
  const mailBlobs = await listMailBlobIds(client, [...itemIds, ...(set?.copiedMailIds ?? [])]);
  const blobs = await readSourceBlobs(client, [
    ...new Set([...blobReferences.map((reference) => reference.blobId), ...mailBlobs]),
  ]);
  const preparations = await readPreparations(client, itemIds);

  // Before the parts take these rows.
  const recordedIds = await listRecordedItemIds(client, itemIds);
  const partReturns: PartReturn[] = [];
  for (const part of TRANSFER_PARTS) {
    const override = overrides[part.name];
    const bring = override
      ? await override(half, itemIds, schema, set !== undefined)
      : await part.takeBack?.(half, itemIds, schema, set !== undefined);
    if (bring) partReturns.push(bring);
  }

  const all = [itemIds];
  const createKeys = await takeRows(client, "idempotency_keys", "x.item_id = ANY($1::uuid[])", all);
  const series = await takeRows(client, "task_recurrence", "x.item_id = ANY($1::uuid[])", all);
  const keptDates = await takeRows(client, "project_kept_dates", "x.item_id = ANY($1::uuid[])", all);
  const ofSet = set !== undefined;
  const valueLinkSources = await takeRows(
    client,
    "value_link_sources",
    `NOT $1::boolean OR x.source_item_id = ANY($2::uuid[]) OR x.link_id IN (SELECT l.id FROM value_links l
       WHERE l.tenant_id = x.tenant_id AND l.item_id = ANY($2::uuid[]))`,
    [ofSet, itemIds],
  );
  const valueLinks = await takeRows(client, "value_links", "NOT $1::boolean OR x.item_id = ANY($2::uuid[])", [
    ofSet,
    itemIds,
  ]);
  const grants = await takeRows(
    client,
    "agent_database_grants",
    "NOT $1::boolean OR x.project_item_id = ANY($2::uuid[]) OR x.database_id = ANY($3::uuid[])",
    [ofSet, itemIds, databaseIds],
  );
  const viewItems = await takeRows(
    client,
    "view_items",
    `NOT $1::boolean OR x.item_id = ANY($2::uuid[]) OR x.view_id IN (SELECT v.id FROM views v
       WHERE v.tenant_id = x.tenant_id AND v.database_id = ANY($3::uuid[]))`,
    [ofSet, itemIds, databaseIds],
  );
  const views = await takeRows(
    client,
    "views",
    "x.database_id = ANY($2::uuid[]) OR (NOT $1::boolean AND x.created_by <> 'system')",
    [ofSet, databaseIds],
  );
  const origins = await takeWholeRows(client, "item_origins", "item_id", itemIds);
  const signals = await takeWholeRows(client, "project_mail_signals", "project_item_id", itemIds);

  const mail = await takeMail(client, set && itemIds, copies?.mail);

  await deleteWhatReturnsAsNew(client, itemIds);
  await assertUnreferenced(client, "items", itemIds);
  const rows = await takeRows(client, "items", "x.id = ANY($1::uuid[])", all);
  if (rows.length !== itemIds.length) throw new Error("An item of the space was deleted by others");

  const dependencies = await takeRows(client, "rollup_dependencies", "x.rollup_property_id = ANY($1::uuid[])", [
    propertyIds,
  ]);
  await assertUnreferenced(client, "relation_definitions", definitionIds);
  const definitions = await takeRows(client, "relation_definitions", "x.id = ANY($1::uuid[])", [definitionIds]);
  await assertUnreferenced(client, "properties", propertyIds);
  const properties = await takeRows(client, "properties", "x.id = ANY($1::uuid[])", [propertyIds]);
  await assertUnreferenced(client, "databases", databaseIds);
  const databases = await takeRows(client, "databases", "x.id = ANY($1::uuid[])", [databaseIds]);

  return {
    partReturns,
    schema,
    agent,
    items: [...rows, ...(copies?.items ?? [])].map((row) => ({ ...itemSchema.parse(JSON.parse(row)), row })),
    calendarProjectIds,
    databases,
    properties,
    definitions,
    dependencies,
    edges: [
      // An edge of a conversation that stays ends with what left; the copy has its own.
      ...edges.rows
        .filter((row) => !copied.has(row.item_a) && !copied.has(row.item_b))
        .map((row) => ({
          id: row.id,
          definitionId: row.relation_definition_id,
          itemA: row.item_a,
          itemB: row.item_b,
          metadata: row.metadata,
        })),
      ...(copies?.edges ?? []),
    ],
    views,
    viewItems,
    series,
    keptDates,
    createKeys,
    responses: responses.rows.map((row) => row.row),
    valueLinks,
    valueLinkSources,
    grants,
    origins,
    signals,
    memberValues: takenValues.map((row) => ({
      userId: row.user_id,
      itemId: row.item_id,
      propertyId: row.property_id,
      databaseKey: row.database_key,
      propertyKey: row.property_key,
      value: row.value,
    })),
    options: set ? usedOptions(options.rows, schema, rows, takenValues) : options.rows,
    pages,
    docs,
    blobReferences,
    blobs,
    preparations,
    recordedIds,
    mail,
  };
}

/** The options the values of the taken items name. */
function usedOptions(
  options: readonly SpaceOption[],
  schema: SystemSchema,
  itemRows: readonly string[],
  memberValues: readonly { database_key: string; property_key: string; value: unknown }[],
): SpaceOption[] {
  const databaseKeys = new Map([...schema.databases].map(([key, id]) => [id, key]));
  const used = new Set<string>();
  const add = (name: string, value: unknown): void => {
    for (const entry of Array.isArray(value) ? (value as unknown[]) : [value]) {
      if (typeof entry === "string") used.add(`${name}=${entry}`);
    }
  };
  for (const row of itemRows) {
    const item = itemSchema.parse(JSON.parse(row));
    const databaseKey = databaseKeys.get(item.database_id);
    if (databaseKey === undefined) continue;
    for (const [key, value] of Object.entries(item.properties)) add(`${databaseKey}.${key}`, value);
  }
  for (const value of memberValues) add(`${value.database_key}.${value.property_key}`, value.value);
  return options.filter((option) => used.has(`${option.name}=${option.key}`));
}

async function takeWholeRows(
  client: PoolClient,
  table: "item_origins" | "project_mail_signals",
  column: "item_id" | "project_item_id",
  itemIds: readonly string[],
): Promise<string[]> {
  // The types of `table` and `column` are the closed lists of what is interpolated.
  const { rows } = await client.query<{ row: string }>(
    `DELETE FROM ${table} x WHERE x.tenant_id = app_tenant_default() AND x.${column} = ANY($1::uuid[])
     RETURNING to_jsonb(x)::text AS row`,
    [itemIds],
  );
  return rows.map((row) => row.row);
}

/**
 * Rows that name a returned item and do not cross: the target builds them anew, or they are the space's own history,
 * which ends with it.
 */
async function deleteWhatReturnsAsNew(client: PoolClient, itemIds: readonly string[]): Promise<void> {
  for (const table of ["item_search_index", "person_email_index", "item_automation"]) {
    // The names of this list are what is interpolated.
    await client.query(`DELETE FROM ${table} WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])`, [
      itemIds,
    ]);
  }
  await client.query(
    `UPDATE semp_problems SET project_item_id = NULL
      WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])`,
    [itemIds],
  );
  await client.query(
    "UPDATE space_profiles SET project_item_id = NULL WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])",
    [itemIds],
  );
}
