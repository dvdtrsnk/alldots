// `bound_event_sync_records`: what a run last wrote from a member's copy of a bound Event into the space
// (`boundEventSyncRecord.ts`). This module is its only writer. The rows are read and written in the scope of the space.
import { z } from "zod";
import type { Queryable } from "../../db/pool.js";
import { replacedValueSchema } from "./boundEventDay.js";
import type { SyncRecord } from "./boundEventSyncRecord.js";

const hmac = z.string().optional();
const fingerprintSchema = z.strictObject({
  name: hmac,
  place: hmac,
  description: hmac,
  url: hmac,
  schedule: hmac,
  recurrenceRule: hmac,
  exceptionDates: z.array(z.string()).optional(),
});
/** An HMAC of each field of a version, none of a field the record says nothing of. */
export type Fingerprint = z.infer<typeof fingerprintSchema>;

const recordRow = z.object({
  event_item_id: z.uuid(),
  binding_id: z.uuid(),
  tag: z.instanceof(Buffer),
  fingerprint: fingerprintSchema,
  is_gone: z.boolean(),
  was_source: z.boolean(),
  is_notice_due: z.boolean(),
  replaced_values: z.array(replacedValueSchema).nullable(),
});

const RECORD_COLUMNS =
  "r.event_item_id, r.binding_id, r.tag, r.fingerprint, r.is_gone, r.was_source, r.is_notice_due, r.replaced_values";

function recordOf(raw: Record<string, unknown>): SyncRecord {
  const row = recordRow.parse(raw);
  return {
    eventItemId: row.event_item_id,
    bindingId: row.binding_id,
    tag: row.tag.toString("base64"),
    fingerprint: row.fingerprint,
    isGone: row.is_gone,
    wasSource: row.was_source,
    isNoticeDue: row.is_notice_due,
    replaced: row.replaced_values,
  };
}

/**
 * Replaces what is recorded of the item for the binding, and what the same state had of another item: an exception that
 * came back can have got a new one. Nothing for an item that is purged by now.
 */
export async function writeSyncRecord(client: Queryable, record: SyncRecord): Promise<void> {
  await client.query(
    `DELETE FROM bound_event_sync_records
      WHERE binding_id = $1 AND tag = decode($2, 'base64') AND event_item_id <> $3`,
    [record.bindingId, record.tag, record.eventItemId],
  );
  await client.query(
    `INSERT INTO bound_event_sync_records AS r
       (event_item_id, binding_id, tag, fingerprint, is_gone, was_source, is_notice_due, replaced_values)
     SELECT i.id, $2, decode($3, 'base64'), $4::jsonb, $5, $6, $7, $8::jsonb FROM items i WHERE i.id = $1
     ON CONFLICT (tenant_id, event_item_id, binding_id) DO UPDATE SET
       tag = EXCLUDED.tag, fingerprint = EXCLUDED.fingerprint, is_gone = EXCLUDED.is_gone,
       was_source = EXCLUDED.was_source, is_notice_due = EXCLUDED.is_notice_due,
       replaced_values = EXCLUDED.replaced_values`,
    [
      record.eventItemId,
      record.bindingId,
      record.tag,
      JSON.stringify(record.fingerprint),
      record.isGone,
      record.wasSource,
      record.isNoticeDue,
      record.replaced === null ? null : JSON.stringify(record.replaced),
    ],
  );
}

/** The record of the binding with `tag` (`syncTagOf`), which is open while a state has the nonce of the tag. */
export async function getSyncRecordByTag(
  client: Queryable,
  bindingId: string,
  tag: string,
): Promise<SyncRecord | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${RECORD_COLUMNS} FROM bound_event_sync_records r WHERE r.binding_id = $1 AND r.tag = decode($2, 'base64')`,
    [bindingId, tag],
  );
  return rows[0] === undefined ? null : recordOf(rows[0]);
}

/** What is recorded of the item for the binding, whether the member's state names it already or not. */
export async function getSyncRecord(
  client: Queryable,
  eventItemId: string,
  bindingId: string,
): Promise<SyncRecord | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${RECORD_COLUMNS} FROM bound_event_sync_records r WHERE r.event_item_id = $1 AND r.binding_id = $2`,
    [eventItemId, bindingId],
  );
  return rows[0] === undefined ? null : recordOf(rows[0]);
}

/** The records of the user's bindings with one of `tags` (`syncTagOf`), and whether their binding is active. */
export async function listSyncRecordsByTag(
  client: Queryable,
  userId: string,
  tags: readonly string[],
): Promise<(SyncRecord & { isLive: boolean })[]> {
  if (tags.length === 0) return [];
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${RECORD_COLUMNS}, b.state = 'active' AS is_live
       FROM bound_event_sync_records r
       JOIN space_event_bindings b ON b.tenant_id = r.tenant_id AND b.id = r.binding_id
      WHERE b.user_id = $1
        AND r.tag IN (SELECT decode(tag, 'base64') FROM unnest($2::text[]) AS expected(tag))`,
    [userId, tags],
  );
  return rows.map((row) => ({ ...recordOf(row), isLive: z.boolean().parse(row.is_live) }));
}

/** Deletes what is recorded of the items of a space that leave it. Returns the rows deleted. */
export async function deleteSyncRecordsOfItems(client: Queryable, eventItemIds: readonly string[]): Promise<number> {
  const result = await client.query("DELETE FROM bound_event_sync_records WHERE event_item_id = ANY($1::uuid[])", [
    eventItemIds,
  ]);
  return result.rowCount ?? 0;
}

/** Deletes the records of the user's bindings in the space, before these lose their member. Returns the rows deleted. */
export async function deleteSyncRecordsOfUser(client: Queryable, spaceId: string, userId: string): Promise<number> {
  const result = await client.query(
    `DELETE FROM bound_event_sync_records r USING space_event_bindings b
      WHERE b.tenant_id = r.tenant_id AND b.id = r.binding_id AND b.tenant_id = $1 AND b.user_id = $2`,
    [spaceId, userId],
  );
  return result.rowCount ?? 0;
}
