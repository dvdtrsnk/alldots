import type { Queryable } from "../db/pool.js";
import type { PropertyRow } from "../types.js";
import { INBOX_ITEM_TYPES_MODULE_ID, INBOX_TYPE_TARGET_DATABASE_KEY } from "../seed/inboxPipelineKeys.js";
import { appModuleClosedSql, lockAppModuleSwitches, type AppModuleSwitchLock } from "./closedAppModuleDatabases.js";

// A select property whose option keys are `databases.owner_module_id` values lists databases. Such an option names a
// closed database while a disabled app module owns it, and a reader the closed databases are hidden from is not told
// it, and a write that names it is refused: the Inbox item types' `targetDatabase` is the only such property.

interface OwnerModuleIdRow {
  owner_module_id: string;
}

interface IdRow {
  id: string;
}

const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * The `owner_module_id` of each database of the tenant that a disabled app module owns (`appModuleClosedSql`). With
 * `" FOR SHARE"` it first locks every switch row of the tenant (`lockAppModuleSwitches`), for a caller that decides a
 * write; the listings read without a lock.
 */
export async function listClosedAppModuleOwnerIds(
  client: Queryable,
  lock: AppModuleSwitchLock = "",
): Promise<ReadonlySet<string>> {
  if (lock === " FOR SHARE") await lockAppModuleSwitches(client);
  const { rows } = await client.query<OwnerModuleIdRow>(
    `SELECT DISTINCT d.owner_module_id FROM databases d
      WHERE d.owner_module_id IS NOT NULL AND ${appModuleClosedSql("d", lock)}`,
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
 * The option keys of `property`, whichever database it belongs to, that name a database of a disabled app module: empty
 * unless `property` is the select that lists databases in the Inbox item types database. Reads nothing unless the
 * property could name databases, and decides which database owns it before it reads the switches or, with `lock`, locks
 * them: a select keyed like it in a database of the person's own names no database and takes no switch row.
 */
export async function listClosedDatabaseOptionKeys(
  client: Queryable,
  property: Pick<PropertyRow, "databaseId" | "key" | "type">,
  lock: AppModuleSwitchLock = "",
): Promise<ReadonlySet<string>> {
  if (!namesDatabases(INBOX_ITEM_TYPES_MODULE_ID, property)) return NO_KEYS;
  const { rows } = await client.query<IdRow>("SELECT id FROM databases WHERE id = $1 AND owner_module_id = $2", [
    property.databaseId,
    INBOX_ITEM_TYPES_MODULE_ID,
  ]);
  if (rows.length === 0) return NO_KEYS;
  return listClosedAppModuleOwnerIds(client, lock);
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
 * `leaveOutClosedDatabaseOptions` once the property is known to be the one that lists the Inbox item types' targets.
 */
export async function leaveOutClosedDatabaseOptionsOfProperty<
  T extends Pick<PropertyRow, "databaseId" | "key" | "type" | "config">,
>(client: Queryable, property: T): Promise<T> {
  return leaveOutClosedDatabaseOptions(
    property,
    INBOX_ITEM_TYPES_MODULE_ID,
    await listClosedDatabaseOptionKeys(client, property),
  );
}

/** `leaveOutClosedDatabaseOptionsOfProperty` for each of `properties`. */
export async function leaveOutClosedDatabaseOptionsOfProperties<
  T extends Pick<PropertyRow, "databaseId" | "key" | "type" | "config">,
>(client: Queryable, properties: T[]): Promise<T[]> {
  const described: T[] = [];
  for (const property of properties) described.push(await leaveOutClosedDatabaseOptionsOfProperty(client, property));
  return described;
}
