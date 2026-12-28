// The property values a space tells its active owner alone (`registerSpaceOwnerOnlyProperties`), for everything that
// reads items for somebody: the read projection leaves the key out, and a filter or sort finds no value.
import type { PoolClient } from "pg";
import { getTenantKind } from "../auth/usersStore.js";
import { transactionMemberRole } from "../db/pool.js";
import type { ItemRow, PropertyRow } from "../types.js";
import { spaceOwnerOnlyProperties } from "../chokePoint/hooks.js";

/**
 * The keys withheld from the reader, by database, from the owning module of each database. Empty in a personal tenant
 * and for the member whose role the transaction read as `owner`; work without a member, an agent's included, is told
 * nothing.
 */
async function withheldKeysOf(
  client: PoolClient,
  ownerModuleIds: ReadonlyMap<string, string | null>,
): Promise<Map<string, readonly string[]>> {
  const registered = spaceOwnerOnlyProperties();
  const withheld = new Map(
    [...ownerModuleIds].flatMap(([databaseId, moduleId]) => {
      const keys = moduleId === null ? undefined : registered.get(moduleId);
      return keys === undefined ? [] : [[databaseId, keys] as const];
    }),
  );
  if (withheld.size === 0 || transactionMemberRole(client) === "owner") return new Map();
  return (await getTenantKind(client)) === "space" ? withheld : new Map();
}

/** The items without the values withheld from the reader. */
export async function withoutWithheldProperties<T extends Pick<ItemRow, "databaseId" | "properties">>(
  client: PoolClient,
  items: T[],
  ownerModuleIds: ReadonlyMap<string, string | null>,
): Promise<T[]> {
  const withheld = await withheldKeysOf(client, ownerModuleIds);
  if (withheld.size === 0) return items;
  return items.map((item) => {
    const keys = withheld.get(item.databaseId);
    if (keys === undefined) return item;
    return {
      ...item,
      properties: Object.fromEntries(Object.entries(item.properties).filter(([key]) => !keys.includes(key))),
    };
  });
}

/** The ids of the properties whose value is withheld from the reader. */
export async function withheldPropertyIds(
  client: PoolClient,
  properties: readonly PropertyRow[],
): Promise<Set<string>> {
  const registeredKeys = new Set([...spaceOwnerOnlyProperties().values()].flat());
  const candidates = properties.filter((property) => registeredKeys.has(property.key));
  if (candidates.length === 0) return new Set();
  const { rows } = await client.query<{ id: string; owner_module_id: string | null }>(
    "SELECT id, owner_module_id FROM databases WHERE id = ANY($1::uuid[])",
    [[...new Set(candidates.map((property) => property.databaseId))]],
  );
  const withheld = await withheldKeysOf(client, new Map(rows.map((row) => [row.id, row.owner_module_id])));
  return new Set(
    candidates
      .filter((property) => withheld.get(property.databaseId)?.includes(property.key))
      .map((property) => property.id),
  );
}
