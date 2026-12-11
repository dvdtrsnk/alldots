import type { PoolClient } from "pg";
import {
  assertReaderDatabaseAccess,
  isPersonReader,
  PERSON_READER,
  type DatabaseReader,
  type RequiredAgentDatabaseAccess,
} from "../agentGrants/agentDatabaseAccess.js";
import { isAppModuleSatellite } from "../appModules/closedAppModuleDatabases.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import { getItemsByIdsIncludingDeleted } from "../chokePoint/itemsStore.js";
import { NotFoundError, ValidationError } from "../errors.js";
import type { ItemRow } from "../types.js";
import { PAGES_MODULE_ID } from "./pagesDatabase.js";

// Which database a page belongs to, for per-database reader grants.

/** Bounds every walk of a subpage parent chain. */
export const MAX_SUBPAGE_CHAIN = 1000;

/** Validates the free-text `parentItemId` property of a Pages item. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PageOwner {
  databaseId: string;
  /** `itemId` itself, or for a subpage the first ancestor that is not a Pages item. */
  hostItemId: string;
}

/** The root host of a page, or the error that says it has none. */
type PageOwnerWalk = { owner: PageOwner } | { unreachable: NotFoundError | ValidationError };

async function walkPageOwner(client: PoolClient, itemId: string): Promise<PageOwnerWalk> {
  const missing = (resourceItemId: string): PageOwnerWalk => ({ unreachable: pageItemNotFound(resourceItemId) });
  const visited = new Set<string>();
  let current: ItemRow | undefined = (await getItemsByIdsIncludingDeleted(client, [itemId]))[0];
  for (;;) {
    if (!current) return missing(itemId);
    const database = await databasesStore.getDatabase(client, current.databaseId);
    if (!database) return missing(itemId);
    if (!database.system || database.ownerModuleId !== PAGES_MODULE_ID) {
      return { owner: { databaseId: database.id, hostItemId: current.id } };
    }
    if (visited.has(current.id)) {
      return { unreachable: new ValidationError("The parent chain of this page forms a cycle", { field: "itemId" }) };
    }
    visited.add(current.id);
    if (visited.size > MAX_SUBPAGE_CHAIN) {
      return {
        unreachable: new ValidationError(`The parent chain of this page is longer than ${MAX_SUBPAGE_CHAIN}`, {
          field: "itemId",
        }),
      };
    }
    const parent: unknown = current.properties.parentItemId;
    if (typeof parent !== "string" || !UUID_RE.test(parent)) return missing(itemId);
    const parentItem = (await getItemsByIdsIncludingDeleted(client, [parent]))[0];
    if (!parentItem) return missing(parent);
    current = parentItem;
  }
}

/**
 * A subpage belongs to its root host, found through trashed ancestors too; the host item is what sensitivity checks
 * name, so subpages of a sensitive-linked file stay closed. A missing ancestor (purged host) is `NotFoundError`, so a
 * page without a reachable host is closed to an agent.
 */
export async function resolvePageOwner(client: PoolClient, itemId: string): Promise<PageOwner> {
  const walked = await walkPageOwner(client, itemId);
  if ("unreachable" in walked) throw walked.unreachable;
  return walked.owner;
}

export async function resolvePageOwnerDatabase(client: PoolClient, itemId: string): Promise<string> {
  return (await resolvePageOwner(client, itemId)).databaseId;
}

/** What a page operation answers for an item it cannot find, and what the person is told for a closed one. */
export function pageItemNotFound(itemId: string): NotFoundError {
  return new NotFoundError("Item not found", { resource: "item", itemId });
}

/**
 * The single page access check for agents' projects, external `/mcp` clients and the signed-in person; must run in the
 * transaction of the guarded read or write. An agent also needs access to sensitive databases its host item is linked
 * to. No reader (the system) means no check. The person is refused a page of a closed app-module database as a missing
 * item, naming the item it asked for, not its host, and is not refused a page whose host cannot be reached. Every
 * reader is refused the page of a satellite of a disabled app module, or of a subpage under one, in the same way. The
 * refusal is the one `asMissing` builds, the answer of the operation for an item it cannot find, or else `Item <id> not
 * found`, which is the answer of the service for one.
 */
export async function assertAgentPageAccess(
  client: PoolClient,
  reader: DatabaseReader | undefined,
  itemId: string,
  access: RequiredAgentDatabaseAccess,
  asMissing?: () => NotFoundError,
): Promise<void> {
  if (reader === undefined) return;
  const walked = await walkPageOwner(client, itemId);
  if ("unreachable" in walked) {
    // A page whose host cannot be reached (cycle, chain over the limit, purged or invalid parent) belongs to no closed
    // database, so the person is not refused it; an agent and an external client keep the error `resolvePageOwner`
    // throws.
    if (isPersonReader(reader)) return;
    throw walked.unreachable;
  }
  const { databaseId, hostItemId } = walked.owner;
  await assertReaderDatabaseAccess(
    client,
    reader,
    databaseId,
    access,
    undefined,
    isPersonReader(reader) ? itemId : hostItemId,
    asMissing,
  );
  // A satellite of a disabled app module has no page for any reader, nor has a subpage under one.
  if (await isAppModuleSatellite(client, hostItemId)) throw asMissing?.() ?? pageItemNotFound(itemId);
}

/**
 * Whether the signed-in person may use the page of `itemId`: `assertAgentPageAccess` for the person, answered as a
 * boolean. A page that a disabled app module closes to the person is not open to it: the page of an item of a closed
 * database, of a satellite, and of a subpage whose root host is one of them. Like every use of that check it holds the
 * switch rows `FOR SHARE` until the transaction ends, where a host database or a Projects, Files or Inbox host can be
 * closed by one. For the surfaces that are not page operations, such as the document channel of the realtime server,
 * so they close exactly the pages the page operations close.
 */
export async function isPageOpenToPerson(client: PoolClient, itemId: string): Promise<boolean> {
  try {
    await assertAgentPageAccess(client, PERSON_READER, itemId, "read");
    return true;
  } catch (error) {
    if (error instanceof NotFoundError) return false;
    throw error;
  }
}
