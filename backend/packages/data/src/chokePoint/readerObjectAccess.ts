// The per-database access check of a `DatabaseReader` for an object named by its own id rather than
// its database's: a property, a view, and an item with the pages and inline databases above it. Page
// operations resolve their owner database through `resolvePageOwnerDatabase` instead. The schema writes a reader
// requested are checked here too, with the app-module refusal ahead of the reader's own access check.
import type { PoolClient } from "pg";
import {
  assertReaderDatabaseAccess,
  isPersonReader,
  type DatabaseReader,
  type RequiredAgentDatabaseAccess,
} from "../agentGrants/agentDatabaseAccess.js";
import { NotFoundError } from "../errors.js";
import { PAGES_MODULE_ID } from "../seed/pagesModuleKey.js";
import {
  assertDatabaseAppModuleOpen,
  assertPropertyAppModuleOpen,
  assertPropertyOptionAppModuleOpen,
  assertViewAppModuleOpen,
  assertViewMemberAppModuleOpen,
  isDatabaseAppModuleClosed,
} from "./databaseGuards.js";
import * as databasesStore from "./databasesStore.js";
import { getItemsByIdsIncludingDeleted } from "./itemsStore.js";
import * as relationsStore from "./relationsStore.js";

/** The longest chain of pages and inline databases `assertReaderItemPathAccess` follows; a longer one is cut there. */
const MAX_ITEM_PATH_LENGTH = 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface DatabaseIdRow {
  database_id: string | null;
}

/**
 * The access check of a schema operation: a closed app-module database is answered with `asMissing` to every reader
 * kind, as a database that does not exist, ahead of the reader's own check. Every other refusal is the reader's own, with
 * `asMissing` for the person.
 */
async function assertReaderSchemaAccess(
  client: PoolClient,
  reader: DatabaseReader,
  databaseId: string,
  access: RequiredAgentDatabaseAccess,
  asMissing: () => NotFoundError,
): Promise<void> {
  if (await isDatabaseAppModuleClosed(client, databaseId)) throw asMissing();
  await assertReaderDatabaseAccess(client, reader, databaseId, access, undefined, undefined, asMissing);
}

/**
 * For a property's database. A property the tenant does not have passes, so the operation answers its own not found.
 * A property of a closed database is refused to every reader as a property that does not exist.
 */
export async function assertReaderPropertyAccess(
  client: PoolClient,
  reader: DatabaseReader,
  propertyId: string,
  access: RequiredAgentDatabaseAccess,
): Promise<void> {
  const { rows } = await client.query<DatabaseIdRow>(`SELECT database_id FROM properties WHERE id = $1`, [propertyId]);
  const databaseId = rows[0]?.database_id;
  if (!databaseId) return;
  await assertReaderSchemaAccess(
    client,
    reader,
    databaseId,
    access,
    () => new NotFoundError(`Property ${propertyId} not found`, { resource: "property", propertyId }),
  );
}

/**
 * For a view's database. A curated view (no database; its listing is filtered per member) and an
 * unknown view both pass, the latter so the operation answers its own not found. A view of a closed database is refused
 * to every reader as a view that does not exist.
 */
export async function assertReaderViewAccess(
  client: PoolClient,
  reader: DatabaseReader,
  viewId: string,
  access: RequiredAgentDatabaseAccess,
): Promise<void> {
  const { rows } = await client.query<DatabaseIdRow>(`SELECT database_id FROM views WHERE id = $1`, [viewId]);
  const databaseId = rows[0]?.database_id;
  if (!databaseId) return;
  await assertReaderSchemaAccess(
    client,
    reader,
    databaseId,
    access,
    () => new NotFoundError(`View ${viewId} not found`, { resource: "view", viewId }),
  );
}

/**
 * A read of a database's schema: a closed app-module database answers as a database that does not exist, to every
 * reader kind. The other refusals are the reader's own.
 */
export async function assertReaderDatabaseRead(
  client: PoolClient,
  reader: DatabaseReader,
  databaseId: string,
): Promise<void> {
  await assertReaderSchemaAccess(
    client,
    reader,
    databaseId,
    "read",
    () => new NotFoundError(`Database ${databaseId} not found`, { resource: "database", databaseId }),
  );
}

/**
 * A schema write the reader requested on `databaseId`: refused with 403 `app_module_disabled` while an app module that
 * is off owns the database, otherwise it needs `write` on it. The app-module refusal comes first, so every reader kind
 * is told the same about a closed database.
 *
 * The person's reader refuses a closed database and nothing else, which the first check did, so it has no access check
 * of its own to make. The one thing that check would add is the answer for a database that does not exist, and a write
 * the person and an agent run carry the reader for never answered that before it was passed: the operation answers it
 * (a relation property whose target is missing is `validation_failed`), so it is left to the operation.
 */
export async function assertReaderDatabaseWrite(
  client: PoolClient,
  reader: DatabaseReader,
  databaseId: string,
): Promise<void> {
  await assertDatabaseAppModuleOpen(client, databaseId);
  if (isPersonReader(reader)) return;
  await assertReaderDatabaseAccess(client, reader, databaseId, "write");
}

/**
 * A write the reader requested on a property: refused as `assertPropertyAppModuleOpen` does, otherwise it needs `write`
 * on the property's database and, for a relation property, on the paired side's, which a change or delete of this side
 * also reaches.
 */
export async function assertReaderPropertyWrite(
  client: PoolClient,
  reader: DatabaseReader,
  propertyId: string,
): Promise<void> {
  await assertPropertyAppModuleOpen(client, propertyId);
  await assertReaderPropertyAccess(client, reader, propertyId, "write");
  const definition = await relationsStore.getRelationDefinitionByPropertyId(client, propertyId);
  const pairedPropertyId = definition?.propertyIdA === propertyId ? definition.propertyIdB : definition?.propertyIdA;
  if (pairedPropertyId) await assertReaderPropertyAccess(client, reader, pairedPropertyId, "write");
}

/**
 * A write the reader requested on the option `optionKey` of a property: `assertReaderPropertyWrite`, and refused as
 * `assertPropertyOptionAppModuleOpen` does when the option names a database of a disabled app module.
 */
export async function assertReaderPropertyOptionWrite(
  client: PoolClient,
  reader: DatabaseReader,
  propertyId: string,
  optionKey: string,
): Promise<void> {
  await assertReaderPropertyWrite(client, reader, propertyId);
  await assertPropertyOptionAppModuleOpen(client, propertyId, optionKey);
}

/** A write the reader requested on a view: refused as `assertViewAppModuleOpen` does, otherwise it needs `write` on the view's database. */
export async function assertReaderViewWrite(client: PoolClient, reader: DatabaseReader, viewId: string): Promise<void> {
  await assertViewAppModuleOpen(client, viewId);
  await assertReaderViewAccess(client, reader, viewId, "write");
}

/**
 * A membership write of a curated view that names `itemId` and the reader requested: refused with 403
 * `app_module_disabled` while an app module that is off hides the item (it lies in a closed database or is a satellite),
 * otherwise an external client needs `write` on the item's database and every database above it. The app-module
 * refusal comes first, so every reader kind is told the same about a hidden item; the person's reader refuses a hidden
 * item and nothing else. An id that is no item passes, so the operation answers its own not found.
 */
export async function assertReaderViewMemberWrite(
  client: PoolClient,
  reader: DatabaseReader,
  itemId: string,
): Promise<void> {
  await assertViewMemberAppModuleOpen(client, itemId);
  if (isPersonReader(reader)) return;
  await assertReaderItemPathAccess(client, reader, itemId, "write");
}

/**
 * For an item's database and every database above it, walking as `getItemPath` does: a Pages item via
 * its `parentItemId` property, any other item via its database's parent item. A trashed item is
 * followed like a live one; an unknown item or missing ancestor ends the walk, so the operation
 * answers its own not found.
 */
export async function assertReaderItemPathAccess(
  client: PoolClient,
  reader: DatabaseReader,
  itemId: string,
  access: RequiredAgentDatabaseAccess,
): Promise<void> {
  const visitedItemIds = new Set<string>();
  let currentId: string | undefined = itemId;
  while (currentId !== undefined && visitedItemIds.size < MAX_ITEM_PATH_LENGTH && !visitedItemIds.has(currentId)) {
    visitedItemIds.add(currentId);
    const [item] = await getItemsByIdsIncludingDeleted(client, [currentId]);
    if (!item) return;
    await assertReaderDatabaseAccess(client, reader, item.databaseId, access);
    const database = await databasesStore.getDatabase(client, item.databaseId);
    if (database?.system && database.ownerModuleId === PAGES_MODULE_ID) {
      const parent: unknown = item.properties.parentItemId;
      currentId = typeof parent === "string" && UUID_RE.test(parent) ? parent : undefined;
    } else {
      currentId = database?.parentItemId ?? undefined;
    }
  }
}
