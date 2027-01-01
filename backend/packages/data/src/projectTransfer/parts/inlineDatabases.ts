// The inline databases of a shared project: their columns, relations, rollups, views and settings move with their ids.
// A column that points to a database that stays is parked, and so is a rollup over it.
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { requireAffectedRows } from "../../db/pool.js";
import { insertCopies } from "../copiesStore.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { assertUnreferenced, insertRows, requireRowCount, takeRows } from "../movedRows.js";
import { insertParkedRows, parkTakenRows } from "../parkedRowsStore.js";
import type { ProjectSet } from "../projectSet.js";
import { adaptViewConfig } from "./viewConfigTransfer.js";

/** What of the schema of the moved databases crosses, read before anything is deleted. */
export interface InlineSchema {
  /** Every definition with a side in a moved database: each leaves the source. */
  definitionIds: readonly string[];
  parkedDefinitionIds: readonly string[];
  parkedPropertyIds: readonly string[];
  /** The keys of the parked properties by database. */
  parkedKeys: ReadonlyMap<string, ReadonlySet<string>>;
  /** Properties of databases that stay, paired with one that moves. */
  widowedPropertyIds: readonly string[];
}

/** `crossing` holds the system databases the space has too. */
export async function readInlineSchema(
  client: PoolClient,
  databaseIds: readonly string[],
  crossing: ReadonlySet<string>,
): Promise<InlineSchema> {
  const moved = new Set(databaseIds);
  const properties = await client.query<{
    id: string;
    database_id: string;
    key: string;
    type: string;
    target: string | null;
    migration_status: string;
  }>(
    `SELECT id, database_id, key, type, config ->> 'targetDatabaseId' AS target, migration_status FROM properties
      WHERE tenant_id = app_tenant_default() AND database_id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [databaseIds],
  );
  if (properties.rows.some((row) => row.migration_status === "pending" || row.migration_status === "running")) {
    throw new Error("A column of the project is being converted to another type");
  }
  const definitions = await client.query<{
    id: string;
    property_id_a: string;
    property_id_b: string | null;
    database_a: string;
    database_b: string | null;
  }>(
    `SELECT rd.id, rd.property_id_a, rd.property_id_b, a.database_id AS database_a, b.database_id AS database_b
       FROM relation_definitions rd
       JOIN properties a ON a.tenant_id = rd.tenant_id AND a.id = rd.property_id_a
       LEFT JOIN properties b ON b.tenant_id = rd.tenant_id AND b.id = rd.property_id_b
      WHERE rd.tenant_id = app_tenant_default()
        AND (a.database_id = ANY($1::uuid[]) OR b.database_id = ANY($1::uuid[]))`,
    [databaseIds],
  );
  const dependencies = await client.query<{ rollup_property_id: string; relation_definition_id: string }>(
    `SELECT dependency.rollup_property_id, dependency.relation_definition_id
       FROM rollup_dependencies dependency
       JOIN properties p ON p.tenant_id = dependency.tenant_id AND p.id = dependency.rollup_property_id
      WHERE dependency.tenant_id = app_tenant_default() AND p.database_id = ANY($1::uuid[])`,
    [databaseIds],
  );

  const crosses = (databaseId: string | null) =>
    databaseId !== null && (moved.has(databaseId) || crossing.has(databaseId));
  const parkedProperties = new Set(
    properties.rows.filter((row) => row.type === "relation" && !crosses(row.target)).map((row) => row.id),
  );
  const parkedDefinitions = new Set(
    definitions.rows
      .filter(
        (row) =>
          parkedProperties.has(row.property_id_a) ||
          (row.property_id_b !== null && parkedProperties.has(row.property_id_b)),
      )
      .map((row) => row.id),
  );
  for (const dependency of dependencies.rows) {
    if (parkedDefinitions.has(dependency.relation_definition_id)) parkedProperties.add(dependency.rollup_property_id);
  }
  const parkedKeys = new Map<string, Set<string>>();
  for (const row of properties.rows) {
    if (!parkedProperties.has(row.id)) continue;
    parkedKeys.set(row.database_id, (parkedKeys.get(row.database_id) ?? new Set()).add(row.key));
  }
  return {
    definitionIds: definitions.rows.map((row) => row.id),
    parkedDefinitionIds: [...parkedDefinitions],
    parkedPropertyIds: [...parkedProperties],
    parkedKeys,
    widowedPropertyIds: definitions.rows.flatMap((row) => [
      ...(moved.has(row.database_a) ? [] : [row.property_id_a]),
      ...(row.property_id_b === null || row.database_b === null || moved.has(row.database_b)
        ? []
        : [row.property_id_b]),
    ]),
  };
}

export interface TakenViews {
  rows: readonly string[];
  /** The new configuration of a view that named something that did not cross as it was, as JSON by view id. */
  configs: Readonly<Record<string, unknown>>;
}

/**
 * Takes the views of the moved databases. `ids` maps what a configuration names to its counterpart in the target. A
 * view of another database stays; it only forgets a creator that moves, and a list picked by hand the moved items.
 */
export async function takeViews(
  { client, transfer }: TransferHalf,
  set: ProjectSet,
  schema: InlineSchema,
  ids: ReadonlyMap<string, string>,
): Promise<TakenViews> {
  await parkTakenRows(client, transfer.spaceTenantId, "view_items", "item_id", "x.item_id = ANY($1::uuid[])", [
    set.itemIds,
  ]);
  const orphaned = await client.query<{ id: string; creator_project_item_id: string }>(
    `WITH named AS (
       SELECT id, creator_project_item_id FROM views
        WHERE tenant_id = app_tenant_default() AND creator_project_item_id = ANY($1::uuid[])
          AND (database_id IS NULL OR NOT database_id = ANY($2::uuid[])) FOR UPDATE
     )
     UPDATE views SET creator_project_item_id = NULL FROM named WHERE views.id = named.id
     RETURNING named.id, named.creator_project_item_id`,
    [set.itemIds, set.databaseIds],
  );
  await insertParkedRows(
    client,
    transfer.spaceTenantId,
    "views",
    orphaned.rows.map((row) => ({ itemId: row.creator_project_item_id, row: JSON.stringify(row) })),
  );

  const itemIds = new Set(set.itemIds);
  const rows = await takeRows(client, "views", "x.database_id = ANY($1::uuid[])", [set.databaseIds]);
  const configs: Record<string, unknown> = {};
  const changed: { itemId: null; row: string }[] = [];
  for (const row of rows) {
    const view = viewRowSchema.parse(JSON.parse(row));
    const leavingKeys = schema.parkedKeys.get(view.database_id) ?? new Set();
    const config = adaptViewConfig(view.config, { leavingKeys, itemIds, ids });
    const creator = view.creator_project_item_id;
    const lostCreator = creator !== null && !itemIds.has(creator);
    if (config !== null) configs[view.id] = config;
    if (config === null && !lostCreator) continue;
    const parked = {
      id: view.id,
      ...(config === null ? {} : { config: view.config, adapted: config }),
      ...(lostCreator ? { creator_project_item_id: creator } : {}),
    };
    changed.push({ itemId: null, row: JSON.stringify(parked) });
  }
  await insertParkedRows(client, transfer.spaceTenantId, "views", changed);
  return { rows, configs };
}

const viewRowSchema = z.object({
  id: z.uuid(),
  database_id: z.uuid(),
  config: z.record(z.string(), z.unknown()),
  creator_project_item_id: z.uuid().nullable(),
});

export async function insertViews(client: PoolClient, views: TakenViews, itemIds: readonly string[]): Promise<void> {
  await insertRows(
    client,
    "views",
    views.rows,
    {
      config: "coalesce($2::jsonb -> x.id::text, x.config)",
      creator_project_item_id:
        "CASE WHEN x.creator_project_item_id = ANY($3::uuid[]) THEN x.creator_project_item_id END",
    },
    [JSON.stringify(views.configs), itemIds],
  );
}

export interface TakenSchema {
  databases: readonly string[];
  properties: readonly string[];
  definitions: readonly string[];
  dependencies: readonly string[];
}

/** Takes the databases with their schema, once their rows, edges, views and grants are gone. */
export async function takeInlineSchema(
  { client, transfer }: TransferHalf,
  set: ProjectSet,
  schema: InlineSchema,
): Promise<TakenSchema> {
  if (set.databaseIds.length === 0) return { databases: [], properties: [], definitions: [], dependencies: [] };
  const space = transfer.spaceTenantId;
  await keepTrashedRows(client, space, set.databaseIds);

  await parkRollupsOfStayingDatabases(client, space, set, schema);
  await parkTakenRows(client, space, "rollup_dependencies", null, "x.rollup_property_id = ANY($1::uuid[])", [
    schema.parkedPropertyIds,
  ]);
  const dependencies = await takeRows(
    client,
    "rollup_dependencies",
    `x.rollup_property_id IN (SELECT id FROM properties
        WHERE tenant_id = app_tenant_default() AND database_id = ANY($1::uuid[]))`,
    [set.databaseIds],
  );

  await assertUnreferenced(client, "relation_definitions", schema.definitionIds);
  await parkTakenRows(client, space, "relation_definitions", null, "x.id = ANY($1::uuid[])", [
    schema.parkedDefinitionIds,
  ]);
  const definitions = await takeRows(client, "relation_definitions", "x.id = ANY($1::uuid[])", [schema.definitionIds]);
  for (const propertyId of schema.widowedPropertyIds) await giveOwnDefinition(client, propertyId);

  const { rows: propertyRows } = await client.query<{ id: string }>(
    "SELECT id FROM properties WHERE tenant_id = app_tenant_default() AND database_id = ANY($1::uuid[])",
    [set.databaseIds],
  );
  await assertUnreferenced(
    client,
    "properties",
    propertyRows.map((row) => row.id),
  );
  await parkTakenRows(client, space, "properties", null, "x.id = ANY($1::uuid[])", [schema.parkedPropertyIds]);
  const properties = await takeRows(client, "properties", "x.database_id = ANY($1::uuid[])", [set.databaseIds]);

  await assertUnreferenced(client, "databases", set.databaseIds);
  const databases = await takeRows(client, "databases", "x.id = ANY($1::uuid[])", [set.databaseIds]);
  if (databases.length !== set.databaseIds.length) throw new Error("A database of the project was deleted by others");
  return { databases, properties, definitions, dependencies };
}

/** `ids` maps the system databases of the source to those of the target. */
export async function insertInlineSchema(
  client: PoolClient,
  schema: TakenSchema,
  ids: Readonly<Record<string, string>>,
): Promise<void> {
  const map = JSON.stringify(ids);
  await insertRows(client, "databases", schema.databases);
  await insertRows(
    client,
    "properties",
    schema.properties,
    {
      config: `CASE WHEN $2::jsonb ? (x.config ->> 'targetDatabaseId')
        THEN jsonb_set(x.config, '{targetDatabaseId}', $2::jsonb -> (x.config ->> 'targetDatabaseId')) ELSE x.config END`,
    },
    [map],
  );
  await insertRows(client, "relation_definitions", schema.definitions);
  await insertRows(
    client,
    "rollup_dependencies",
    schema.dependencies,
    { source_database_id: "coalesce(($2::jsonb ->> x.source_database_id::text)::uuid, x.source_database_id)" },
    [map],
  );
}

/** The trash stays with the owner: a hidden database, of which `project_transfer_copies` says whose it was. */
async function keepTrashedRows(
  client: PoolClient,
  spaceTenantId: string,
  databaseIds: readonly string[],
): Promise<void> {
  const kept = await insertCopies(
    client,
    spaceTenantId,
    "database",
    (await listDatabasesWithTrash(client, databaseIds)).map((id) => ({ id, base: null })),
  );
  for (const [original, copy] of kept) await keepTrashIn(client, original, copy, { hidden: true });
}

/**
 * The trash of databases that go on to another space stays in this one, each in a database that nothing gives back to the
 * one that moved. Ends the edges of those rows over its relation columns and to `movedItemIds`, and returns how many
 * those were.
 */
export async function keepTrashInSpace(
  client: PoolClient,
  databaseIds: readonly string[],
  movedItemIds: readonly string[],
): Promise<number> {
  const withTrash = await listDatabasesWithTrash(client, databaseIds);
  if (withTrash.length === 0) return 0;
  // Before the rows change their database, by which they are found here.
  const { rowCount } = await client.query(
    `WITH trashed AS (
       SELECT id FROM items
        WHERE tenant_id = app_tenant_default() AND database_id = ANY($1::uuid[]) AND deleted_at IS NOT NULL
     )
     DELETE FROM item_relations r USING trashed t
      WHERE r.tenant_id = app_tenant_default() AND t.id IN (r.item_a, r.item_b)
        AND (r.item_a = ANY($2::uuid[]) OR r.item_b = ANY($2::uuid[])
          OR r.relation_definition_id IN (SELECT d.id FROM relation_definitions d
               JOIN properties p ON p.tenant_id = d.tenant_id AND p.id IN (d.property_id_a, d.property_id_b)
              WHERE d.tenant_id = app_tenant_default() AND p.database_id = ANY($1::uuid[])))`,
    [withTrash, movedItemIds],
  );
  for (const original of withTrash) await keepTrashIn(client, original, randomUUID(), { hidden: false });
  return rowCount ?? 0;
}

async function listDatabasesWithTrash(client: PoolClient, databaseIds: readonly string[]): Promise<string[]> {
  const { rows } = await client.query<{ database_id: string }>(
    `SELECT DISTINCT database_id FROM items
      WHERE tenant_id = app_tenant_default() AND database_id = ANY($1::uuid[]) AND deleted_at IS NOT NULL
      ORDER BY database_id`,
    [databaseIds],
  );
  return rows.map((row) => row.database_id);
}

/**
 * A trashed row needs a database: `copy` is made with the plain columns of `original` and takes the rows in its trash, so
 * that the trash still shows them and gives them back.
 */
async function keepTrashIn(
  client: PoolClient,
  original: string,
  copy: string,
  { hidden }: { hidden: boolean },
): Promise<void> {
  const inserted = await client.query(
    `INSERT INTO databases (id, name, icon, color, overview_hidden)
     SELECT $2, name, icon, color, $3 FROM databases WHERE tenant_id = app_tenant_default() AND id = $1`,
    [original, copy, hidden],
  );
  requireRowCount(inserted, 1, "the database of trashed rows");
  await client.query(
    `INSERT INTO properties (database_id, key, name, type, config, locked, owner, owner_process, initial_position)
     SELECT $2, key, name, type, config, locked, owner, owner_process, initial_position FROM properties
      WHERE tenant_id = app_tenant_default() AND database_id = $1 AND type NOT IN ('relation', 'rollup')`,
    [original, copy],
  );
  // Only the rows in the trash, so live ones stay with `original`; the constants of this list are what is interpolated.
  for (const [table, rowId] of [
    ["item_search_index", "item_id"],
    ["idempotency_keys", "item_id"],
  ] as const) {
    await client.query(
      `UPDATE ${table} SET database_id = $2
        WHERE tenant_id = app_tenant_default() AND ${rowId} IN (SELECT id FROM items
                WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NOT NULL)`,
      [original, copy],
    );
  }
  // Last: the others find the rows by the database they are still in.
  requireAffectedRows(
    await client.query(
      `UPDATE items SET database_id = $2
        WHERE tenant_id = app_tenant_default() AND database_id = $1 AND deleted_at IS NOT NULL`,
      [original, copy],
    ),
    "the trashed rows of a database",
  );
}

/** A rollup that stays and read a moved database, or a relation that leaves, has nothing to read: it becomes empty. */
async function parkRollupsOfStayingDatabases(
  client: PoolClient,
  spaceTenantId: string,
  set: ProjectSet,
  schema: InlineSchema,
): Promise<void> {
  const where = `(x.source_database_id = ANY($1::uuid[]) OR x.relation_definition_id = ANY($2::uuid[]))
    AND NOT EXISTS (SELECT 1 FROM properties p WHERE p.tenant_id = x.tenant_id AND p.id = x.rollup_property_id
                      AND p.database_id = ANY($1::uuid[]))`;
  const params = [set.databaseIds, schema.definitionIds];
  await client.query(
    `UPDATE items SET computed = items.computed - emptied.keys
       FROM (SELECT p.database_id, array_agg(p.key) AS keys FROM rollup_dependencies x
               JOIN properties p ON p.tenant_id = x.tenant_id AND p.id = x.rollup_property_id
              WHERE x.tenant_id = app_tenant_default() AND (${where})
              GROUP BY p.database_id) emptied
      WHERE items.tenant_id = app_tenant_default() AND items.database_id = emptied.database_id
        AND items.computed ?| emptied.keys`,
    params,
  );
  await parkTakenRows(client, spaceTenantId, "rollup_dependencies", null, where, params);
}

/** A relation column that stays while the paired one leaves goes on as a column of its own, which is empty. */
async function giveOwnDefinition(client: PoolClient, propertyId: string): Promise<void> {
  const definitionId = randomUUID();
  await client.query("INSERT INTO relation_definitions (id, property_id_a) VALUES ($1, $2)", [
    definitionId,
    propertyId,
  ]);
  const updated = await client.query(
    `UPDATE properties SET config = jsonb_set(config, '{relationDefinitionId}', to_jsonb($2::text))
      WHERE tenant_id = app_tenant_default() AND id = $1`,
    [propertyId, definitionId],
  );
  requireAffectedRows(updated, "the column paired with one that moved");
}
