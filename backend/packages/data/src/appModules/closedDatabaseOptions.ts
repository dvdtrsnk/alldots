import type { Queryable } from "../db/pool.js";
import type { PropertyRow } from "../types.js";
import { INBOX_ITEM_TYPES_MODULE_ID, INBOX_TYPE_TARGET_DATABASE_KEY } from "../seed/inboxPipelineKeys.js";
import { appModuleClosedSql } from "./closedAppModuleDatabases.js";

// A select property whose option keys are `databases.owner_module_id` values lists databases. Such an option names a
// closed database while a disabled app module owns it, and a reader the closed databases are hidden from is not told
// it: the Inbox item types' `targetDatabase` is the only such property.

interface OwnerModuleIdRow {
  owner_module_id: string;
}

interface IdRow {
  id: string;
}

/**
 * The `owner_module_id` of each database of the tenant that a disabled app module owns (`appModuleClosedSql`). Reads the
 * switches without a lock, as the listings do.
 */
export async function listClosedAppModuleOwnerIds(client: Queryable): Promise<ReadonlySet<string>> {
  const { rows } = await client.query<OwnerModuleIdRow>(
    `SELECT DISTINCT d.owner_module_id FROM databases d
      WHERE d.owner_module_id IS NOT NULL AND ${appModuleClosedSql("d", "")}`,
  );
  return new Set(rows.map((row) => row.owner_module_id));
}

function namesDatabases(databaseOwnerModuleId: string | null, property: Pick<PropertyRow, "key" | "type">): boolean {
  return (
    databaseOwnerModuleId === INBOX_ITEM_TYPES_MODULE_ID &&
    property.type === "select" &&
    property.key === INBOX_TYPE_TARGET_DATABASE_KEY
  );
}

function namesClosedOwner(option: unknown, closedOwnerIds: ReadonlySet<string>): boolean {
  return (
    typeof option === "object" &&
    option !== null &&
    "key" in option &&
    typeof option.key === "string" &&
    closedOwnerIds.has(option.key)
  );
}

/**
 * `property` of the database owned by module `databaseOwnerModuleId`, without the options that name a database in
 * `closedOwnerIds`. Any other property, and the stored one, stay as they are.
 */
export function leaveOutClosedDatabaseOptions<T extends Pick<PropertyRow, "key" | "type" | "config">>(
  property: T,
  databaseOwnerModuleId: string | null,
  closedOwnerIds: ReadonlySet<string>,
): T {
  const { options } = property.config;
  if (closedOwnerIds.size === 0 || !namesDatabases(databaseOwnerModuleId, property) || !Array.isArray(options)) {
    return property;
  }
  return {
    ...property,
    config: { ...property.config, options: options.filter((option) => !namesClosedOwner(option, closedOwnerIds)) },
  };
}

/**
 * What a reader the closed databases are hidden from may be told of `property`, whichever database it belongs to:
 * `leaveOutClosedDatabaseOptions` once the database's owner module is known. Reads nothing unless the property could
 * name databases.
 */
export async function leaveOutClosedDatabaseOptionsOfProperty<
  T extends Pick<PropertyRow, "databaseId" | "key" | "type" | "config">,
>(client: Queryable, property: T): Promise<T> {
  if (!namesDatabases(INBOX_ITEM_TYPES_MODULE_ID, property)) return property;
  const closedOwnerIds = await listClosedAppModuleOwnerIds(client);
  if (closedOwnerIds.size === 0) return property;
  const { rows } = await client.query<IdRow>("SELECT id FROM databases WHERE id = $1 AND owner_module_id = $2", [
    property.databaseId,
    INBOX_ITEM_TYPES_MODULE_ID,
  ]);
  return leaveOutClosedDatabaseOptions(property, rows.length > 0 ? INBOX_ITEM_TYPES_MODULE_ID : null, closedOwnerIds);
}

/** `leaveOutClosedDatabaseOptionsOfProperty` for each of `properties`. */
export async function leaveOutClosedDatabaseOptionsOfProperties<
  T extends Pick<PropertyRow, "databaseId" | "key" | "type" | "config">,
>(client: Queryable, properties: T[]): Promise<T[]> {
  const described: T[] = [];
  for (const property of properties) described.push(await leaveOutClosedDatabaseOptionsOfProperty(client, property));
  return described;
}
