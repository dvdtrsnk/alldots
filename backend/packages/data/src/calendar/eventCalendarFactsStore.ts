// `event_calendar_facts`: what an Event of a space says about its calendar, keyed by the series master or single Event.
// This module is its only writer; its callers are the move of a project, the sync of the Event's source, the jobs of a
// meeting reached by mail and the erasure of an account.
import type { PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope } from "@alldots/shared";
import { normalizeEmailAddress } from "../mail/personEmailIndexStore.js";
import { assertSpaceScope, outsideSpaceScope } from "./calendarSpaceScope.js";
import type { RemoteParticipant } from "./sync/adapter.js";

export const CALENDAR_LOCKS = ["organizedByOthers", "readOnlyCalendar", "guestsInvited"] as const;

export type CalendarLock = (typeof CALENDAR_LOCKS)[number];

const participantSchema = z.object({
  name: z.string().nullable(),
  email: z.string().nullable(),
  status: z.string().nullable(),
});

export type CalendarParticipant = z.infer<typeof participantSchema>;

/** A guest invited by mail with the person of the space they are, which no answer carries. */
export type MailAttendee = CalendarParticipant & { personId: string };

export interface EventCalendarFacts {
  lock: CalendarLock | null;
  organizer: CalendarParticipant | null;
  attendees: CalendarParticipant[];
}

/** What a copy of an Event in an account calendar says of the meeting. */
export interface CalendarCopyFacts {
  organizer: RemoteParticipant | null;
  attendees: readonly RemoteParticipant[];
  ownAddresses: readonly string[];
  readOnly: boolean;
}

const participantOf = ({ name, email, status }: RemoteParticipant): CalendarParticipant => ({ name, email, status });

/**
 * Why a copy of the meeting makes its calendar fields locked: a meeting the account only attends is
 * `organizedByOthers`, else one of a read-only calendar is `readOnlyCalendar`, else one with a guest besides the
 * account is `guestsInvited`.
 */
export function factsOfCopy({ organizer, attendees, ownAddresses, readOnly }: CalendarCopyFacts): EventCalendarFacts {
  const own = new Set(ownAddresses);
  const isOwn = (email: string | null) => email !== null && own.has(normalizeEmailAddress(email));
  const organizes = organizer?.email == null || isOwn(organizer.email);
  const lock =
    !organizes && attendees.some((attendee) => isOwn(attendee.email))
      ? "organizedByOthers"
      : readOnly
        ? "readOnlyCalendar"
        : attendees.some((attendee) => !isOwn(attendee.email))
          ? "guestsInvited"
          : null;
  return {
    lock,
    organizer: organizer === null ? null : participantOf(organizer),
    attendees: attendees.map(participantOf),
  };
}

/**
 * The lock after the source's copy says `next`. It outlives its source: `organizedByOthers` stays, `readOnlyCalendar`
 * gives way only to that, and only a source of truth takes `guestsInvited` away, when the last guest is gone.
 */
export function nextLock(
  stored: CalendarLock | null,
  next: CalendarLock | null,
  isSourceOfTruth: boolean,
): CalendarLock | null {
  if (stored === "organizedByOthers") return stored;
  if (stored === "readOnlyCalendar") return next === "organizedByOthers" ? next : stored;
  if (stored === "guestsInvited" && next !== "organizedByOthers" && !isSourceOfTruth) return stored;
  return next;
}

/** The facts of a mail meeting are read in a tenant's scope: any other sees none and would take the Event for open. */
function assertTenantScope(): void {
  if (currentTenantScope()?.kind !== "tenant") throw outsideSpaceScope();
}

const factsRow = z.object({
  event_id: z.uuid(),
  lock: z.enum(CALENDAR_LOCKS).nullable(),
  organizer: participantSchema.nullable(),
  attendees: z.array(participantSchema),
});

const factsOf = (row: z.infer<typeof factsRow>): EventCalendarFacts => ({
  lock: row.lock,
  organizer: row.organizer,
  attendees: row.attendees,
});

/** The facts of the Events among `eventIds` of the space that have them, by Event. */
export async function listEventCalendarFacts(
  client: PoolClient,
  spaceId: string,
  eventIds: readonly string[],
): Promise<Map<string, EventCalendarFacts>> {
  assertSpaceScope(spaceId);
  if (eventIds.length === 0) return new Map();
  const { rows } = await client.query<Record<string, unknown>>(
    "SELECT event_id, lock, organizer, attendees FROM event_calendar_facts WHERE event_id = ANY($1::uuid[])",
    [eventIds],
  );
  return new Map(
    rows.map((raw) => {
      const row = factsRow.parse(raw);
      return [row.event_id, factsOf(row)];
    }),
  );
}

/** `null` is an open Event, for which no row is stored. */
export async function getEventCalendarFacts(
  client: PoolClient,
  spaceId: string,
  eventId: string,
): Promise<EventCalendarFacts | null> {
  return (await listEventCalendarFacts(client, spaceId, [eventId])).get(eventId) ?? null;
}

export async function putEventCalendarFacts(
  client: PoolClient,
  eventId: string,
  facts: EventCalendarFacts,
): Promise<void> {
  await client.query(
    `INSERT INTO event_calendar_facts (event_id, lock, organizer, attendees)
     VALUES ($1, $2, $3::jsonb, $4::jsonb)
     ON CONFLICT (tenant_id, event_id)
     DO UPDATE SET lock = EXCLUDED.lock, organizer = EXCLUDED.organizer, attendees = EXCLUDED.attendees`,
    [
      eventId,
      facts.lock,
      facts.organizer === null ? null : JSON.stringify(facts.organizer),
      JSON.stringify(facts.attendees),
    ],
  );
}

/**
 * Brings the facts of an Event to what the copy of its source says now. An Event without a row gets one only when that
 * copy locks it. The caller holds the Event's source rows.
 */
export async function restateEventCalendarFacts(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  copy: EventCalendarFacts,
  isSourceOfTruth: boolean,
): Promise<void> {
  const stored = await getEventCalendarFacts(client, spaceId, eventId);
  if (stored === null && copy.lock === null) return;
  const lock = nextLock(stored?.lock ?? null, copy.lock, isSourceOfTruth);
  await putEventCalendarFacts(client, eventId, { ...copy, lock });
}

const mailFactsRow = z.object({
  invited_by: z.uuid().nullable(),
  meeting_uid: z.string().nullable(),
  guests_by_mail: z.boolean(),
});

/**
 * Who the mail of a meeting reached by mail belongs to and the UID that mail names, both `null` for any other Event.
 * `guestsByMail` holds for a meeting whose guests were invited by mail, also once the account of `invitedBy` is erased.
 */
export async function getMailFacts(
  client: PoolClient,
  eventId: string,
): Promise<{ invitedBy: string | null; meetingUid: string | null; guestsByMail: boolean }> {
  assertTenantScope();
  const { rows } = await client.query<Record<string, unknown>>(
    "SELECT invited_by, meeting_uid, mail_revision IS NOT NULL AS guests_by_mail FROM event_calendar_facts WHERE event_id = $1",
    [eventId],
  );
  if (rows[0] === undefined) return { invitedBy: null, meetingUid: null, guestsByMail: false };
  const row = mailFactsRow.parse(rows[0]);
  return { invitedBy: row.invited_by, meetingUid: row.meeting_uid, guestsByMail: row.guests_by_mail };
}

/** The facts of a meeting reached by mail, as the move of its project writes them. */
export async function insertMailCalendarFacts(
  client: PoolClient,
  eventId: string,
  facts: EventCalendarFacts,
  mail: { invitedBy: string | null; meetingUid: string | null; revision: number | null },
): Promise<void> {
  await client.query(
    `INSERT INTO event_calendar_facts (event_id, lock, organizer, attendees, invited_by, meeting_uid, mail_revision)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7)`,
    [
      eventId,
      facts.lock,
      facts.organizer === null ? null : JSON.stringify(facts.organizer),
      JSON.stringify(facts.attendees),
      mail.invitedBy,
      mail.meetingUid,
      mail.revision,
    ],
  );
}

/**
 * Writes the attendees of a meeting whose guests were invited by mail, unless a later revision of the owner's row has
 * been written already, so writes that arrive out of order end with the latest. Answers whether it wrote.
 */
export async function writeMailAttendees(
  client: PoolClient,
  eventId: string,
  attendees: readonly MailAttendee[],
  revision: number,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE event_calendar_facts SET attendees = $2::jsonb, mail_revision = $3
      WHERE event_id = $1 AND invited_by IS NOT NULL AND (mail_revision IS NULL OR mail_revision <= $3)`,
    [eventId, JSON.stringify(attendees), revision],
  );
  return result.rowCount === 1;
}

/** The people of the space who are guests of a meeting invited by mail, whatever their addresses are now. */
export async function listMailGuestPersonIds(client: PoolClient, eventId: string): Promise<Set<string>> {
  assertTenantScope();
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT guest->>'personId' AS person_id
       FROM event_calendar_facts f, jsonb_array_elements(f.attendees) AS guest
      WHERE f.event_id = $1 AND guest->>'personId' IS NOT NULL`,
    [eventId],
  );
  return new Set(rows.map((raw) => z.object({ person_id: z.uuid() }).parse(raw).person_id));
}

/** The live series masters and single Events of the space in scope that a received meeting's UID names. */
export async function findMailMeetings(
  client: PoolClient,
  meetingUid: string,
): Promise<{ eventId: string; organizerEmail: string | null }[]> {
  assertTenantScope();
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT f.event_id, f.organizer->>'email' AS organizer_email FROM event_calendar_facts f
       JOIN items i ON i.tenant_id = f.tenant_id AND i.id = f.event_id AND i.deleted_at IS NULL
      WHERE f.meeting_uid = $1
      ORDER BY f.event_id`,
    [meetingUid],
  );
  const row = z.object({ event_id: z.uuid(), organizer_email: z.string().nullable() });
  return rows.map((raw) => {
    const found = row.parse(raw);
    return { eventId: found.event_id, organizerEmail: found.organizer_email };
  });
}

export async function deleteEventCalendarFacts(client: PoolClient, eventIds: readonly string[]): Promise<void> {
  await client.query("DELETE FROM event_calendar_facts WHERE event_id = ANY($1::uuid[])", [eventIds]);
}

/** The account of the person who invited is erased: the meeting stays locked, with nobody who may change its guests. */
export async function clearMailInviter(client: PoolClient, userId: string): Promise<number> {
  const result = await client.query("UPDATE event_calendar_facts SET invited_by = NULL WHERE invited_by = $1", [
    userId,
  ]);
  return result.rowCount ?? 0;
}

/** Everything an Event's facts row holds, as a move from one space into another carries it. */
export interface TakenCalendarFacts {
  eventId: string;
  /** A guest invited by mail names the person of the space they are. */
  facts: Omit<EventCalendarFacts, "attendees"> & { attendees: (CalendarParticipant & { personId?: string })[] };
  invitedBy: string | null;
  meetingUid: string | null;
  revision: number | null;
}

/** Deletes the facts of the Events among `eventIds` in the space in scope and returns them. */
export async function takeEventCalendarFacts(
  client: PoolClient,
  eventIds: readonly string[],
): Promise<TakenCalendarFacts[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `DELETE FROM event_calendar_facts WHERE event_id = ANY($1::uuid[])
     RETURNING event_id, lock, organizer, attendees, invited_by, meeting_uid, mail_revision`,
    [eventIds],
  );
  return rows.map((raw) => {
    const row = factsRow
      .extend({
        attendees: z.array(participantSchema.extend({ personId: z.uuid().optional() })),
        invited_by: z.uuid().nullable(),
        meeting_uid: z.string().nullable(),
        mail_revision: z.coerce.number().int().nullable(),
      })
      .parse(raw);
    return {
      eventId: row.event_id,
      facts: { lock: row.lock, organizer: row.organizer, attendees: row.attendees },
      invitedBy: row.invited_by,
      meetingUid: row.meeting_uid,
      revision: row.mail_revision,
    };
  });
}
