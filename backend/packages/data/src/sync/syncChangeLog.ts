import type { Pool, PoolClient } from "pg";
import { REALTIME_CHANNEL } from "@alldots/shared";
import { withheldInvalidations, type GatedInvalidation } from "../appModules/withheldInvalidations.js";

/** How long a logged change stays readable; a client whose cursor is older reads everything again. */
export const SYNC_CHANGE_RETENTION_HOURS = 24;
/** How many expired rows of the tenant each logged change deletes. */
const SWEEP_BATCH_SIZE = 100;
/**
 * How far before its cursor a catch-up reads again. A change is stamped with the time it is logged, and a change
 * logged inside a transaction that commits later can become visible only after a client read past that time; reading
 * this window again hands it over, a change already seen costing only a second read of what it names.
 */
const LATE_COMMIT_MARGIN_SECONDS = 30;
/** At most this many logged rows are read for one catch-up; a client further behind reads everything again. */
export const MAX_SYNC_CHANGE_ROWS = 2_000;
/** At most this many distinct changes, page changes included, are answered; a client further behind reads everything. */
export const MAX_SYNC_CHANGES = 500;

/**
 * Publishes `messageJson` on `channel` with the tenant of the current scope in its envelope and, with `logged`, adds
 * it to the tenant's change log for `GET /api/sync/changes`, for `recipientUserId` alone or, with `null`, for every
 * user of the tenant; each logged change also deletes a batch of the tenant's changes older than
 * `SYNC_CHANGE_RETENTION_HOURS`. One statement: the notification and the log row go out together or not at all, and
 * outside a tenant scope nothing is logged. The tenant always comes from the publisher's scope, never from the
 * message.
 */
export async function publishWithChangeLog(
  pool: Pool | PoolClient,
  channel: string,
  messageJson: string,
  logged: { recipientUserId: string | null } | null,
): Promise<void> {
  if (logged === null) {
    await pool.query(
      `SELECT pg_notify($1, json_build_object('tenantId', app_tenant_default(), 'message', $2::json)::text)`,
      [channel, messageJson],
    );
    return;
  }
  await pool.query(
    `WITH swept AS (
       DELETE FROM sync_changes
        WHERE id IN (SELECT id FROM sync_changes
                      WHERE tenant_id = app_tenant_default()
                        AND created_at < clock_timestamp() - make_interval(hours => $4::int)
                      ORDER BY created_at
                      LIMIT $5)
     ), logged AS (
       INSERT INTO sync_changes (user_id, message)
       SELECT $3::uuid, $2::jsonb WHERE app_tenant_default() IS NOT NULL
     )
     SELECT pg_notify($1, json_build_object('tenantId', app_tenant_default(), 'message', $2::json)::text)`,
    [channel, messageJson, logged.recipientUserId, SYNC_CHANGE_RETENTION_HOURS, SWEEP_BATCH_SIZE],
  );
}

const RESET_MESSAGE_TYPE = "reset";

/**
 * Logs that every device of the tenant in scope has to read everything again, for a change of so many rows that naming
 * each would help nobody: a catch-up that reads the logged message answers `reset`. The sync server passes the message
 * itself on to no socket; every socket that follows the tenant gets the frame `spaces` in its place.
 */
export async function publishSyncReset(client: PoolClient): Promise<void> {
  await publishWithChangeLog(client, REALTIME_CHANNEL, JSON.stringify({ type: RESET_MESSAGE_TYPE }), {
    recipientUserId: null,
  });
}

function isReset(message: unknown): boolean {
  return typeof message === "object" && message !== null && "type" in message && message.type === RESET_MESSAGE_TYPE;
}

/** One change a client reads: what changed, by the identifiers a frame of `WS /api/sync` names. */
export interface SyncChange {
  scope: string;
  databaseId?: string;
  itemId?: string;
  threadId?: string;
  cardId?: string;
  approvalRequestId?: string;
  projectItemId?: string;
  agentRunId?: string;
}

/**
 * The answer of `GET /api/sync/changes`. `reset` tells the client to read everything again, because its cursor is
 * missing, in the future, expired or too far behind, or because a logged change says so; `changes` is then empty.
 * `cursor` is what the client sends next time.
 */
export interface SyncChangesAnswer {
  cursor: string;
  reset: boolean;
  changes: SyncChange[];
}

interface CursorRow {
  cursor: string;
  anchor: Date | null;
}

interface ChangeRow {
  message: unknown;
}

interface PageRow {
  item_id: string;
  database_id: string;
}

/** The fields of a logged message that a client reads, each kept only when it is a string. */
const CHANGE_FIELDS = [
  "databaseId",
  "itemId",
  "threadId",
  "cardId",
  "approvalRequestId",
  "projectItemId",
  "agentRunId",
] as const;

function textOf(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field];
  return typeof value === "string" ? value : undefined;
}

/**
 * A logged message as a client reads it, with what the gate decides, or `null` for a row whose message is not an
 * object with a scope: an `invalidation` by its scope, and the notification messages as the scope `notifications`.
 * The user a message names and the far end of a relation are not handed out, as a frame does not hand them out either.
 */
function changeOf(message: unknown): { change: SyncChange; gated: GatedInvalidation | null } | null {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return null;
  const record = message as Record<string, unknown>;
  const type = textOf(record, "type");
  if (type === "notification_created" || type === "notification_read_state") {
    return { change: { scope: "notifications" }, gated: null };
  }
  const scope = textOf(record, "scope");
  if (type !== "invalidation" || scope === undefined) return null;
  const change: SyncChange = { scope };
  for (const field of CHANGE_FIELDS) {
    const value = textOf(record, field);
    if (value !== undefined) change[field] = value;
  }
  return { change, gated: gatedOf(scope, record) };
}

/** What the closed databases decide of a message, or `null` for one the gate does not decide. */
function gatedOf(scope: string, record: Record<string, unknown>): GatedInvalidation | null {
  const databaseId = textOf(record, "databaseId");
  const itemId = textOf(record, "itemId");
  switch (scope) {
    case "schema":
      // The announcement of an app module switch tells the client to drop or load the database, so it is never withheld.
      return record.appModuleSwitch === true || databaseId === undefined ? null : { scope, databaseId };
    case "item":
      return databaseId === undefined || itemId === undefined ? null : { scope, databaseId, itemId };
    case "relation": {
      const counterpartDatabaseId = textOf(record, "counterpartDatabaseId");
      return databaseId === undefined || itemId === undefined || counterpartDatabaseId === undefined
        ? null
        : { scope, databaseId, itemId, counterpartDatabaseId };
    }
    case "inboxCards": {
      const cardId = textOf(record, "cardId");
      return cardId === undefined ? null : { scope, cardId };
    }
    default:
      return null;
  }
}

/**
 * The changes of the tenant in scope that `userId` was told, or would have been told, from the time `since` names on:
 * the logged changes for every user of the tenant or for `userId` alone and the pages edited, each once, from
 * `LATE_COMMIT_MARGIN_SECONDS` before that time, those that name a database or an item a disabled app module closes
 * or hides left out. A cursor is a time, in microseconds since the epoch, so it tells nothing about the changes of
 * other tenants. A missing `since`, one later than now or so old that the retention may have dropped what it reads
 * again, a catch-up over `MAX_SYNC_CHANGE_ROWS` rows or `MAX_SYNC_CHANGES` changes and one that reads a reset of
 * `publishSyncReset` answer `reset`. The cursor is the time the read began.
 */
export async function readSyncChangesSince(
  client: PoolClient,
  userId: string,
  since: string | null,
): Promise<SyncChangesAnswer> {
  const { rows: cursorRows } = await client.query<CursorRow>(
    `WITH now AS (SELECT date_trunc('microseconds', clock_timestamp()) AS at)
     SELECT ((extract(epoch FROM now.at) * 1000000)::bigint)::text AS cursor,
            CASE WHEN anchor.at <= now.at
                       AND anchor.at >= now.at - make_interval(hours => $2::int) + make_interval(secs => $3::int)
                 THEN anchor.at END AS anchor
       FROM now, (SELECT timestamptz 'epoch' + $1::bigint * interval '1 microsecond' AS at) AS anchor`,
    [since ?? "0", SYNC_CHANGE_RETENTION_HOURS, LATE_COMMIT_MARGIN_SECONDS],
  );
  const [clock] = cursorRows;
  if (clock === undefined) throw new Error("Reading the sync cursor returned no row");
  const { cursor, anchor } = clock;
  const reset: SyncChangesAnswer = { cursor, reset: true, changes: [] };
  if (since === null || anchor === null) return reset;
  const { rows } = await client.query<ChangeRow>(
    `SELECT message FROM sync_changes
      WHERE created_at >= $1::timestamptz - make_interval(secs => $3::int)
        AND (user_id IS NULL OR user_id = $2::uuid)
      ORDER BY created_at, id
      LIMIT $4`,
    [anchor, userId, LATE_COMMIT_MARGIN_SECONDS, MAX_SYNC_CHANGE_ROWS + 1],
  );
  if (rows.length > MAX_SYNC_CHANGE_ROWS || rows.some((row) => isReset(row.message))) return reset;
  const { rows: pages } = await client.query<PageRow>(
    `SELECT DISTINCT d.item_id, i.database_id
       FROM docs d JOIN items i ON i.id = d.item_id
      WHERE d.last_edited_at >= $1::timestamptz - make_interval(secs => $2::int)
      LIMIT $3`,
    [anchor, LATE_COMMIT_MARGIN_SECONDS, MAX_SYNC_CHANGES + 1],
  );
  const read = [
    ...rows.flatMap((row) => changeOf(row.message) ?? []),
    ...pages.map((page) => ({
      change: { scope: "doc", itemId: page.item_id },
      gated: { scope: "item", databaseId: page.database_id, itemId: page.item_id } satisfies GatedInvalidation,
    })),
  ];
  const decided = read.flatMap((entry) => (entry.gated === null ? [] : [entry.gated]));
  const withheld = await withheldInvalidations(client, decided);
  let next = 0;
  const distinct = new Map<string, SyncChange>();
  for (const entry of read) {
    const held = entry.gated === null ? false : withheld[next++];
    if (held) continue;
    distinct.set(JSON.stringify(entry.change), entry.change);
    if (distinct.size > MAX_SYNC_CHANGES) return reset;
  }
  return { cursor, reset: false, changes: [...distinct.values()] };
}

/** Every change logged for the user alone in the tenant in scope; returns how many were deleted. */
export async function deleteUserSyncChanges(client: PoolClient, userId: string): Promise<number> {
  const result = await client.query(
    "DELETE FROM sync_changes WHERE tenant_id = app_tenant_default() AND user_id = $1",
    [userId],
  );
  return result.rowCount ?? 0;
}
