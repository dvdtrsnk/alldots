// The part `items`: the projects and tasks of a shared project with their edges, series, options, personal values and
// value links, the rows and the schema of its inline databases, and the copies of its people and companies.
import type { PoolClient } from "pg";
import { z } from "zod";
import { enqueueRollupBackfill } from "../../rollup/recompute.js";
import {
  COMPANIES_MODULE_ID,
  FILES_MODULE_ID,
  PEOPLE_MODULE_ID,
  PROJECTS_MODULE_ID,
} from "../../seed/tenDatabaseKeys.js";
import { LAST_CONTACT_FLOOR_KEY, LAST_CONTACT_PROPERTY_KEY } from "../../people/lastContactKeys.js";
import { insertCopies, saveCopyBase } from "../copiesStore.js";
import { COMPANY_EDGES_KEY } from "../copyRecordKeys.js";
import { assertUnreferenced, insertRows, requireRowCount, takeRows } from "../movedRows.js";
import { keepMovedCreateKeys } from "../movedCreateKeysStore.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { parkTakenRows, takePrivateNotes } from "../parkedRowsStore.js";
import type { ProjectSet } from "../projectSet.js";
import { readPreparedBlobs } from "../transferBlobsStore.js";
import { readWithheldValues, withoutWithheld } from "../returnedValuesStore.js";
import {
  DATABASE_KEY_SQL,
  mapSystemIds,
  requireDatabaseId,
  requireDefinition,
  type SystemSchema,
} from "../systemSchema.js";
import { saveSharedProjectPlaces } from "../../projects/sharedProjectPlacesStore.js";
import { insertEdges, placeTasks, readEdgesOfCopies, takeEdges } from "./edges.js";
import { insertInlineSchema, insertViews, readInlineSchema, takeInlineSchema, takeViews } from "./inlineDatabases.js";
import { ITEMS_CLASSES } from "./itemsClasses.js";
import type { PartInsert, TransferPart } from "./part.js";
import { enqueueMovedTaskJobs, insertSeries, skipMovedDays, stripTrails, takeSeries } from "./series.js";
import { insertValueLinks, takeValueLinks } from "./valueLinks.js";

/** The names of a person's areas: never told to a space, and kept in the person's place of the project. */
const AREAS_KEY = "tags";

const propertiesSchema = z.record(z.string(), z.unknown());
const areasSchema = z.array(z.string());

export const itemsPart: TransferPart = {
  name: "items",
  classes: ITEMS_CLASSES,
  related: () => Promise.resolve([]),
  take: takeItems,
};

async function takeItems(half: TransferHalf, set: ProjectSet, target: SystemSchema): Promise<PartInsert> {
  const { client, transfer } = half;
  const systemIds = mapSystemIds(set.schema, target);
  await assertItemsCross(client, set, target, systemIds);

  const personalValues = await readPersonalValues(client, set, target);
  const trails = await stripTrails(half, set);
  await savePlaces(half, set);
  const copies = await readCopies(half, set);
  const options = await readUsedOptions(client, set, target, copies);
  const ids = new Map([
    ...systemIds,
    ...set.reusedCopies,
    ...[...copies].map(([original, copy]) => [original, copy.id] as const),
  ]);
  const personal = [...personalValues, ...(await takeKeptNotes(client, set, target))];

  const inline = await readInlineSchema(client, set.databaseIds, new Set(systemIds.keys()));
  const edges = await takeEdges(half, set, inline, ids, new Set([...set.reusedCopies.keys(), ...copies.keys()]));
  const copiedEdges = await readEdgesOfCopies(client, set, ids);
  await recordCompanyEdges(half, set, copies, copiedEdges);
  const links = await takeValueLinks(half, set);
  await keepMovedCreateKeys(client, set.itemIds, transfer.spaceTenantId);
  const createKeys = await takeRows(client, "idempotency_keys", "x.item_id = ANY($1::uuid[])", [set.itemIds]);
  const series = await takeSeries(half, set);
  await skipMovedDays(half, set);
  const keptDates = await takeRows(client, "project_kept_dates", "x.item_id = ANY($1::uuid[])", [set.itemIds]);
  await parkTakenRows(client, transfer.spaceTenantId, "item_origins", "item_id", "x.item_id = ANY($1::uuid[])", [
    set.itemIds,
  ]);
  await parkTakenRows(
    client,
    transfer.spaceTenantId,
    "project_mail_signals",
    "project_item_id",
    "x.project_item_id = ANY($1::uuid[])",
    [set.itemIds],
  );
  const grants = await takeRows(
    client,
    "agent_database_grants",
    "x.project_item_id = ANY($1::uuid[]) AND x.database_id = ANY($2::uuid[])",
    [set.itemIds, set.databaseIds],
  );
  await parkTakenRows(
    client,
    transfer.spaceTenantId,
    "agent_database_grants",
    "project_item_id",
    "x.project_item_id = ANY($1::uuid[]) OR x.database_id = ANY($2::uuid[])",
    [set.itemIds, set.databaseIds],
  );
  const views = await takeViews(half, set, inline, ids);
  await client.query(
    "DELETE FROM item_search_index WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])",
    [set.itemIds],
  );
  await assertUnreferenced(client, "items", set.itemIds);
  const items = await takeRows(client, "items", "x.id = ANY($1::uuid[])", [set.itemIds]);
  if (items.length !== set.itemIds.length) throw new Error("An item of the project was deleted by others");
  const schema = await takeInlineSchema(half, set, inline);

  return async ({ client: into, transfer: { ownerUserId, direction } }) => {
    const databaseMap = Object.fromEntries(systemIds);
    await addOptions(into, options);
    await insertInlineSchema(into, schema, databaseMap);
    await insertMovedItems(into, items, {
      databaseMap,
      trails,
      leavingKeys: leavingKeysOf(set, target),
      unhostedTaskIds: edges.unhostedTaskIds,
    });
    await insertCopiedItems(into, [...copies.values()], ownerUserId);
    await insertViews(into, views, set.itemIds);
    await insertSeries(into, series);
    await insertRows(into, "project_kept_dates", keptDates);
    await insertRows(into, "idempotency_keys", createKeys, { database_id: MAPPED_DATABASE }, [
      JSON.stringify(databaseMap),
    ]);
    await insertValueLinks(into, links);
    await insertRows(into, "agent_database_grants", grants);
    await insertPersonalValues(into, personal, ownerUserId);
    await insertEdges(into, [...edges.moved, ...copiedEdges]);
    if (direction !== "item") await placeTasks(into, set, target);
    await enqueueMovedTaskJobs(into, set, edges.unhostedTaskIds);
    await enqueueRollups(into);
  };
}

/** The values of rollups are left behind with the rest of `computed`; the space computes those of its rows. */
export async function enqueueRollups(client: PoolClient): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM properties p
      WHERE tenant_id = app_tenant_default() AND type = 'rollup'
        AND EXISTS (SELECT 1 FROM items WHERE tenant_id = p.tenant_id AND database_id = p.database_id)
      ORDER BY id`,
  );
  for (const { id } of rows) await enqueueRollupBackfill(client, id);
}

const MAPPED_DATABASE = "coalesce(($2::jsonb ->> x.database_id::text)::uuid, x.database_id)";

/**
 * Throws for a moved or copied item of a database the target does not have, and for a value the target has no property
 * for: the schema of People and Companies is locked, so no person has a column of their own there.
 */
async function assertItemsCross(
  client: PoolClient,
  set: ProjectSet,
  target: SystemSchema,
  systemIds: ReadonlyMap<string, string>,
): Promise<void> {
  const { rows } = await client.query<{ database_id: string; database_key: string | null; key: string | null }>(
    `SELECT DISTINCT i.database_id, ${DATABASE_KEY_SQL} AS database_key, value.key
       FROM items i
       JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
       LEFT JOIN LATERAL jsonb_each(i.properties) value ON d.system AND value.value <> 'null'
      WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[])`,
    [[...set.itemIds, ...set.personIds, ...set.companyIds]],
  );
  for (const row of rows) {
    if (set.databaseIds.includes(row.database_id)) continue;
    if (!systemIds.has(row.database_id))
      throw new Error("An item of the project is of a database a space does not have");
    if (row.key !== null && !target.properties.has(`${row.database_key}.${row.key}`)) {
      throw new Error(`A space has no property for '${row.database_key}.${row.key}'`);
    }
  }
}

export interface UsedOption {
  /** Of the target. */
  propertyId: string;
  key: string;
  /** JSON text. */
  option: string;
}

/** The options of system selects that a moved or copied item has, but for the areas of a project. */
export async function readUsedOptions(
  client: PoolClient,
  set: ProjectSet,
  target: SystemSchema,
  copies: ReadonlyMap<string, CopiedItem>,
): Promise<UsedOption[]> {
  const { rows } = await client.query<{ database_key: string; property_key: string; key: string; option: string }>(
    `SELECT DISTINCT ON (${DATABASE_KEY_SQL}, p.key, option.value ->> 'key')
            ${DATABASE_KEY_SQL} AS database_key, p.key AS property_key, option.value ->> 'key' AS key, option.value::text AS option
       FROM (SELECT ${DATABASE_KEY_SQL} AS database_key, item.properties
               FROM items item JOIN databases d ON d.tenant_id = item.tenant_id AND d.id = item.database_id AND d.system
              WHERE item.tenant_id = app_tenant_default() AND item.id = ANY($1::uuid[])
             UNION ALL
             SELECT copy.database_key, copy.properties::jsonb
               FROM unnest($2::text[], $3::text[]) AS copy (database_key, properties)) i
       JOIN databases d ON d.tenant_id = app_tenant_default() AND d.system AND ${DATABASE_KEY_SQL} = i.database_key
       JOIN properties p ON p.tenant_id = d.tenant_id AND p.database_id = d.id AND p.type IN ('select', 'multi_select')
       CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.config -> 'options', '[]')) option
      WHERE NOT (i.database_key = $4 AND p.key = $5)
        AND (i.properties -> p.key = option.value -> 'key' OR i.properties -> p.key @> jsonb_build_array(option.value -> 'key'))`,
    [
      set.itemIds,
      // As the copies were made, which is less than an original holds.
      [...copies.values()].map((copy) => copy.databaseKey),
      [...copies.values()].map((copy) => copy.properties),
      PROJECTS_MODULE_ID,
      AREAS_KEY,
    ],
  );
  return rows.flatMap((row) => {
    const property = target.properties.get(`${row.database_key}.${row.property_key}`);
    return property ? [{ propertyId: property.id, key: row.key, option: row.option }] : [];
  });
}

export async function addOptions(client: PoolClient, used: readonly UsedOption[]): Promise<void> {
  for (const { propertyId, key, option } of used) {
    await client.query(
      `UPDATE properties SET config = jsonb_set(config, '{options}', coalesce(config -> 'options', '[]') || $3::jsonb)
        WHERE tenant_id = app_tenant_default() AND id = $1
          AND NOT coalesce(config -> 'options', '[]') @> jsonb_build_array(jsonb_build_object('key', $2::text))`,
      [propertyId, key, `[${option}]`],
    );
  }
}

interface PersonalValue {
  itemId: string;
  /** Of the target. */
  propertyId: string;
  /** JSON text. */
  value: string;
}

/** What the target keeps per member and a personal tenant in the item: the owner's pins, order and reminders. */
async function readPersonalValues(client: PoolClient, set: ProjectSet, target: SystemSchema): Promise<PersonalValue[]> {
  const { rows } = await client.query<{ item_id: string; database_key: string; key: string; value: string }>(
    `SELECT i.id AS item_id, ${DATABASE_KEY_SQL} AS database_key, value.key, value.value::text AS value
       FROM items i
       JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id AND d.system
       CROSS JOIN LATERAL jsonb_each(i.properties) value
      WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[]) AND value.value <> 'null'
        AND ${DATABASE_KEY_SQL} || '.' || value.key = ANY($2::text[])`,
    [set.itemIds, [...target.properties].filter(([, property]) => property.personal).map(([name]) => name)],
  );
  return rows.flatMap((row) => {
    const property = target.properties.get(`${row.database_key}.${row.key}`);
    return property ? [{ itemId: row.item_id, propertyId: property.id, value: row.value }] : [];
  });
}

/** The edges made between copied people and companies, kept with each person's base: an unlink removes those only. */
export async function recordCompanyEdges(
  { client, transfer }: TransferHalf,
  set: ProjectSet,
  copies: ReadonlyMap<string, CopiedItem>,
  edges: readonly { id: string; itemA: string; itemB: string }[],
): Promise<void> {
  const originalsOfCompanies = new Map(
    set.companyIds.flatMap((id) => {
      const copy = copies.get(id);
      return copy ? [[copy.id, id] as const] : [];
    }),
  );
  for (const personId of set.personIds) {
    const person = copies.get(personId);
    if (!person || personId === set.selfPersonId) continue;
    const made = Object.fromEntries(
      edges.flatMap((edge) => {
        const company =
          edge.itemA === person.id
            ? originalsOfCompanies.get(edge.itemB)
            : edge.itemB === person.id
              ? originalsOfCompanies.get(edge.itemA)
              : undefined;
        return company === undefined ? [] : [[company, edge.id] as const];
      }),
    );
    await saveCopyBase(client, transfer.spaceTenantId, personId, {
      ...z.record(z.string(), z.unknown()).parse(JSON.parse(person.properties)),
      [COMPANY_EDGES_KEY]: made,
    });
  }
}

const PRIVATE_NOTE_KEY = "privateNote";

/** The private notes the owner had when the project came back the last time. */
async function takeKeptNotes(client: PoolClient, set: ProjectSet, target: SystemSchema): Promise<PersonalValue[]> {
  const notes = await takePrivateNotes(client, set.itemIds);
  if (notes.length === 0) return [];
  const { rows } = await client.query<{ id: string; database_key: string }>(
    `SELECT i.id, ${DATABASE_KEY_SQL} AS database_key FROM items i
       JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id AND d.system
      WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[])`,
    [notes.map((note) => note.item_id)],
  );
  const databaseKeys = new Map(rows.map((row) => [row.id, row.database_key]));
  const kept = new Map<string, PersonalValue>();
  for (const note of notes) {
    const property = target.properties.get(`${databaseKeys.get(note.item_id)}.${PRIVATE_NOTE_KEY}`);
    if (!property) continue;
    kept.set(note.item_id, { itemId: note.item_id, propertyId: property.id, value: JSON.stringify(note.value) });
  }
  return [...kept.values()];
}

export async function insertPersonalValues(
  client: PoolClient,
  values: readonly PersonalValue[],
  ownerUserId: string,
): Promise<void> {
  if (values.length === 0) return;
  const result = await client.query(
    `INSERT INTO member_property_values (user_id, item_id, property_id, value)
     SELECT $1, item_id, property_id, value::jsonb
       FROM unnest($2::uuid[], $3::uuid[], $4::text[]) AS row (item_id, property_id, value)`,
    [ownerUserId, values.map((v) => v.itemId), values.map((v) => v.propertyId), values.map((v) => v.value)],
  );
  requireRowCount(result, values.length, "the insert of the owner's personal values");
}

/** The owner's own place of each moved project: its areas, and for the root the project it was below. */
async function savePlaces({ client, transfer }: TransferHalf, set: ProjectSet): Promise<void> {
  const { rows } = await client.query<{ id: string; areas: unknown; parent_id: string | null }>(
    `SELECT project.id,
            CASE WHEN jsonb_typeof(project.properties -> $3) = 'array' THEN project.properties -> $3 END AS areas,
            (SELECT edge.item_a FROM item_relations edge
              WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $4
                AND edge.item_b = project.id AND project.id = $5 AND edge.item_a <> ALL($1::uuid[])
              LIMIT 1) AS parent_id
       FROM items project
      WHERE project.tenant_id = app_tenant_default() AND project.id = ANY($1::uuid[]) AND project.database_id = $2`,
    [
      set.itemIds,
      requireDatabaseId(set.schema, PROJECTS_MODULE_ID),
      AREAS_KEY,
      requireDefinition(set.schema, "projects.subprojects").id,
      // A moved item gets its place in the space, so none of its own is saved as a project root's.
      transfer.direction === "item" ? null : set.rootItemId,
    ],
  );
  await saveSharedProjectPlaces(
    client,
    rows.map((row) => ({
      spaceId: transfer.spaceTenantId,
      projectId: row.id,
      areas: areasSchema.parse(row.areas ?? []),
      parentProjectId: row.parent_id,
    })),
  );
}

/** The keys that leave `items.properties` on the way, by database of the source. */
function leavingKeysOf(set: ProjectSet, target: SystemSchema): Record<string, string[]> {
  const leaving: Record<string, string[]> = {
    [requireDatabaseId(set.schema, PROJECTS_MODULE_ID)]: [AREAS_KEY],
  };
  for (const [name, property] of set.schema.properties) {
    if (target.properties.get(name)?.personal) (leaving[property.databaseId] ??= []).push(property.key);
  }
  return leaving;
}

/** `unhostedTaskIds` are the tasks whose event stays: they have their own day again, not the one of the event. */
async function insertMovedItems(
  client: PoolClient,
  items: readonly string[],
  map: {
    databaseMap: Readonly<Record<string, string>>;
    trails: Readonly<Record<string, unknown>>;
    leavingKeys: Readonly<Record<string, readonly string[]>>;
    unhostedTaskIds: readonly string[];
  },
): Promise<void> {
  await insertRows(
    client,
    "items",
    items,
    {
      database_id: MAPPED_DATABASE,
      properties: `(x.properties - ARRAY(SELECT jsonb_array_elements_text($3::jsonb -> x.database_id::text)))
        || CASE WHEN $4::jsonb ? x.id::text THEN jsonb_build_object('sinceTime', $4::jsonb -> x.id::text) ELSE '{}' END
        || CASE WHEN x.id = ANY($5::uuid[])
                THEN jsonb_build_object('hiddenUntil', NULL, 'effectiveDate', x.properties -> 'date') ELSE '{}' END`,
      // Only values the server computes stand there; the jobs of the target compute them again.
      computed: "'{}'::jsonb",
    },
    [JSON.stringify(map.databaseMap), JSON.stringify(map.leavingKeys), JSON.stringify(map.trails), map.unhostedTaskIds],
  );
}

export interface CopiedItem {
  id: string;
  databaseKey: string;
  /** JSON text. */
  properties: string;
}

/**
 * The copies of the project's people, companies and shared files, by original: all values, but of the owner's own person
 * the name.
 */
export async function readCopies(
  { client, transfer }: TransferHalf,
  set: ProjectSet,
): Promise<Map<string, CopiedItem>> {
  const originalIds = [...set.personIds, ...set.companyIds, ...set.fileCopyIds];
  const copies = new Map<string, CopiedItem>();
  const prepared = await readPreparedBlobs(client, transfer.id);
  const newBlobIds = [...prepared.values()].map((blob) => [blob.oldBlobId, blob.newBlobId] as const);
  for (const [kind, databaseKey, originals] of [
    ["person", PEOPLE_MODULE_ID, set.personIds],
    ["company", COMPANIES_MODULE_ID, set.companyIds],
    ["file", FILES_MODULE_ID, set.fileCopyIds],
  ] as const) {
    const { rows } = await client.query<{ id: string; properties: string }>(
      `SELECT id, (CASE WHEN id = $2 THEN jsonb_build_object('name', properties -> 'name') ELSE properties END)::text AS properties
         FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])
        ORDER BY id FOR UPDATE`,
      [originals, set.selfPersonId],
    );
    // Read once the rows are locked, so it matches them.
    const withheld = await readWithheldValues(client, set.copyProjectId, originalIds);
    const made = rows.map((row) => {
      // Else the row's own text, whose numbers no parse rounds.
      const left = withheld.get(row.id);
      if (!left) return row;
      return {
        id: row.id,
        properties: JSON.stringify(withoutWithheld(propertiesSchema.parse(JSON.parse(row.properties)), left)),
      };
    });
    const ids = await insertCopies(
      client,
      transfer.spaceTenantId,
      kind,
      // The return compares a file copy with what the space was given, which names the space's blobs.
      made.map((row) => ({ id: row.id, base: kind === "file" ? withIds(row.properties, newBlobIds) : row.properties })),
    );
    for (const row of made) {
      const id = ids.get(row.id);
      if (id !== undefined) copies.set(row.id, { id, databaseKey, properties: row.properties });
    }
  }
  return copies;
}

function withIds(json: string, ids: readonly (readonly [string, string])[]): string {
  let next = json;
  for (const [from, to] of ids) next = next.replaceAll(from, to);
  return next;
}

export async function insertCopiedItems(
  client: PoolClient,
  copies: readonly CopiedItem[],
  ownerUserId: string,
): Promise<void> {
  if (copies.length === 0) return;
  const result = await client.query(
    `INSERT INTO items (id, database_id, properties, computed, created_by, last_edited_by)
     SELECT copy.id, d.id, copy.properties::jsonb,
            CASE WHEN copy.database_key = $5 AND copy.properties::jsonb ->> $6 IS NOT NULL
                 THEN jsonb_build_object($7::text, copy.properties::jsonb -> $6) ELSE '{}' END,
            $4, $4
       FROM unnest($1::uuid[], $2::text[], $3::text[]) AS copy (id, database_key, properties)
       JOIN databases d ON d.tenant_id = app_tenant_default() AND d.system AND ${DATABASE_KEY_SQL} = copy.database_key`,
    [
      copies.map((c) => c.id),
      copies.map((c) => c.databaseKey),
      copies.map((c) => c.properties),
      ownerUserId,
      PEOPLE_MODULE_ID,
      LAST_CONTACT_PROPERTY_KEY,
      LAST_CONTACT_FLOOR_KEY,
    ],
  );
  requireRowCount(result, copies.length, "the insert of copied items");
}
