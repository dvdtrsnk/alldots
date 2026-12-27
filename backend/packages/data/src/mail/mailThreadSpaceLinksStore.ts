// The projects of spaces a mail thread belongs to, as its user sees them: the thread's links in `personal_space_links`
// (`projectTransfer/personalSpaceLinksStore.ts`), one per project. The space and the project are ids of another tenant,
// so a stored link says nothing about them: a reader is told a link only while its user is an active member of the
// space, and nothing here reads the space.
import type { PoolClient } from "pg";
import { getTenantUserId } from "../auth/usersStore.js";
import {
  deleteMailThreadLinks,
  listMailThreadLinks,
  moveMailThreadLinks,
} from "../projectTransfer/personalSpaceLinksStore.js";
import { listActiveSpaceMemberships } from "../tenancy/membershipsStore.js";

export interface MailThreadSpaceProject {
  spaceId: string;
  projectId: string;
}

async function itemIdsByThread(client: PoolClient, threadIds: readonly string[]): Promise<Map<string, string>> {
  const { rows } = await client.query<{ id: string; item_id: string }>(
    `SELECT id, item_id FROM mail_threads
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND item_id IS NOT NULL`,
    [threadIds],
  );
  return new Map(rows.map((row) => [row.item_id, row.id]));
}

/** The spaces the tenant's user is an active member of; empty in a tenant without a user. */
export async function memberSpaceIds(client: PoolClient): Promise<Set<string>> {
  const userId = await getTenantUserId(client);
  const memberships = userId === null ? [] : await listActiveSpaceMemberships(client, userId);
  return new Set(memberships.map((membership) => membership.tenantId));
}

/**
 * The links of the threads to spaces the tenant's user is an active member of, oldest first; a thread without one is
 * absent. Reads the global memberships by that user only.
 */
export async function readMailThreadSpaceProjects(
  client: PoolClient,
  threadIds: readonly string[],
): Promise<Map<string, MailThreadSpaceProject[]>> {
  const threads = await itemIdsByThread(client, threadIds);
  const found = new Map<string, MailThreadSpaceProject[]>();
  if (threads.size === 0) return found;
  const links = await listMailThreadLinks(client, { threadItemIds: [...threads.keys()] });
  if (links.length === 0) return found;
  const spaces = await memberSpaceIds(client);
  for (const link of links) {
    const threadId = threads.get(link.threadItemId);
    if (threadId === undefined || !spaces.has(link.spaceId)) continue;
    found.set(threadId, [...(found.get(threadId) ?? []), { spaceId: link.spaceId, projectId: link.projectId }]);
  }
  return found;
}

/** Whether the thread's stored links name this project, whoever is a member of the space by now. */
export async function hasStoredMailThreadSpaceLink(
  client: PoolClient,
  threadId: string,
  target: MailThreadSpaceProject,
): Promise<boolean> {
  const [itemId] = (await itemIdsByThread(client, [threadId])).keys();
  if (itemId === undefined) return false;
  return (await listMailThreadLinks(client, { threadItemIds: [itemId], ...target })).length > 0;
}

export async function hasAnyStoredMailThreadSpaceLink(client: PoolClient, threadId: string): Promise<boolean> {
  const [itemId] = (await itemIdsByThread(client, [threadId])).keys();
  if (itemId === undefined) return false;
  return (await listMailThreadLinks(client, { threadItemIds: [itemId] })).length > 0;
}

/** The threads linked to exactly this project; none when the tenant's user is no active member of the space. */
export async function listMailThreadIdsOfSpaceProject(
  client: PoolClient,
  { spaceId, projectId }: MailThreadSpaceProject,
): Promise<string[]> {
  if (!(await memberSpaceIds(client)).has(spaceId)) return [];
  const links = await listMailThreadLinks(client, { spaceId, projectId });
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM mail_threads WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])",
    [links.map((link) => link.threadItemId)],
  );
  return rows.map((row) => row.id);
}

/** A merge moves the loser's links to the winner; runs while both `mail_threads` rows are there. */
export async function mergeMailThreadSpaceLinks(
  client: PoolClient,
  fromThreadItemId: string,
  toThreadItemId: string,
): Promise<void> {
  await moveMailThreadLinks(client, fromThreadItemId, toThreadItemId);
}

/** The links of a thread that is deleted. */
export async function deleteMailThreadSpaceLinks(client: PoolClient, threadItemId: string): Promise<void> {
  await deleteMailThreadLinks(client, { threadItemId });
}
