// `mail_thread_space_links`: the project of a space a mail thread belongs to, at most one per thread, stored in the
// personal tenant of the user who linked it. This module is the table's only writer; the row also goes with its
// `mail_threads` row by foreign key. The space and the project are ids of another tenant, so a stored link says nothing
// about them: a reader is told a link only while its user actively owns the space, and nothing here reads the space. An
// operation that enters the space reads the stored link and leaves the ownership to that entry.
import type { PoolClient } from "pg";
import { z } from "zod";
import { getTenantUserId } from "../auth/usersStore.js";
import { getActiveSpaceMembership, listActiveSpaceMemberships } from "../tenancy/membershipsStore.js";

export interface MailThreadSpaceProject {
  spaceId: string;
  projectId: string;
}

const linkRow = z.object({ thread_id: z.uuid(), space_tenant_id: z.uuid(), project_item_id: z.uuid() });

/**
 * Sets the thread's one link, replacing another; `false` when it already is this one. The caller holds the mail-thread
 * guard, the user's `owner` membership of the space, and has found the project live there.
 */
export async function setMailThreadSpaceLink(
  client: PoolClient,
  threadId: string,
  target: MailThreadSpaceProject,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `INSERT INTO mail_thread_space_links (thread_id, space_tenant_id, project_item_id) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, thread_id) DO UPDATE
        SET space_tenant_id = EXCLUDED.space_tenant_id, project_item_id = EXCLUDED.project_item_id, created_at = now()
      WHERE (mail_thread_space_links.space_tenant_id, mail_thread_space_links.project_item_id)
            IS DISTINCT FROM (EXCLUDED.space_tenant_id, EXCLUDED.project_item_id)`,
    [threadId, target.spaceId, target.projectId],
  );
  return rowCount === 1;
}

/** `false` when the thread has no link. */
export async function deleteMailThreadSpaceLink(client: PoolClient, threadId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    "DELETE FROM mail_thread_space_links WHERE tenant_id = app_tenant_default() AND thread_id = $1",
    [threadId],
  );
  return rowCount === 1;
}

/**
 * Leaves the thread that survives a merge with one link: the only one of the two, or the older thread's. Whether the
 * user still owns the space does not matter. The merge deletes the `mail_threads` row of `fromThreadId`, and its link
 * with it.
 */
export async function mergeMailThreadSpaceLinks(
  client: PoolClient,
  fromThreadId: string,
  toThreadId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO mail_thread_space_links (thread_id, space_tenant_id, project_item_id, created_at)
     SELECT $2, l.space_tenant_id, l.project_item_id, l.created_at
       FROM mail_thread_space_links l
      WHERE l.tenant_id = app_tenant_default() AND l.thread_id = $1
     ON CONFLICT (tenant_id, thread_id) DO UPDATE
        SET space_tenant_id = EXCLUDED.space_tenant_id, project_item_id = EXCLUDED.project_item_id,
            created_at = EXCLUDED.created_at
      WHERE (SELECT t.created_at FROM mail_threads t WHERE t.tenant_id = app_tenant_default() AND t.id = $1)
          < (SELECT t.created_at FROM mail_threads t WHERE t.tenant_id = app_tenant_default() AND t.id = $2)`,
    [fromThreadId, toThreadId],
  );
}

/**
 * The links of the threads whose space the tenant's user actively owns; a thread without one is absent. Reads the
 * global memberships by that user only.
 */
export async function readMailThreadSpaceProjects(
  client: PoolClient,
  threadIds: readonly string[],
): Promise<Map<string, MailThreadSpaceProject>> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT thread_id, space_tenant_id, project_item_id FROM mail_thread_space_links
      WHERE tenant_id = app_tenant_default() AND thread_id = ANY($1::uuid[])`,
    [threadIds],
  );
  if (rows.length === 0) return new Map();
  const userId = await getTenantUserId(client);
  const memberships = userId === null ? [] : await listActiveSpaceMemberships(client, userId);
  const owned = new Set(memberships.flatMap(({ tenantId, role }) => (role === "owner" ? [tenantId] : [])));
  return new Map(
    rows.flatMap((raw) => {
      const row = linkRow.parse(raw);
      if (!owned.has(row.space_tenant_id)) return [];
      return [[row.thread_id, { spaceId: row.space_tenant_id, projectId: row.project_item_id }] as const];
    }),
  );
}

/**
 * The stored link, whoever owns the space by now. Only for an operation that enters the space as its active owner,
 * where a membership that ended or changed is refused; a reader is answered from `readMailThreadSpaceProjects`.
 */
export async function readStoredMailThreadSpaceLink(
  client: PoolClient,
  threadId: string,
): Promise<MailThreadSpaceProject | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT thread_id, space_tenant_id, project_item_id FROM mail_thread_space_links
      WHERE tenant_id = app_tenant_default() AND thread_id = $1`,
    [threadId],
  );
  if (rows[0] === undefined) return null;
  const row = linkRow.parse(rows[0]);
  return { spaceId: row.space_tenant_id, projectId: row.project_item_id };
}

/** The threads linked to exactly this project; none when the tenant's user does not actively own the space. */
export async function listMailThreadIdsOfSpaceProject(
  client: PoolClient,
  { spaceId, projectId }: MailThreadSpaceProject,
): Promise<string[]> {
  const userId = await getTenantUserId(client);
  const membership = userId === null ? null : await getActiveSpaceMembership(client, spaceId, userId);
  if (membership?.role !== "owner") return [];
  const { rows } = await client.query<{ thread_id: string }>(
    `SELECT thread_id FROM mail_thread_space_links
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND project_item_id = $2`,
    [spaceId, projectId],
  );
  return rows.map((row) => row.thread_id);
}

/** Every link of the scoped user to a space that ends; returns how many there were. */
export async function deleteMailThreadSpaceLinksOfSpace(client: PoolClient, spaceId: string): Promise<number> {
  const result = await client.query(
    "DELETE FROM mail_thread_space_links WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1",
    [spaceId],
  );
  return result.rowCount ?? 0;
}
