// The keys a returned project may not keep: a database or a column whose key the owner already uses, and an option made
// in the space that means something else than the owner's option of its key.
import type { PoolClient } from "pg";
import { z } from "zod";
import { deleteDatabaseWithItems } from "../chokePoint/databasesStore.js";
import type { SpaceContent } from "./returnTake.js";
import { insertRows } from "./movedRows.js";
import type { MovedId } from "./movedIdsStore.js";
import type { SystemSchema } from "./systemSchema.js";

const databaseRowSchema = z.object({ id: z.uuid(), key: z.string().nullable() });
const propertyRowSchema = z.object({ id: z.uuid(), database_id: z.uuid(), key: z.string() });

/** `key`, or the first of `key2`, `key3`, … that `taken` does not hold. */
function freeKey(key: string, taken: ReadonlySet<string>): string {
  let candidate = key;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${key}${n}`;
  return candidate;
}

/** The new keys of options by `<database key>.<property key>` and the key in the space. */
export type OptionKeys = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** Adds the options made in the space to the owner's properties. */
export async function addReturnedOptions(
  client: PoolClient,
  content: Pick<SpaceContent, "options">,
  target: SystemSchema,
): Promise<OptionKeys> {
  const renamed = new Map<string, Map<string, string>>();
  for (const { name, key, label, option } of content.options) {
    const property = target.properties.get(name);
    // An option without a label comes from the seed, which the owner's tenant had too.
    if (!property || label === null) continue;
    const { rows } = await client.query<{ key: string; label: string | null }>(
      `SELECT option.value ->> 'key' AS key, option.value ->> 'label' AS label
         FROM properties p CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.config -> 'options', '[]')) option
        WHERE p.tenant_id = app_tenant_default() AND p.id = $1`,
      [property.id],
    );
    const own = rows.find((row) => row.key === key);
    if (own && (own.label === label || own.label === null)) continue;
    const same = rows.find((row) => row.label === label);
    const newKey = own ? (same?.key ?? freeKey(key, new Set(rows.map((row) => row.key)))) : key;
    if (newKey !== key) renamed.set(name, (renamed.get(name) ?? new Map<string, string>()).set(key, newKey));
    if (own && same) continue;
    await client.query(
      `UPDATE properties SET config = jsonb_set(config, '{options}', coalesce(config -> 'options', '[]')
              || jsonb_build_array(jsonb_set($2::jsonb, '{key}', to_jsonb($3::text))))
        WHERE tenant_id = app_tenant_default() AND id = $1`,
      [property.id, option, newKey],
    );
  }
  return renamed;
}

/** Inserts the databases, columns, relations and rollups that members made, under free keys. */
export async function insertReturnedSchema(
  client: PoolClient,
  content: SpaceContent,
  ids: ReadonlyMap<string, string>,
): Promise<MovedId[]> {
  const { rows: databaseKeys } = await client.query<{ key: string }>(
    "SELECT key FROM databases WHERE tenant_id = app_tenant_default() AND key IS NOT NULL",
  );
  const takenKeys = new Set(databaseKeys.map((row) => row.key));
  const newDatabaseKeys: Record<string, string> = {};
  for (const text of content.databases) {
    const { id, key } = databaseRowSchema.parse(JSON.parse(text));
    if (key !== null && takenKeys.has(key)) newDatabaseKeys[id] = freeKey(key, takenKeys);
  }
  await insertRows(client, "databases", content.databases, { key: "coalesce($2::jsonb ->> x.id::text, x.key)" }, [
    JSON.stringify(newDatabaseKeys),
  ]);

  const newPropertyKeys: Record<string, string> = {};
  const renamedColumns: MovedId[] = [];
  const columns = new Map<string, Set<string>>();
  for (const text of content.properties) {
    const property = propertyRowSchema.parse(JSON.parse(text));
    const databaseId = ids.get(property.database_id) ?? property.database_id;
    let taken = columns.get(databaseId);
    if (!taken) {
      const { rows } = await client.query<{ key: string }>(
        "SELECT key FROM properties WHERE tenant_id = app_tenant_default() AND database_id = $1",
        [databaseId],
      );
      taken = new Set(rows.map((row) => row.key));
      columns.set(databaseId, taken);
    }
    const key = freeKey(property.key, taken);
    taken.add(key);
    if (key !== property.key) {
      newPropertyKeys[property.id] = key;
      renamedColumns.push({ kind: "propertyKey", scope: property.database_id, oldId: property.key, newId: key });
    }
  }
  const map = JSON.stringify(Object.fromEntries(ids));
  await insertRows(
    client,
    "properties",
    content.properties,
    {
      database_id: "coalesce(($2::jsonb ->> x.database_id::text)::uuid, x.database_id)",
      key: "coalesce($3::jsonb ->> x.id::text, x.key)",
      config: `CASE WHEN $2::jsonb ? (x.config ->> 'targetDatabaseId')
        THEN jsonb_set(x.config, '{targetDatabaseId}', $2::jsonb -> (x.config ->> 'targetDatabaseId')) ELSE x.config END`,
    },
    [map, JSON.stringify(newPropertyKeys)],
  );
  await insertRows(client, "relation_definitions", content.definitions);
  await insertRows(
    client,
    "rollup_dependencies",
    content.dependencies,
    { source_database_id: "coalesce(($2::jsonb ->> x.source_database_id::text)::uuid, x.source_database_id)" },
    [map],
  );
  return renamedColumns;
}

/**
 * The hidden databases that kept the trashed rows of the owner's inline databases give every row, also one restored
 * since, back to the database that came home, and go. One whose database was deleted in the space stays as a database
 * of its own, which the overview of databases lists.
 */
export async function takeBackTrashedRows(client: PoolClient, kept: ReadonlyMap<string, string>): Promise<void> {
  for (const [original, hidden] of kept) {
    const { rows } = await client.query("SELECT 1 FROM databases WHERE tenant_id = app_tenant_default() AND id = $1", [
      original,
    ]);
    if (rows.length === 0) {
      await client.query(
        "UPDATE databases SET overview_hidden = false WHERE tenant_id = app_tenant_default() AND id = $1",
        [hidden],
      );
      continue;
    }
    // The constants of this list are what is interpolated.
    for (const table of ["items", "item_search_index", "idempotency_keys"]) {
      await client.query(
        `UPDATE ${table} SET database_id = $1 WHERE tenant_id = app_tenant_default() AND database_id = $2`,
        [original, hidden],
      );
    }
    await deleteDatabaseWithItems(client, hidden);
  }
}
