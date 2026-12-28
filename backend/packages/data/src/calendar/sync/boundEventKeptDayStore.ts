// The writer of `bound_event_kept_days`: what a trash in the space kept of one day of a bound series, in the tenant of
// the member of the source's calendar, until the restore of the day or the purge of the trash.
import { z } from "zod";
import type { Queryable } from "../../db/pool.js";
import type { RemoteEventFields } from "./adapter.js";
import { remoteEventFieldsSchema } from "./calendarSyncSchemas.js";

/** The day of a space series that a row is of, whatever calendar or provider id the series has. */
export interface KeptDayKey {
  spaceTenantId: string;
  spaceEventId: string;
  /** The original day, `YYYY-MM-DD`. */
  day: string;
}

export interface KeptDay extends KeptDayKey {
  /** The account the day was deleted from. */
  accountItemId: string;
  /** The provider's version of the exception. */
  kept: RemoteEventFields;
  /** What `kept` is compared with to tell what the member changed. */
  base: RemoteEventFields;
  /** What the item had in the trash, as a push reads it. */
  trashed: RemoteEventFields;
  /** The provider's own text of the exception, `null` where the provider gives none. */
  component: string | null;
  /** The key of what the space has recorded of the restore (`boundEventSyncRecord.ts`), in base64. */
  nonce: string;
}

const keptDayRow = z.object({
  account_item_id: z.uuid(),
  kept: remoteEventFieldsSchema,
  base: remoteEventFieldsSchema,
  trashed: remoteEventFieldsSchema,
  component: z.string().nullable(),
  sync_nonce: z.instanceof(Buffer),
});

const KEY_CONDITION = "space_tenant_id = $1 AND space_event_id = $2 AND day = $3::date";
const keyValues = ({ spaceTenantId, spaceEventId, day }: KeptDayKey): string[] => [spaceTenantId, spaceEventId, day];

export async function getKeptDay(client: Queryable, key: KeptDayKey): Promise<KeptDay | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT account_item_id, kept, base, trashed, component, sync_nonce FROM bound_event_kept_days
      WHERE ${KEY_CONDITION}`,
    keyValues(key),
  );
  if (rows[0] === undefined) return null;
  const { account_item_id, sync_nonce, ...row } = keptDayRow.parse(rows[0]);
  return { ...key, ...row, accountItemId: account_item_id, nonce: sync_nonce.toString("base64") };
}

/**
 * Keeps the day, over what is kept of it already unless `onlyIfMissing`: an earlier run of the same trash may have read
 * a newer version than the caller has.
 */
export async function keepBoundDay(
  client: Queryable,
  row: KeptDay,
  { onlyIfMissing }: { onlyIfMissing: boolean },
): Promise<void> {
  const overwrite = `DO UPDATE SET account_item_id = EXCLUDED.account_item_id, kept = EXCLUDED.kept, base = EXCLUDED.base,
       trashed = EXCLUDED.trashed, component = EXCLUDED.component, sync_nonce = EXCLUDED.sync_nonce, kept_at = now()`;
  await client.query(
    `INSERT INTO bound_event_kept_days
       (space_tenant_id, space_event_id, day, account_item_id, kept, base, trashed, component, sync_nonce)
     VALUES ($1, $2, $3::date, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, decode($9, 'base64'))
     ON CONFLICT (tenant_id, space_tenant_id, space_event_id, day) ${onlyIfMissing ? "DO NOTHING" : overwrite}`,
    [
      ...keyValues(row),
      row.accountItemId,
      JSON.stringify(row.kept),
      JSON.stringify(row.base),
      JSON.stringify(row.trashed),
      row.component,
      row.nonce,
    ],
  );
}

/**
 * Stores what a restore made of the row once the item of the space has it, with a new nonce: what the space recorded of
 * that write says nothing any more. `false` when the row is gone.
 */
export async function storeRestoredDay(
  client: Queryable,
  { kept, base, trashed, nonce, ...key }: KeptDayKey & Pick<KeptDay, "kept" | "base" | "trashed" | "nonce">,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE bound_event_kept_days
        SET kept = $4::jsonb, base = $5::jsonb, trashed = $6::jsonb, sync_nonce = decode($7, 'base64')
      WHERE ${KEY_CONDITION}`,
    [...keyValues(key), JSON.stringify(kept), JSON.stringify(base), JSON.stringify(trashed), nonce],
  );
  return result.rowCount === 1;
}

/** `false` when nothing was kept of the day. */
export async function forgetKeptDay(client: Queryable, key: KeptDayKey): Promise<boolean> {
  const result = await client.query(`DELETE FROM bound_event_kept_days WHERE ${KEY_CONDITION}`, keyValues(key));
  return result.rowCount === 1;
}

/** Makes what is kept of days of the space series among `eventIds` in `from` name the space `to`. */
export async function rekeyKeptDays(
  db: Queryable,
  eventIds: readonly string[],
  from: string,
  to: string,
): Promise<void> {
  const sql = "UPDATE bound_event_kept_days SET space_tenant_id = $3 WHERE space_tenant_id = $2";
  await db.query(`${sql} AND space_event_id = ANY($1::uuid[])`, [eventIds, from, to]);
}

/** Deletes what was kept before `cutoff`; returns the rows deleted. */
export async function deleteExpiredKeptDays(client: Queryable, cutoff: Date): Promise<number> {
  const result = await client.query("DELETE FROM bound_event_kept_days WHERE kept_at < $1", [cutoff]);
  return result.rowCount ?? 0;
}
