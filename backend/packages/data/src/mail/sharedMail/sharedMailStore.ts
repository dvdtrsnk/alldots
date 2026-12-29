// `shared_mail_sources` and `shared_mail_messages` of a space: which member added which conversation to which project,
// and whose conversations each kept message came from. A source whose `source_thread_id` is its `thread_id`, and a
// message row whose `source_email_id` is its `email_id`, were made by a move between two spaces or by a sent answer:
// they stand for nothing in the member's own tenant.
import type { PoolClient } from "pg";
import { z } from "zod";
import { MAIL_CONTENT_UNAVAILABLE_REASONS, type MailContentUnavailableReason } from "../mailMessageContent.js";
import { requireAffectedRows } from "../../db/pool.js";

export interface SharedMailSource {
  threadId: string;
  userId: string;
  sourceThreadId: string;
  projectId: string;
  removedAt: string | null;
}

const sourceRow = z.object({
  thread_id: z.uuid(),
  user_id: z.uuid(),
  source_thread_id: z.uuid(),
  project_item_id: z.uuid(),
  removed_at: z.string().nullable(),
});

/** As text, so an equality against a stored instant keeps its microseconds. */
const SOURCE_COLUMNS = "thread_id, user_id, source_thread_id, project_item_id, removed_at::text AS removed_at";

function toSource(raw: unknown): SharedMailSource {
  const row = sourceRow.parse(raw);
  return {
    threadId: row.thread_id,
    userId: row.user_id,
    sourceThreadId: row.source_thread_id,
    projectId: row.project_item_id,
    removedAt: row.removed_at,
  };
}

export interface SharedMailSourceFilter {
  threadId?: string;
  userId?: string;
  sourceThreadIds?: readonly string[];
  /** Only the sources of the kept threads among these items. */
  threadItemIds?: readonly string[];
  projectId?: string;
  /** Removed sources are left out without it. */
  includeRemoved?: boolean;
  /** Only the sources removed at this instant or later; goes with `includeRemoved`. */
  removedSince?: string;
  /** Holds the rows to the end of the transaction. */
  lock?: boolean;
}

export async function listSharedMailSources(
  client: PoolClient,
  filter: SharedMailSourceFilter,
): Promise<SharedMailSource[]> {
  const { rows } = await client.query(
    `SELECT ${SOURCE_COLUMNS} FROM shared_mail_sources
      WHERE tenant_id = app_tenant_default()
        AND ($1::uuid IS NULL OR thread_id = $1) AND ($2::uuid IS NULL OR user_id = $2)
        AND ($3::uuid[] IS NULL OR source_thread_id = ANY($3)) AND ($4::uuid IS NULL OR project_item_id = $4)
        AND ($5 OR removed_at IS NULL) AND ($6::timestamptz IS NULL OR removed_at >= $6)
        AND ($7::uuid[] IS NULL OR thread_id IN (
              SELECT id FROM mail_threads WHERE tenant_id = app_tenant_default() AND item_id = ANY($7)))
      ORDER BY thread_id, user_id, source_thread_id, project_item_id
      ${filter.lock === true ? "FOR UPDATE" : ""}`,
    [
      filter.threadId ?? null,
      filter.userId ?? null,
      filter.sourceThreadIds === undefined ? null : [...filter.sourceThreadIds],
      filter.projectId ?? null,
      filter.includeRemoved === true,
      filter.removedSince ?? null,
      filter.threadItemIds === undefined ? null : [...filter.threadItemIds],
    ],
  );
  return rows.map(toSource);
}

/**
 * Inserts the source, or opens one removed before `askedAt` again, and answers whether it did; any other stays as it
 * is.
 */
export async function openSharedMailSource(
  client: PoolClient,
  source: Omit<SharedMailSource, "removedAt">,
  askedAt: string,
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO shared_mail_sources (thread_id, user_id, source_thread_id, project_item_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, thread_id, user_id, source_thread_id, project_item_id)
       DO UPDATE SET removed_at = NULL, added_at = now() WHERE shared_mail_sources.removed_at < $5::timestamptz`,
    [source.threadId, source.userId, source.sourceThreadId, source.projectId, askedAt],
  );
  return result.rowCount === 1;
}

export async function markSharedMailSourceRemoved(client: PoolClient, source: SharedMailSource): Promise<void> {
  const result = await client.query(
    `UPDATE shared_mail_sources SET removed_at = now()
      WHERE tenant_id = app_tenant_default() AND thread_id = $1 AND user_id = $2 AND source_thread_id = $3
        AND project_item_id = $4 AND removed_at IS NULL`,
    [source.threadId, source.userId, source.sourceThreadId, source.projectId],
  );
  requireAffectedRows(result, "shared mail source removal");
}

/** A source made by a move; one that is there already stays. */
export async function addMovedSharedMailSource(
  client: PoolClient,
  source: { threadId: string; userId: string; projectId: string },
): Promise<void> {
  await client.query(
    `INSERT INTO shared_mail_sources (thread_id, user_id, source_thread_id, project_item_id) VALUES ($1, $2, $1, $3)
     ON CONFLICT (tenant_id, thread_id, user_id, source_thread_id, project_item_id) DO NOTHING`,
    [source.threadId, source.userId, source.projectId],
  );
}

/** A message row that names the kept message itself; one that is there already stays. */
export async function addMovedSharedMailContribution(
  client: PoolClient,
  contribution: { emailId: string; userId: string; contentError: MailContentUnavailableReason | null },
): Promise<void> {
  await client.query(
    `INSERT INTO shared_mail_messages (email_id, user_id, source_email_id, content_error) VALUES ($1, $2, $1, $3)
     ON CONFLICT (tenant_id, email_id, user_id, source_email_id) DO NOTHING`,
    [contribution.emailId, contribution.userId, contribution.contentError],
  );
}

/** Deletes the source only while it is still the removal `source.removedAt` names. */
export async function deleteRemovedSharedMailSource(client: PoolClient, source: SharedMailSource): Promise<boolean> {
  const result = await client.query(
    `DELETE FROM shared_mail_sources
      WHERE tenant_id = app_tenant_default() AND thread_id = $1 AND user_id = $2 AND source_thread_id = $3
        AND project_item_id = $4 AND removed_at = $5::timestamptz`,
    [source.threadId, source.userId, source.sourceThreadId, source.projectId, source.removedAt],
  );
  return result.rowCount !== 0;
}

/**
 * Moves the source to another space thread or source thread. Where the target exists already the two fold into one,
 * which is live when either is.
 */
export async function moveSharedMailSource(
  client: PoolClient,
  source: SharedMailSource,
  to: { threadId: string; sourceThreadId: string },
): Promise<void> {
  if (source.threadId === to.threadId && source.sourceThreadId === to.sourceThreadId) return;
  await client.query(
    `INSERT INTO shared_mail_sources (thread_id, user_id, source_thread_id, project_item_id, removed_at)
     SELECT $5, user_id, $6, project_item_id, removed_at FROM shared_mail_sources
      WHERE tenant_id = app_tenant_default() AND thread_id = $1 AND user_id = $2 AND source_thread_id = $3
        AND project_item_id = $4
     ON CONFLICT (tenant_id, thread_id, user_id, source_thread_id, project_item_id)
       DO UPDATE SET removed_at = NULL
       WHERE shared_mail_sources.removed_at IS NOT NULL AND EXCLUDED.removed_at IS NULL`,
    [source.threadId, source.userId, source.sourceThreadId, source.projectId, to.threadId, to.sourceThreadId],
  );
  const moved = await client.query(
    `DELETE FROM shared_mail_sources
      WHERE tenant_id = app_tenant_default() AND thread_id = $1 AND user_id = $2 AND source_thread_id = $3
        AND project_item_id = $4`,
    [source.threadId, source.userId, source.sourceThreadId, source.projectId],
  );
  requireAffectedRows(moved, "shared mail source move");
}

export interface SharedMailMessageContribution {
  emailId: string;
  userId: string;
  sourceEmailId: string;
  contentError: MailContentUnavailableReason | null;
}

const contributionRow = z.object({
  email_id: z.uuid(),
  user_id: z.uuid(),
  source_email_id: z.uuid(),
  content_error: z.enum(MAIL_CONTENT_UNAVAILABLE_REASONS).nullable(),
});

export async function listSharedMailContributions(
  client: PoolClient,
  emailIds: readonly string[],
): Promise<SharedMailMessageContribution[]> {
  const { rows } = await client.query(
    `SELECT email_id, user_id, source_email_id, content_error FROM shared_mail_messages
      WHERE tenant_id = app_tenant_default() AND email_id = ANY($1::uuid[])
      ORDER BY email_id, user_id, source_email_id`,
    [[...emailIds]],
  );
  return rows.map((raw) => {
    const row = contributionRow.parse(raw);
    return {
      emailId: row.email_id,
      userId: row.user_id,
      sourceEmailId: row.source_email_id,
      contentError: row.content_error,
    };
  });
}

export async function addSharedMailContribution(
  client: PoolClient,
  contribution: { emailId: string; userId: string; sourceEmailId: string },
): Promise<void> {
  await client.query(
    `INSERT INTO shared_mail_messages (email_id, user_id, source_email_id) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, email_id, user_id, source_email_id) DO NOTHING`,
    [contribution.emailId, contribution.userId, contribution.sourceEmailId],
  );
}

/** Without `userId`, on every member's row of the message. */
export async function setSharedMailContentError(
  client: PoolClient,
  target: { emailId: string; userId?: string },
  contentError: MailContentUnavailableReason | null,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE shared_mail_messages SET content_error = $3
      WHERE tenant_id = app_tenant_default() AND email_id = $1 AND ($2::uuid IS NULL OR user_id = $2)`,
    [target.emailId, target.userId ?? null, contentError],
  );
  return result.rowCount !== 0;
}

/** The kept messages of the member's source messages that have their snippet only. */
export async function listUnfilledContributions(
  client: PoolClient,
  userId: string,
  sourceEmailIds: readonly string[],
): Promise<{ emailId: string; sourceEmailId: string }[]> {
  const { rows } = await client.query(
    `SELECT DISTINCT ON (s.email_id) s.email_id, s.source_email_id FROM shared_mail_messages s
       JOIN mail_message_meta m ON m.tenant_id = s.tenant_id AND m.item_id = s.email_id
      WHERE s.tenant_id = app_tenant_default() AND s.user_id = $1 AND s.source_email_id = ANY($2::uuid[])
        AND m.content_state = 'index'
      ORDER BY s.email_id, s.source_email_id`,
    [userId, [...sourceEmailIds]],
  );
  return rows.map((raw) => {
    const row = z.object({ email_id: z.uuid(), source_email_id: z.uuid() }).parse(raw);
    return { emailId: row.email_id, sourceEmailId: row.source_email_id };
  });
}

export async function deleteSharedMailContributions(
  client: PoolClient,
  userId: string,
  emailIds: readonly string[],
): Promise<boolean> {
  const result = await client.query(
    `DELETE FROM shared_mail_messages
      WHERE tenant_id = app_tenant_default() AND user_id = $1 AND email_id = ANY($2::uuid[])`,
    [userId, [...emailIds]],
  );
  return result.rowCount !== 0;
}

/** Deletes the member's rows that stand for one of `sourceEmailIds`, and answers the kept messages that had one. */
export async function deleteSharedMailContributionsOfSources(
  client: PoolClient,
  userId: string,
  emailIds: readonly string[],
  sourceEmailIds: readonly string[],
): Promise<string[]> {
  const result = await client.query<{ email_id: string }>(
    `DELETE FROM shared_mail_messages
      WHERE tenant_id = app_tenant_default() AND user_id = $1 AND email_id = ANY($2::uuid[])
        AND source_email_id = ANY($3::uuid[])
      RETURNING email_id`,
    [userId, [...emailIds], [...sourceEmailIds]],
  );
  return result.rowCount === 0 ? [] : [...new Set(result.rows.map((row) => row.email_id))];
}

/** What the kept mail of a space was added from, as taken out of it; the rows are JSON text. */
export interface TakenSharedMail {
  sources: SharedMailSource[];
  sourceRows: string[];
  contributionRows: string[];
}

/**
 * Deletes every record of the space in scope about who added what, and returns the sources with how many kept messages
 * stood for one of a member. With `itemIds` only those of the threads and messages among them.
 */
export async function takeSharedMailRecords(
  client: PoolClient,
  itemIds: readonly string[] | null,
): Promise<TakenSharedMail> {
  const contributions = await client.query<{ row: string }>(
    `DELETE FROM shared_mail_messages x WHERE x.tenant_id = app_tenant_default()
        AND ($1::uuid[] IS NULL OR x.email_id = ANY($1))
     RETURNING to_jsonb(x)::text AS row`,
    [itemIds],
  );
  const sources = await client.query<{ row: string }>(
    `DELETE FROM shared_mail_sources x WHERE x.tenant_id = app_tenant_default() AND ($1::uuid[] IS NULL OR x.thread_id IN
       (SELECT t.id FROM mail_threads t WHERE t.tenant_id = app_tenant_default() AND t.item_id = ANY($1)))
     RETURNING ${SOURCE_COLUMNS}, to_jsonb(x)::text AS row`,
    [itemIds],
  );
  return {
    sources: sources.rowCount === 0 ? [] : sources.rows.map(toSource),
    sourceRows: sources.rows.map((row) => row.row),
    contributionRows: contributions.rowCount === 0 ? [] : contributions.rows.map((row) => row.row),
  };
}

/**
 * Takes the sources that name one of `leftProjectIds` off those threads, which stay in the space in scope, and answers
 * them. A member left with no source of a thread keeps one, at a project that still shows it by the relation
 * `definitionId`.
 */
export async function takeSharedMailSourcesOfProjects(
  client: PoolClient,
  target: { threadItemIds: readonly string[]; definitionId: string; leftProjectIds: readonly string[] },
): Promise<{ taken: SharedMailSource[]; rows: string[] }> {
  const threadItemIds = [...target.threadItemIds];
  const left = [...target.leftProjectIds];
  await client.query(
    `INSERT INTO shared_mail_sources (thread_id, user_id, source_thread_id, project_item_id, removed_at)
     SELECT s.thread_id, s.user_id, s.source_thread_id, staying.project_id, s.removed_at
       FROM shared_mail_sources s
       JOIN mail_threads t ON t.tenant_id = s.tenant_id AND t.id = s.thread_id AND t.item_id = ANY($1::uuid[])
       CROSS JOIN LATERAL (
         SELECT CASE WHEN e.item_a = t.item_id THEN e.item_b ELSE e.item_a END AS project_id FROM item_relations e
          WHERE e.tenant_id = t.tenant_id AND e.relation_definition_id = $2 AND t.item_id IN (e.item_a, e.item_b)
            AND NOT (e.item_a = ANY($3::uuid[]) OR e.item_b = ANY($3::uuid[]))
          ORDER BY 1 LIMIT 1) staying
      WHERE s.tenant_id = app_tenant_default() AND s.project_item_id = ANY($3::uuid[])
        AND NOT EXISTS (SELECT 1 FROM shared_mail_sources other WHERE other.tenant_id = s.tenant_id
              AND other.thread_id = s.thread_id AND other.user_id = s.user_id
              AND other.project_item_id <> ALL($3::uuid[]))
     ON CONFLICT (tenant_id, thread_id, user_id, source_thread_id, project_item_id) DO NOTHING`,
    [threadItemIds, target.definitionId, left],
  );
  const deleted = await client.query<{ row: string }>(
    `DELETE FROM shared_mail_sources x WHERE x.tenant_id = app_tenant_default() AND x.project_item_id = ANY($2::uuid[])
        AND x.thread_id IN (SELECT t.id FROM mail_threads t
              WHERE t.tenant_id = app_tenant_default() AND t.item_id = ANY($1::uuid[]))
     RETURNING ${SOURCE_COLUMNS}, to_jsonb(x)::text AS row`,
    [threadItemIds, left],
  );
  return deleted.rowCount === 0
    ? { taken: [], rows: [] }
    : { taken: deleted.rows.map(toSource), rows: deleted.rows.map((row) => row.row) };
}

/** The members' conversations of which a kept message has its snippet only. */
export async function listUnfilledSourceThreads(
  client: PoolClient,
  /** Of these messages alone. */
  emailIds?: readonly string[],
): Promise<{ userId: string; sourceThreadId: string }[]> {
  const { rows } = await client.query(
    `SELECT DISTINCT s.user_id, src.source_thread_id FROM shared_mail_messages s
       JOIN mail_message_meta m ON m.tenant_id = s.tenant_id AND m.item_id = s.email_id AND m.content_state = 'index'
       JOIN shared_mail_sources src ON src.tenant_id = s.tenant_id AND src.thread_id = m.thread_id
         AND src.user_id = s.user_id AND src.removed_at IS NULL
      WHERE s.tenant_id = app_tenant_default() AND ($1::uuid[] IS NULL OR s.email_id = ANY($1::uuid[]))
      ORDER BY s.user_id, src.source_thread_id`,
    [emailIds ?? null],
  );
  return rows.map((raw) => {
    const row = z.object({ user_id: z.uuid(), source_thread_id: z.uuid() }).parse(raw);
    return { userId: row.user_id, sourceThreadId: row.source_thread_id };
  });
}
