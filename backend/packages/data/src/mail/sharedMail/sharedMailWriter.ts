// The kept mail of a space is written by `mail/sharedMail/` alone: `asSharedMailWriter` marks its writes, and the
// write hooks refuse every other create, trash and restore of a space's Emails and Threads items, and every other
// write or removal of an edge from a thread to a project or a company.
import { AsyncLocalStorage } from "node:async_hooks";
import type { PoolClient } from "pg";
import { getTenantKind } from "../../auth/usersStore.js";
import { ForbiddenError } from "../../errors.js";
import { EMAILS_MODULE_ID, THREADS_MODULE_ID } from "../../seed/emailModuleKeys.js";
import { getDatabase } from "../../chokePoint/databasesStore.js";
import type {
  ItemCreateHook,
  ItemDeletePreLockHook,
  RelationEdgeDeleteHook,
  RelationEdgeWriteHook,
} from "../../chokePoint/hooks.js";
import type { RelationEdgeContext } from "../../chokePoint/relationEdgeContext.js";
import { COMPANIES_MODULE_ID, PROJECTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import type { DatabaseRow } from "../../types.js";

const writing = new AsyncLocalStorage<true>();

export function asSharedMailWriter<T>(fn: () => Promise<T>): Promise<T> {
  return writing.run(true, fn);
}

/** Whether the work runs inside `asSharedMailWriter`: a kept thread then has one project per source. */
export function isSharedMailWriter(): boolean {
  return writing.getStore() === true;
}

export async function assertNotKeptMail(client: PoolClient, database: DatabaseRow): Promise<void> {
  if (writing.getStore() === true || !database.system) return;
  if (database.ownerModuleId !== EMAILS_MODULE_ID && database.ownerModuleId !== THREADS_MODULE_ID) return;
  if ((await getTenantKind(client)) !== "space") return;
  throw new ForbiddenError("The mail of a shared project is read-only", undefined, "shared_mail_read_only");
}

export const keptMailItemCreateHook: ItemCreateHook = ({ client, database }) => assertNotKeptMail(client, database);

/** Refuses a trash or restore that the request names; used for both, which lock nothing before it. */
export const keptMailItemPreLockHook: ItemDeletePreLockHook = ({ client, database }) =>
  assertNotKeptMail(client, database);

/** The projects of a kept thread follow its sources. An edge that goes with its project or company is left alone. */
async function assertNotKeptEdge(client: PoolClient, edgeContext: RelationEdgeContext): Promise<void> {
  if (writing.getStore() === true) return;
  const sides = [
    await getDatabase(client, edgeContext.property.databaseId),
    await getDatabase(client, edgeContext.targetDatabaseId),
  ];
  const thread = sides.find((side) => side?.ownerModuleId === THREADS_MODULE_ID);
  const other = sides.find((side) => side !== thread);
  if (!thread || (other?.ownerModuleId !== PROJECTS_MODULE_ID && other?.ownerModuleId !== COMPANIES_MODULE_ID)) return;
  await assertNotKeptMail(client, thread);
}

export const keptMailEdgeWriteHook: RelationEdgeWriteHook = ({ client, edgeContext }) =>
  assertNotKeptEdge(client, edgeContext);

export const keptMailEdgeDeleteHook: RelationEdgeDeleteHook = ({ client, edgeContext }) =>
  assertNotKeptEdge(client, edgeContext);
