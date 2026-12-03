// The attendance of a synced Event, read from its provider snapshot, and the account's answer to it for the whole
// meeting or one occurrence of a series. The provider holds the organizer and the attendees; nothing here writes
// them as `people` edges.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById, lockItemById } from "../chokePoint/itemsStore.js";
import { getCalendarClock } from "../calendarTime.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { normalizeEmailAddress } from "../mail/personEmailIndexStore.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import type { ItemRow } from "../types.js";
import { EVENT_SERIES_ID_PROPERTY_KEY, parseOccurrenceId } from "./eventOccurrenceId.js";
import { isEventSeriesRow, readSyncedEventSeries } from "./eventSeries.js";
import { respondToInvitation } from "./invitationRouteHandlers.js";
import { recurrenceDatesInZone } from "./recurrenceExpansion.js";
import { EVENT_RECURRENCE_ID_PROPERTY_KEY, formatLocalStart } from "./syncedEventFields.js";
import type { RemoteEvent, RemoteParticipant } from "./sync/adapter.js";
import { baseSnapshotSchema } from "./sync/calendarSyncApply.js";
import {
  getAccountOfCalendar,
  getEventRemoteState,
  resolveCalendarSyncIds,
  type CalendarSyncIds,
} from "./sync/calendarSyncStore.js";
import { enqueueCalendarInvitationRespond } from "./sync/invitationRespondJob.js";
import {
  accountOwnAddresses,
  ensureSyncedInvitation,
  participationStatusOf,
  type ParticipationStatus,
} from "./sync/syncedInvitations.js";
import type { CustomRouteResult, RouteBody, RouteParams, RouteUser } from "../customRoute.js";

interface AttendancePerson {
  name: string | null;
  email: string | null;
  isSelf: boolean;
}

interface Attendee extends AttendancePerson {
  /** `null` for a provider value outside the four (`DELEGATED`, …). */
  status: ParticipationStatus | null;
}

export interface EventAttendance {
  organizer: AttendancePerson | null;
  /** In the provider's order, without the organizer's own attendee entry. */
  attendees: Attendee[];
  canRespond: boolean;
  /** A series master, an occurrence of a series, or a virtual occurrence id. */
  recurring: boolean;
}

/** What an id names: the Event whose snapshot is read, and the series or single Event the invitation belongs to. */
interface AttendanceTarget {
  event: ItemRow;
  seriesItemId: string;
  /** The occurrence's original start in the series' zone, when the id names an occurrence. */
  recurrenceId: string | null;
  recurring: boolean;
}

const idSchema = z.uuid();

function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** The live override item of the series on `date`, a provider override first (it has remote state). */
async function overrideOn(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesItemId: string,
  date: string,
): Promise<ItemRow | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id FROM items i
       LEFT JOIN event_remote_state s ON s.tenant_id = i.tenant_id AND s.event_item_id = i.id
      WHERE i.database_id = $1 AND i.deleted_at IS NULL AND i.properties->>$2 = $3
        AND left(i.properties->>$4, 10) = $5
      ORDER BY (s.event_item_id IS NULL), i.id
      LIMIT 1`,
    [eventsDatabaseId, EVENT_SERIES_ID_PROPERTY_KEY, seriesItemId, EVENT_RECURRENCE_ID_PROPERTY_KEY, date],
  );
  const [row] = rows;
  return row === undefined ? null : getItemById(client, eventsDatabaseId, row.id);
}

/**
 * The original start of the series' occurrence on `date`, in the series' zone; `null` when a synced series' rule has
 * no occurrence that day or excludes it. A series kept here (its `recurrence` rule) has no provider attendance, so
 * its day is only formatted.
 */
async function occurrenceStartOn(client: PoolClient, series: ItemRow, date: string): Promise<string | null> {
  const timeFrom = textOf(series.properties.timeFrom);
  const recurrenceId = formatLocalStart({ date, time: timeFrom });
  const synced = readSyncedEventSeries(series.properties);
  if (synced === null || synced.rule === null) return recurrenceId;
  const zone = textOf(series.properties.timeZone) ?? (await getCalendarClock(client)).zone;
  const days = recurrenceDatesInZone(
    synced.rule,
    { date: synced.startDate, time: timeFrom ?? "00:00" },
    timeFrom === null,
    zone,
    { from: date, to: date },
  );
  if (!days.includes(date) || synced.exceptions.includes(recurrenceId)) return null;
  return recurrenceId;
}

/** Another tenant's id, a trashed Event and a day the series does not have answer like an unknown id. */
async function resolveTarget(client: PoolClient, ids: CalendarSyncIds, rawId: string): Promise<AttendanceTarget> {
  const notFound = new NotFoundError("Event not found");
  const occurrence = parseOccurrenceId(rawId);
  if (occurrence !== null) {
    const series = await getItemById(client, ids.eventsDatabaseId, occurrence.seriesId);
    if (series === null || series.deletedAt !== null || !isEventSeriesRow(series.properties)) throw notFound;
    const recurrenceId = await occurrenceStartOn(client, series, occurrence.occurrenceDate);
    if (recurrenceId === null) throw notFound;
    const override = await overrideOn(client, ids.eventsDatabaseId, series.id, occurrence.occurrenceDate);
    return { event: override ?? series, seriesItemId: series.id, recurrenceId, recurring: true };
  }
  if (!idSchema.safeParse(rawId).success) throw notFound;
  const event = await getItemById(client, ids.eventsDatabaseId, rawId);
  if (event === null || event.deletedAt !== null) throw notFound;
  const seriesItemId = textOf(event.properties[EVENT_SERIES_ID_PROPERTY_KEY]);
  if (seriesItemId === null) {
    return { event, seriesItemId: event.id, recurrenceId: null, recurring: isEventSeriesRow(event.properties) };
  }
  const recurrenceId = textOf(event.properties[EVENT_RECURRENCE_ID_PROPERTY_KEY]);
  if (recurrenceId === null) throw notFound;
  return { event, seriesItemId, recurrenceId, recurring: true };
}

interface ReadAttendance {
  attendance: EventAttendance;
  /** The account the Event's calendar belongs to and its addresses, when the Event is synced. */
  account: { accountItemId: string; ownAddresses: string[] } | null;
}

function emptyAttendance(recurring: boolean): ReadAttendance {
  return { attendance: { organizer: null, attendees: [], canRespond: false, recurring }, account: null };
}

/**
 * The Event's own snapshot, or for an occurrence without one (not yet at the provider) its series'. A snapshot that
 * does not read is treated as no attendance.
 */
async function readAttendance(
  client: PoolClient,
  ids: CalendarSyncIds,
  target: AttendanceTarget,
): Promise<ReadAttendance> {
  const stored =
    (await getEventRemoteState(client, target.event.id)) ??
    (target.recurrenceId === null ? null : await getEventRemoteState(client, target.seriesItemId));
  if (stored === null) return emptyAttendance(target.recurring);
  const snapshot = baseSnapshotSchema.safeParse(stored.baseSnapshot);
  if (!snapshot.success) return emptyAttendance(target.recurring);
  const accountItemId = await getAccountOfCalendar(client, ids, stored.calendarItemId);
  const account = accountItemId === null ? null : await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  const ownAddresses =
    account === null || accountItemId === null
      ? []
      : await accountOwnAddresses(client, accountItemId, account.properties);
  const own = new Set(ownAddresses);
  const isOwn = (email: string | null) => email !== null && own.has(normalizeEmailAddress(email));
  const person = (participant: RemoteParticipant): AttendancePerson => ({
    name: participant.name,
    email: participant.email,
    isSelf: isOwn(participant.email),
  });

  const { organizer: remoteOrganizer, attendees: remoteAttendees } = snapshot.data;
  const organizer = remoteOrganizer === null ? null : person(remoteOrganizer);
  const organizerAddress = organizer?.email == null ? null : normalizeEmailAddress(organizer.email);
  const attendees = remoteAttendees
    .filter((attendee) => attendee.email === null || normalizeEmailAddress(attendee.email) !== organizerAddress)
    .map((attendee) => ({ ...person(attendee), status: participationStatusOf(attendee.status) }));
  const calendar = await getItemById(client, ids.calendarsDatabaseId, stored.calendarItemId);
  const readOnly = calendar === null || calendar.properties.readOnly === true;
  const canRespond =
    organizer !== null && !organizer.isSelf && attendees.some((attendee) => attendee.isSelf) && !readOnly;
  return {
    attendance: { organizer, attendees, canRespond, recurring: target.recurring },
    account: accountItemId === null ? null : { accountItemId, ownAddresses },
  };
}

async function calendarSyncIds(client: PoolClient): Promise<CalendarSyncIds> {
  const ids = await resolveCalendarSyncIds(client);
  // A tenant without the calendar databases has no Event either.
  if (ids === null) throw new NotFoundError("Event not found");
  return ids;
}

/**
 * `GET /api/calendar/events/:id/attendance`, `:id` an Event id or a virtual occurrence id `<seriesId>@<date>`. An
 * Event outside an account calendar has an empty attendance; another tenant's Event answers like an unknown id.
 */
export function createEventAttendanceRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUser): Promise<CustomRouteResult<EventAttendance>> => {
    const rawId = ctx.params.id ?? "";
    const attendance = await withTransaction(pool, async (client) => {
      const ids = await calendarSyncIds(client);
      return (await readAttendance(client, ids, await resolveTarget(client, ids, rawId))).attendance;
    });
    return { status: 200, body: attendance };
  };
}

const respondBodySchema = z
  .object({ response: z.enum(["accepted", "tentative", "declined"]), onlyOccurrence: z.boolean().optional() })
  .strict();

/** The series' (or single Event's) provider version, as the invitation lookup reads it. */
async function seriesRemoteEvent(client: PoolClient, seriesItemId: string) {
  const stored = await getEventRemoteState(client, seriesItemId);
  const snapshot = stored === null ? null : baseSnapshotSchema.safeParse(stored.baseSnapshot);
  if (stored === null || snapshot === null || !snapshot.success) return null;
  const event: RemoteEvent = { remoteId: stored.remoteId, href: stored.href, etag: stored.etag, ...snapshot.data };
  return { event, calendarItemId: stored.calendarItemId };
}

/** The account's answer the provider shows for the meeting, so one changed elsewhere is sent again. */
function providerAnswer(event: RemoteEvent, ownAddresses: readonly string[]): ParticipationStatus | null {
  const own = new Set(ownAddresses);
  const attendee = event.attendees.find(
    (candidate) => candidate.email !== null && own.has(normalizeEmailAddress(candidate.email)),
  );
  return attendee === undefined ? null : participationStatusOf(attendee.status);
}

function cannotRespond(): ConflictError {
  return new ConflictError("The account cannot answer this Event", { field: "event" }, "conflict");
}

/**
 * `POST /api/calendar/events/:id/attendance/respond`. Finds or creates the series' invitation (see
 * `ensureSyncedInvitation`) and, for the whole meeting, answers it as `POST /api/calendar/invitations/:id/respond`
 * does; for one occurrence, queues the provider answer of that occurrence and leaves the invitation as it is.
 * 202 when an answer was queued, 200 when the meeting already held that answer.
 */
export function createRespondToEventAttendanceRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser): Promise<CustomRouteResult<{ queued: boolean }>> => {
    const rawId = ctx.params.id ?? "";
    const body = respondBodySchema.safeParse(ctx.body);
    if (!body.success) {
      const issue = body.error.issues[0];
      const field = issue?.code === "unrecognized_keys" ? issue.keys[0] : issue?.path[0];
      throw new ValidationError("The body must be { response, onlyOccurrence? }", {
        field: typeof field === "string" ? field : "body",
      });
    }
    const { response, onlyOccurrence = false } = body.data;
    const userId = ctx.identity.user.id;
    const queued = await withTransaction(pool, async (client) => {
      const ids = await calendarSyncIds(client);
      const target = await resolveTarget(client, ids, rawId);
      if (onlyOccurrence && target.recurrenceId === null) {
        throw new ValidationError("Only an occurrence of a series can be answered alone", { field: "onlyOccurrence" });
      }
      const { attendance, account } = await readAttendance(client, ids, target);
      const series = await seriesRemoteEvent(client, target.seriesItemId);
      if (!attendance.canRespond || account === null || series === null) throw cannotRespond();
      const invitation = await ensureSyncedInvitation(client, {
        accountItemId: account.accountItemId,
        ownAddresses: account.ownAddresses,
        restated: { eventItemId: target.seriesItemId, calendarItemId: series.calendarItemId, event: series.event },
      });
      if (invitation === null) throw cannotRespond();
      const now = new Date();
      if (!onlyOccurrence || target.recurrenceId === null) {
        const before = invitation.properties.status;
        const resend = providerAnswer(series.event, account.ownAddresses) !== response;
        const answered = await respondToInvitation(
          client,
          {
            invitationId: invitation.id,
            response,
            calendarId: undefined,
            userId,
            writer: { writerKind: "user" },
            resend,
          },
          now,
        );
        return resend || answered.properties.status !== before;
      }
      const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
      const locked = invitations === null ? null : await lockItemById(client, invitations.id, invitation.id);
      if (locked === null || locked.deletedAt !== null || locked.properties.status === "cancelled") {
        throw cannotRespond();
      }
      await enqueueCalendarInvitationRespond(client, {
        invitationId: invitation.id,
        response,
        respondedAt: now.toISOString(),
        recurrenceId: target.recurrenceId,
      });
      return true;
    });
    return { status: queued ? 202 : 200, body: { queued } };
  };
}
