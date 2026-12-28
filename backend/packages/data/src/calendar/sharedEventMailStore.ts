// `shared_event_mail`: what stays with the owner of a meeting reached by mail that moved into a space, in the owner's
// personal tenant. This module is its only writer.
import type { PoolClient } from "pg";
import { z } from "zod";
import { requireAffectedRows, requireSingleRow } from "../db/pool.js";
import { participantInvitationSchema } from "./eventParticipantEdgeHook.js";
import { logRekeyed } from "../projectTransfer/logger.js";

export const sharedGuestSchema = z.object({
  /** The person as the owner knows them: the original of the copy the space's edge leads to. */
  personId: z.uuid(),
  name: z.string().nullable(),
  invitation: participantInvitationSchema,
});

export type SharedGuest = z.infer<typeof sharedGuestSchema>;

/**
 * The invitation's fields as they were given to the space's Event, by Events property key: one set, or more while an
 * update is not known to have reached the Event.
 */
export const adoptedFieldsSchema = z.array(z.record(z.string(), z.unknown()));

const rowSchema = z.object({
  space_tenant_id: z.uuid(),
  event_id: z.uuid(),
  ical_uid: z.string(),
  kind: z.enum(["organizer", "guest"]),
  mailbox_item_id: z.uuid().nullable(),
  invitation_item_id: z.uuid().nullable(),
  guests: z.array(sharedGuestSchema),
  adopted: adoptedFieldsSchema.nullable(),
  revision: z.number().int(),
});

export interface SharedEventMail {
  spaceId: string;
  eventId: string;
  icalUid: string;
  kind: "organizer" | "guest";
  mailboxItemId: string | null;
  invitationItemId: string | null;
  guests: SharedGuest[];
  adopted: Record<string, unknown>[] | null;
  revision: number;
}

const COLUMNS = `space_tenant_id, event_id, ical_uid, kind, mailbox_item_id, invitation_item_id, guests, adopted, revision`;

function rowOf(raw: Record<string, unknown>): SharedEventMail {
  const row = rowSchema.parse(raw);
  return {
    spaceId: row.space_tenant_id,
    eventId: row.event_id,
    icalUid: row.ical_uid,
    kind: row.kind,
    mailboxItemId: row.mailbox_item_id,
    invitationItemId: row.invitation_item_id,
    guests: row.guests,
    adopted: row.adopted,
    revision: row.revision,
  };
}

export async function insertSharedEventMail(client: PoolClient, row: Omit<SharedEventMail, "revision">): Promise<void> {
  await client.query(
    `INSERT INTO shared_event_mail
       (space_tenant_id, event_id, ical_uid, kind, mailbox_item_id, invitation_item_id, guests, adopted)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [
      row.spaceId,
      row.eventId,
      row.icalUid,
      row.kind,
      row.mailboxItemId,
      row.invitationItemId,
      JSON.stringify(row.guests),
      row.adopted === null ? null : JSON.stringify(row.adopted),
    ],
  );
}

/** With `lock`, the row stays as it is until the transaction ends. */
export async function getSharedEventMail(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  options: { lock?: "update" } = {},
): Promise<SharedEventMail | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${COLUMNS} FROM shared_event_mail WHERE space_tenant_id = $1 AND event_id = $2
     ${options.lock === "update" ? "FOR UPDATE" : ""}`,
    [spaceId, eventId],
  );
  return rows[0] === undefined ? null : rowOf(rows[0]);
}

/** The rows of the meeting a mail's UID names, one for each space it moved into, locked `FOR UPDATE`. */
export async function lockSharedEventMailByUid(client: PoolClient, icalUid: string): Promise<SharedEventMail[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${COLUMNS} FROM shared_event_mail WHERE ical_uid = $1 ORDER BY space_tenant_id, event_id FOR UPDATE`,
    [icalUid],
  );
  return rows.map(rowOf);
}

/** The space's rows, locked until the transaction ends. */
export async function listSharedEventMailOfSpace(
  client: PoolClient,
  spaceId: string,
  eventIds: readonly string[] | null,
): Promise<SharedEventMail[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${COLUMNS} FROM shared_event_mail WHERE space_tenant_id = $1
        AND ($2::uuid[] IS NULL OR event_id = ANY($2)) ORDER BY event_id FOR UPDATE`,
    [spaceId, eventIds],
  );
  return rows.map(rowOf);
}

/** The row of the received meeting whose Invitations item this is, `null` without one. */
export async function findSharedEventMailByInvitation(
  client: PoolClient,
  invitationItemId: string,
): Promise<SharedEventMail | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${COLUMNS} FROM shared_event_mail WHERE invitation_item_id = $1 ORDER BY space_tenant_id LIMIT 1`,
    [invitationItemId],
  );
  return rows[0] === undefined ? null : rowOf(rows[0]);
}

/** Stores the guests under a new revision, which it answers. The caller holds the row. */
export async function updateSharedGuests(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  guests: readonly SharedGuest[],
): Promise<number> {
  const result = await client.query<{ revision: number }>(
    `UPDATE shared_event_mail SET guests = $3::jsonb, revision = revision + 1
      WHERE space_tenant_id = $1 AND event_id = $2 RETURNING revision`,
    [spaceId, eventId, JSON.stringify(guests)],
  );
  requireAffectedRows(result, "the guests of a meeting reached by mail");
  return requireSingleRow(result.rows, "shared_event_mail revision").revision;
}

/** Adds `fields` to the adopted ones and answers those stored before. The caller's row exists. */
export async function addSharedAdoptedFields(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  fields: Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
  const row = await getSharedEventMail(client, spaceId, eventId, { lock: "update" });
  if (row === null) throw new Error("The row of a meeting reached by mail is gone while its job runs");
  const earlier = row.adopted ?? [];
  await setSharedAdoptedFields(client, spaceId, eventId, [...earlier, fields]);
  return earlier;
}

export async function setSharedAdoptedFields(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  adopted: readonly Record<string, unknown>[],
): Promise<void> {
  const result = await client.query(
    "UPDATE shared_event_mail SET adopted = $3::jsonb WHERE space_tenant_id = $1 AND event_id = $2",
    [spaceId, eventId, JSON.stringify(adopted)],
  );
  requireAffectedRows(result, "the adopted fields of a meeting reached by mail");
}

/** Deletes the rows of the space in the tenant in scope and returns them. */
export async function takeSharedEventMail(
  client: PoolClient,
  spaceId: string,
  eventIds: readonly string[] | null,
): Promise<SharedEventMail[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `DELETE FROM shared_event_mail WHERE space_tenant_id = $1
        AND ($2::uuid[] IS NULL OR event_id = ANY($2)) RETURNING ${COLUMNS}`,
    [spaceId, eventIds],
  );
  return rows.map(rowOf);
}

/** The Events among `eventIds` of one space are in another one now. */
export async function rekeySharedEventMail(
  client: PoolClient,
  eventIds: readonly string[],
  fromSpaceId: string,
  toSpaceId: string,
): Promise<void> {
  const rekeyed = await client.query(
    `UPDATE shared_event_mail SET space_tenant_id = $3
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $2 AND event_id = ANY($1::uuid[])`,
    [eventIds, fromSpaceId, toSpaceId],
  );
  logRekeyed(rekeyed.rowCount, "shared_event_mail", toSpaceId);
}
