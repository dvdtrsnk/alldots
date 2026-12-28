import type { Pool } from "pg";
import { requireAffectedRows, withTransaction } from "../db/pool.js";

const SWEEP_CHUNK_SIZE = 500;
/** One run deletes at most this many chunks per table; the rest waits for the next run. */
const MAX_CHUNKS_PER_TABLE = 100;

/** A login attempt is kept while its email+IP pair has any attempt newer than this, so a live failure streak stays whole. */
export const LOGIN_ATTEMPTS_RETENTION_DAYS = 90;

// Each swept table: its name, the type of its id, and `due`, the condition over alias `t` that selects its due rows.
const PASSWORD_RESET_TOKENS = {
  table: "password_reset_tokens",
  idType: "uuid",
  due: "t.expires_at < now() - interval '1 day'",
} as const;

const EMAIL_CHANGE_TOKENS = {
  table: "email_change_tokens",
  idType: "uuid",
  due: "t.expires_at < now() - interval '1 day'",
} as const;

const LOGIN_ATTEMPTS = {
  table: "login_attempts",
  idType: "bigint",
  due: `NOT EXISTS (
          SELECT 1 FROM login_attempts newer
           WHERE newer.email = t.email AND newer.ip = t.ip
             AND newer.attempted_at >= now() - make_interval(days => ${LOGIN_ATTEMPTS_RETENTION_DAYS})
        )`,
} as const;

/** One of the three constants above, and nothing else. */
type SweptTable = typeof PASSWORD_RESET_TOKENS | typeof EMAIL_CHANGE_TOKENS | typeof LOGIN_ATTEMPTS;

interface DeletedChunk {
  lastId: string;
  deleted: number;
}

/** `null` when nothing past `afterId` is due. */
async function deleteChunk(
  pool: Pool,
  { table, idType, due }: SweptTable,
  afterId: string | null,
): Promise<DeletedChunk | null> {
  return withTransaction(pool, async (client) => {
    // `table`, `idType` and `due` are interpolated: `SweptTable` admits only this module's three constants, whose
    // values are literals (the retention days a numeric constant), so no input reaches this SQL.
    const { rows } = await client.query<{ id: string }>(
      `SELECT t.id FROM ${table} t
        WHERE ${due} AND ($1::${idType} IS NULL OR t.id > $1::${idType})
        ORDER BY t.id
        LIMIT $2
          FOR UPDATE SKIP LOCKED`,
      [afterId, SWEEP_CHUNK_SIZE],
    );
    const last = rows[rows.length - 1];
    if (!last) return null;
    const result = await client.query(`DELETE FROM ${table} WHERE id = ANY($1::${idType}[])`, [
      rows.map((row) => row.id),
    ]);
    return { lastId: last.id, deleted: requireAffectedRows(result, `${table} sweep delete`) };
  });
}

async function sweepTable(pool: Pool, spec: SweptTable): Promise<number> {
  let deleted = 0;
  let afterId: string | null = null;
  for (let chunk = 0; chunk < MAX_CHUNKS_PER_TABLE; chunk++) {
    const page: DeletedChunk | null = await deleteChunk(pool, spec, afterId);
    if (page === null) break;
    deleted += page.deleted;
    afterId = page.lastId;
  }
  return deleted;
}

/**
 * Deletes password reset and email change tokens expired for over a day, and the login attempts of every email+IP pair
 * whose newest attempt is older than `LOGIN_ATTEMPTS_RETENTION_DAYS`. Keyset chunks, each its own transaction.
 */
export async function handleAuthRecordsSweepTask(
  pool: Pool,
): Promise<{ passwordResetTokens: number; emailChangeTokens: number; loginAttempts: number }> {
  return {
    passwordResetTokens: await sweepTable(pool, PASSWORD_RESET_TOKENS),
    emailChangeTokens: await sweepTable(pool, EMAIL_CHANGE_TOKENS),
    loginAttempts: await sweepTable(pool, LOGIN_ATTEMPTS),
  };
}
