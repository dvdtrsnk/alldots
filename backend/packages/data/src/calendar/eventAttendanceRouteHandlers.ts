// The attendance of an Event and the changes to it. A synced Event's attendance is read from its provider snapshot;
// the account answers it for the whole meeting or one occurrence, and invites or removes attendees through the
// provider (`calendarAttendeesChange`), which holds the organizer and the attendees: nothing here writes them as
// `people` edges. An Event outside an account calendar has the invitations of its `people` edges, sent by iMIP.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById, lockItemById } from "../chokePoint/itemsStore.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { getCalendarClock } from "../calendarTime.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { lookupPersonIdsByEmails, normalizeEmailAddress } from "../mail/personEmailIndexStore.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import type { ItemRow } from "../types.js";
import { listMemberValues } from "../personalValues/memberPropertyValuesStore.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { hasActivePersonalTenant, inPersonalTenantScopeOf } from "../tenancy/userTenants.js";
import { assertBoundEventWritable, getWritersBinding, takeSourceForWriter } from "./boundEventWriteGuard.js";
import { getActiveAnsweringBinding } from "./calendarBindingStore.js";
import { originalStartOf } from "./cancelledOccurrences.js";
import {
  getEventCalendarFacts,
  getMailFacts,
  type CalendarLock,
  type CalendarParticipant,
  type EventCalendarFacts,
} from "./eventCalendarFactsStore.js";
import { materializeEventOccurrence } from "./materializeEventOccurrence.js";
import { EVENT_SERIES_ID_PROPERTY_KEY, parseOccurrenceId } from "./eventOccurrenceId.js";
import { isEventSeriesRow, readSyncedEventSeries } from "./eventSeries.js";
import { readEventParticipants } from "./eventParticipantsRouteHandlers.js";
import { changeEventInvitees } from "./eventParticipantsWrites.js";
import { changeSharedEventInvitees } from "./sharedEventGuests.js";
import { respondToInvitation } from "./invitationRouteHandlers.js";
import { recurrenceDatesInZone } from "./recurrenceExpansion.js";
import { EVENT_RECURRENCE_ID_PROPERTY_KEY, formatLocalStart } from "./syncedEventFields.js";
import type { RemoteEvent } from "./sync/adapter.js";
import { attendeeRights } from "./sync/attendeeRights.js";
import type { SyncMode } from "../mail/mailAccountSyncStateStore.js";
import { storedEvent } from "./sync/boundEventCopy.js";
import { BOUND_EVENT_RESPONSE_PROPERTY_KEY } from "./sync/boundEventReplyHooks.js";
import {
  enqueueCalendarAttendeesChange,
  MAX_ATTENDEES_PER_CHANGE,
  type CalendarAttendeesChangePayload,
} from "./sync/attendeesChangeJob.js";
import { enqueueCalendarBoundAttendeesChange } from "./sync/boundAttendeesChangeJob.js";
import { readCalendarSyncAccount } from "./sync/calendarAccountSyncJob.js";
import { baseSnapshotSchema } from "./sync/calendarSyncSchemas.js";
import {
  getAccountOfCalendar,
  getBoundEventRemoteStateOfSpaceEvent,
  getEventAccountCalendar,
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
  /** The live People item that has this address, else `null`. */
  personId: string | null;
}

export interface EventAttendance {
  organizer: AttendancePerson | null;
  /** In the provider's order, without the organizer's own attendee entry. */
  attendees: Attendee[];
  canRespond: boolean;
  /** Whether the account may invite more people (see `attendeeRights`). */
  canInvite: boolean;
  /** Whether the account may remove attendees. */
  canRemove: boolean;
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
async function resolveTarget(
  client: PoolClient,
  ids: Pick<CalendarSyncIds, "eventsDatabaseId">,
  rawId: string,
): Promise<AttendanceTarget> {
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
  const series = await getItemById(client, ids.eventsDatabaseId, seriesItemId);
  const recurrenceId = originalStartOf(event.properties, series?.properties ?? {});
  if (recurrenceId === null) throw notFound;
  return { event, seriesItemId, recurrenceId, recurring: true };
}

interface ReadAttendance {
  attendance: EventAttendance;
  /** The account the Event's calendar belongs to, when the Event is in an account calendar. */
  account: { accountItemId: string; ownAddresses: string[] } | null;
  /** Whether the Event is in an account calendar, whose provider takes its attendee changes. */
  synced: boolean;
  /** Whether a guest's change is a guest's (the account does not organize). */
  asGuest: boolean;
}

function noAttendance(recurring: boolean, rights: { canInvite: boolean; synced: boolean }): ReadAttendance {
  return {
    attendance: {
      organizer: null,
      attendees: [],
      canRespond: false,
      canInvite: rights.canInvite,
      canRemove: false,
      recurring,
    },
    account: null,
    synced: rights.synced,
    asGuest: false,
  };
}

const LOCAL_STATUS = {
  pending: "needsAction",
  accepted: "accepted",
  tentative: "tentative",
  declined: "declined",
} as const;

/**
 * An Event outside an account calendar: its invited `people` edges, organized by the tenant's own person. The
 * tenant invites and removes through the mailbox path; it never answers its own Event.
 */
async function localAttendance(client: PoolClient, target: AttendanceTarget): Promise<ReadAttendance> {
  const participants = (await readEventParticipants(client, target.event.id)) ?? [];
  const invited = participants.filter((participant) => participant.invitation !== null);
  const organizerEdge = participants.find((participant) => participant.role === "organizer");
  const organizer =
    invited.length === 0 || organizerEdge === undefined
      ? null
      : { name: organizerEdge.name, email: null, isSelf: true };
  const attendees = invited.flatMap((participant) =>
    participant.invitation === null
      ? []
      : [
          {
            name: participant.name,
            email: participant.invitation.email,
            isSelf: false,
            status: LOCAL_STATUS[participant.invitation.status],
            personId: participant.personId,
          },
        ],
  );
  return {
    attendance: {
      organizer,
      attendees,
      canRespond: false,
      canInvite: true,
      canRemove: true,
      recurring: target.recurring,
    },
    account: null,
    synced: false,
    asGuest: false,
  };
}

/**
 * The Event's own snapshot, or for an occurrence without one (not yet at the provider) its series'. An Event in an
 * account calendar that is not at the provider yet is the account's own, so it may be invited to; a snapshot that does
 * not read is treated as no attendance.
 */
async function readAttendance(
  client: PoolClient,
  ids: CalendarSyncIds,
  target: AttendanceTarget,
): Promise<ReadAttendance> {
  const accountCalendar = await getEventAccountCalendar(client, ids, target.seriesItemId);
  if (accountCalendar === null) return localAttendance(client, target);
  const stored =
    (await getEventRemoteState(client, target.event.id)) ??
    (target.recurrenceId === null ? null : await getEventRemoteState(client, target.seriesItemId));
  if (stored === null) return noAttendance(target.recurring, { canInvite: !accountCalendar.readOnly, synced: true });
  const snapshot = baseSnapshotSchema.safeParse(stored.baseSnapshot);
  if (!snapshot.success) return noAttendance(target.recurring, { canInvite: false, synced: true });
  const accountItemId = await getAccountOfCalendar(client, ids, stored.calendarItemId);
  const account = accountItemId === null ? null : await readCalendarSyncAccount(client, ids, accountItemId);
  const accountRow = accountItemId === null ? null : await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  const ownAddresses =
    accountRow === null || accountItemId === null
      ? []
      : await accountOwnAddresses(client, accountItemId, accountRow.properties);
  const { organizer, attendees } = await listedAttendance(client, snapshot.data, ownAddresses);
  const calendar = await getItemById(client, ids.calendarsDatabaseId, stored.calendarItemId);
  const readOnly = calendar === null || calendar.properties.readOnly === true;
  const canRespond =
    organizer !== null && !organizer.isSelf && attendees.some((attendee) => attendee.isSelf) && !readOnly;
  const rights =
    account === null
      ? { asGuest: true, canInvite: false, canRemove: false }
      : attendeeRights({ ...snapshot.data, ownAddresses, syncMode: account.syncMode, readOnly });
  return {
    attendance: {
      organizer,
      attendees,
      canRespond,
      canInvite: rights.canInvite,
      canRemove: rights.canRemove,
      recurring: target.recurring,
    },
    account: accountItemId === null ? null : { accountItemId, ownAddresses },
    synced: true,
    asGuest: rights.asGuest,
  };
}

/** The organizer and the attendees as a reader sees them: the organizer's own entry is left out of the list. */
async function listedAttendance(
  client: PoolClient,
  meeting: Pick<EventCalendarFacts, "organizer" | "attendees">,
  ownAddresses: readonly string[],
): Promise<Pick<EventAttendance, "organizer" | "attendees">> {
  const own = new Set(ownAddresses);
  const isOwn = (email: string | null) => email !== null && own.has(normalizeEmailAddress(email));
  const person = (participant: CalendarParticipant): AttendancePerson => ({
    name: participant.name,
    email: participant.email,
    isSelf: isOwn(participant.email),
  });

  const organizer = meeting.organizer === null ? null : person(meeting.organizer);
  const organizerAddress = organizer?.email == null ? null : normalizeEmailAddress(organizer.email);
  const listed = meeting.attendees.filter(
    (attendee) => attendee.email === null || normalizeEmailAddress(attendee.email) !== organizerAddress,
  );
  const people = await lookupPersonIdsByEmails(
    client,
    listed.flatMap((attendee) => (attendee.email === null ? [] : [attendee.email])),
  );
  return {
    organizer,
    attendees: listed.map((attendee) => ({
      ...person(attendee),
      status: participationStatusOf(attendee.status),
      personId: attendee.email === null ? null : (people.get(normalizeEmailAddress(attendee.email)) ?? null),
    })),
  };
}

/** A member's own copy of a space meeting, read in the member's personal tenant. */
interface OwnCopy {
  meeting: Pick<RemoteEvent, "organizer" | "attendees" | "guestsCanInviteOthers">;
  ownAddresses: string[];
  readOnly: boolean;
  /** `null` when the account's sync cannot be read. */
  syncMode: SyncMode | null;
}

/** `null` when the member's account has no copy, or one it cannot be read from. */
async function readOwnCopy(
  client: PoolClient,
  spaceId: string,
  target: AttendanceTarget,
  calendarItemId: string,
): Promise<OwnCopy | null> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) return null;
  const stored =
    (await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, target.event.id, calendarItemId)) ??
    (await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, target.seriesItemId, calendarItemId));
  const [version] = stored === null ? [] : storedEvent(stored);
  if (stored === null || version === undefined) return null;
  const accountItemId = await getAccountOfCalendar(client, ids, stored.calendarItemId);
  const account = accountItemId === null ? null : await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  if (account === null) return null;
  const calendar = await getItemById(client, ids.calendarsDatabaseId, stored.calendarItemId);
  return {
    meeting: version,
    ownAddresses: await accountOwnAddresses(client, account.id, account.properties),
    readOnly: calendar === null || calendar.properties.readOnly === true,
    syncMode: (await readCalendarSyncAccount(client, ids, account.id))?.syncMode ?? null,
  };
}

function providerAttends(meeting: Pick<RemoteEvent, "attendees">, ownAddresses: readonly string[]): boolean {
  const own = new Set(ownAddresses);
  return meeting.attendees.some(
    (attendee) => attendee.email !== null && own.has(normalizeEmailAddress(attendee.email)),
  );
}

/** What a member of a space reads of a meeting a calendar decides about, and what their own copy lets them answer. */
interface SpaceAttendance {
  attendance: EventAttendance;
  /** The member's own copy, when they can answer through it. */
  answering: OwnCopy | null;
  /** Why the Event's calendar fields are locked. */
  lock: CalendarLock | null;
  /** The series master or single Event, and the user whose mailbox invited its guests, `null` for any other. */
  eventId: string;
  inviter: string | null;
  /** The binding through which the member may change the Event, `null` when they have none. */
  writerBindingId: string | null;
}

/**
 * The attendance of a space Event: read through the member's own copy when their account attends it, else from what
 * the source's calendar last gave (`event_calendar_facts`), with nothing to answer; empty when neither says anything.
 * A member invites and removes through `getWritersBinding` when the account of that copy lets them (`attendeeRights`),
 * the inviter of a meeting invited by mail while they may write. `null` outside a space.
 */
async function readSpaceAttendance(pool: Pool, rawId: string, userId: string): Promise<SpaceAttendance | null> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant" || scope.member === undefined) return null;
  const spaceId = scope.tenantId;
  const found = await withTransaction(pool, async (client) => {
    const target = await resolveTarget(client, await eventsOf(client), rawId);
    const inviter = (await getMailFacts(client, target.seriesItemId)).invitedBy;
    return {
      target,
      facts: await getEventCalendarFacts(client, spaceId, target.seriesItemId),
      inviter,
      binding: await getActiveAnsweringBinding(client, spaceId, target.seriesItemId, userId),
      writer: inviter === null ? await getWritersBinding(client, spaceId, target.seriesItemId, userId) : null,
    };
  });
  const { target, facts, inviter, binding, writer } = found;
  const [copy, writerCopy] =
    (binding !== null || writer !== null) && (await hasActivePersonalTenant(pool, userId))
      ? await inPersonalTenantScopeOf(pool, userId, () =>
          withTransaction(pool, async (client) => [
            binding === null ? null : await readOwnCopy(client, spaceId, target, binding.calendarItemId),
            writer === null ? null : await readOwnCopy(client, spaceId, target, writer.calendarItemId),
          ]),
        )
      : [null, null];
  const rights =
    writerCopy === null || writerCopy.syncMode === null
      ? null
      : attendeeRights({
          ...writerCopy.meeting,
          ownAddresses: writerCopy.ownAddresses,
          readOnly: writerCopy.readOnly,
          syncMode: writerCopy.syncMode,
        });
  // A copy whose account is no attendee says nothing of the reader: they read what every member reads.
  const own = copy !== null && providerAttends(copy.meeting, copy.ownAddresses) ? copy : null;
  const meeting = own?.meeting ?? facts ?? { organizer: null, attendees: [] };
  const listed = await withTransaction(pool, (client) => listedAttendance(client, meeting, own?.ownAddresses ?? []));
  const canRespond = own !== null && listed.organizer !== null && !listed.organizer.isSelf && !own.readOnly;
  // Only the inviter changes the guests, while they may write in the space.
  const invites = inviter === userId && scope.member.role !== "viewer";
  return {
    attendance: {
      ...listed,
      canRespond,
      canInvite: invites || rights?.canInvite === true,
      canRemove: invites || rights?.canRemove === true,
      recurring: target.recurring,
    },
    answering: canRespond ? own : null,
    lock: facts?.lock ?? null,
    eventId: target.seriesItemId,
    inviter,
    writerBindingId: writer?.id ?? null,
  };
}

/**
 * Stores the member's `response` on the space Event, which queues the sending of it through the member's own account
 * (`boundEventReplyHooks.ts`); an occurrence answered alone gets its item first. `false` when nothing changes: the
 * member's value and their copy at the provider already hold that answer.
 */
async function answerInSpace(
  pool: Pool,
  rawId: string,
  userId: string,
  answering: OwnCopy,
  response: z.infer<typeof respondBodySchema>["response"],
  onlyOccurrence: boolean,
): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const target = await resolveTarget(client, await eventsOf(client), rawId);
    if (onlyOccurrence && target.recurrenceId === null) {
      throw new ValidationError("Only an occurrence of a series can be answered alone", { field: "onlyOccurrence" });
    }
    let itemId = target.seriesItemId;
    if (onlyOccurrence) {
      const occurrence = parseOccurrenceId(rawId);
      itemId =
        occurrence === null || target.event.id !== target.seriesItemId
          ? target.event.id
          : (
              await materializeEventOccurrence(client, {
                seriesId: occurrence.seriesId,
                occurrenceDate: occurrence.occurrenceDate,
                options: { writer: { writerKind: "user" }, actingUserId: userId, humanWriterUserId: userId },
              })
            ).item.id;
    }
    const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
    const property =
      events === null ? null : await getPropertyByKey(client, events.id, BOUND_EVENT_RESPONSE_PROPERTY_KEY);
    const [stored] = property === null ? [] : await listMemberValues(client, userId, [itemId], [property.id]);
    if (stored?.value === response && providerAnswer(answering.meeting, answering.ownAddresses) === response) {
      return false;
    }
    await setPersonalValuesWithClient(
      client,
      { itemId, values: { [BOUND_EVENT_RESPONSE_PROPERTY_KEY]: response } },
      { writer: { writerKind: "user" }, actingUserId: userId, humanWriterUserId: userId },
    );
    return true;
  });
}

/** A space has no account calendars, so what is read there needs the Events database alone. */
async function eventsOf(client: PoolClient): Promise<Pick<CalendarSyncIds, "eventsDatabaseId">> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) throw new NotFoundError("Event not found");
  return { eventsDatabaseId: events.id };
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
    const attendance =
      (await readSpaceAttendance(pool, rawId, ctx.identity.user.id))?.attendance ??
      (await withTransaction(pool, async (client) => {
        const ids = await calendarSyncIds(client);
        return (await readAttendance(client, ids, await resolveTarget(client, ids, rawId))).attendance;
      }));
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
function providerAnswer(
  event: Pick<RemoteEvent, "attendees">,
  ownAddresses: readonly string[],
): ParticipationStatus | null {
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
    const inSpace = await readSpaceAttendance(pool, rawId, userId);
    if (inSpace !== null) {
      if (inSpace.answering === null) throw cannotRespond();
      const queued = await answerInSpace(pool, rawId, userId, inSpace.answering, response, onlyOccurrence);
      return { status: queued ? 202 : 200, body: { queued } };
    }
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

const inviteeAddressSchema = z.email().max(320);

const inviteesBodySchema = z
  .object({
    add: z
      .array(
        z
          .object({
            email: inviteeAddressSchema,
            name: z.string().trim().min(1).max(200).optional(),
            personId: z.uuid().optional(),
          })
          .strict(),
      )
      .max(MAX_ATTENDEES_PER_CHANGE)
      .optional(),
    remove: z.array(inviteeAddressSchema).max(MAX_ATTENDEES_PER_CHANGE).optional(),
    onlyOccurrence: z.boolean().optional(),
    mailboxId: z.uuid().optional(),
  })
  .strict();

function cannotChangeAttendees(): ConflictError {
  return new ConflictError(
    "The account cannot make this change to the Event's attendees",
    { field: "event" },
    "conflict",
  );
}

type AttendeeChangeRequest = Pick<CalendarAttendeesChangePayload, "add" | "remove">;

/**
 * Queues a member's change of the guests of a space Event that no mailbox invited to, through their own calendar. The
 * transaction takes the locks of a write of the Event and makes their binding the source first; a refusal rolls it back.
 */
async function queueBoundAttendeesChange(
  pool: Pool,
  rawId: string,
  userId: string,
  inSpace: SpaceAttendance,
  { add, remove }: AttendeeChangeRequest,
  onlyOccurrence: boolean,
): Promise<void> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("A space's guests are changed in the space's scope");
  const spaceId = scope.tenantId;
  const { canInvite, canRemove } = inSpace.attendance;
  const allowed = (add.length === 0 || canInvite) && (remove.length === 0 || canRemove);
  await withTransaction(pool, async (client) => {
    const target = await resolveTarget(client, await eventsOf(client), rawId);
    const eventId = target.seriesItemId;
    const writer = allowed ? await getWritersBinding(client, spaceId, eventId, userId, { lock: true }) : null;
    // The rights were read for one binding, outside this transaction.
    if (writer === null || writer.id !== inSpace.writerBindingId) {
      // A lock whose rule refuses the reader says why; everything else is a conflict.
      if ((await getEventCalendarFacts(client, spaceId, eventId))?.lock != null) {
        await assertBoundEventWritable(client, eventId, "user");
      }
      throw cannotChangeAttendees();
    }
    if (onlyOccurrence && target.recurrenceId === null) {
      throw new ValidationError("Only an occurrence of a series can be changed alone", { field: "onlyOccurrence" });
    }
    await takeSourceForWriter(client, spaceId, eventId, writer.id);
    await enqueueCalendarBoundAttendeesChange(client, {
      eventItemId: eventId,
      userId,
      bindingId: writer.id,
      add,
      remove,
      ...(onlyOccurrence && target.recurrenceId !== null ? { recurrenceId: target.recurrenceId } : {}),
    });
  });
}

/**
 * `POST /api/calendar/events/:id/attendance/invitees`. An Event in an account calendar queues the change to its
 * provider (`calendarAttendeesChange`) for the series or single Event, or with `onlyOccurrence` for the occurrence
 * the id names, and answers 202; an add needs `canInvite` and a remove `canRemove` (409 otherwise). A space Event
 * that no mailbox invited to queues `calendarBoundAttendeesChange` the same way, through the member's own calendar. An
 * Event outside an account calendar invites the named people from a mailbox and withdraws invitations
 * (`changeEventInvitees`) and answers 200.
 */
export function createChangeEventInviteesRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser): Promise<CustomRouteResult<{ queued: boolean }>> => {
    const rawId = ctx.params.id ?? "";
    const body = inviteesBodySchema.safeParse(ctx.body);
    if (!body.success) {
      const issue = body.error.issues[0];
      const field = issue?.code === "unrecognized_keys" ? issue.keys[0] : issue?.path[0];
      throw new ValidationError("The body must be { add?, remove?, onlyOccurrence?, mailboxId? }", {
        field: typeof field === "string" ? field : "body",
      });
    }
    const add = body.data.add ?? [];
    const remove = [...new Set((body.data.remove ?? []).map(normalizeEmailAddress))];
    const onlyOccurrence = body.data.onlyOccurrence ?? false;
    if (add.length === 0 && remove.length === 0) {
      throw new ValidationError("A change names at least one address to add or remove", { field: "add" });
    }
    const userId = ctx.identity.user.id;
    const changes = {
      add: add.map((invitee) => ({ email: normalizeEmailAddress(invitee.email), name: invitee.name ?? null })),
      remove,
    };
    const inSpace = await readSpaceAttendance(pool, rawId, userId);
    if (inSpace !== null && inSpace.inviter === userId) {
      if (onlyOccurrence) {
        throw new ValidationError("An Event outside an account calendar changes for all its occurrences", {
          field: "onlyOccurrence",
        });
      }
      await changeSharedEventInvitees(pool, {
        eventId: inSpace.eventId,
        add: add.map((invitee) => {
          if (invitee.personId === undefined) {
            throw new ValidationError("An Event outside an account calendar invites people of the People database", {
              field: "add",
              reason: "personRequired",
            });
          }
          return { personId: invitee.personId, email: invitee.email };
        }),
        remove,
        ...(body.data.mailboxId === undefined ? {} : { mailboxId: body.data.mailboxId }),
        actingUserId: userId,
      });
      return { status: 200, body: { queued: false } };
    }
    if (inSpace !== null && inSpace.inviter === null) {
      await queueBoundAttendeesChange(pool, rawId, userId, inSpace, changes, onlyOccurrence);
      return { status: 202, body: { queued: true } };
    }
    // Only the inviter changes the guests of a meeting invited by mail.
    if (inSpace !== null) {
      if (inSpace.lock !== null) {
        await withTransaction(pool, async (client) => {
          const target = await resolveTarget(client, await eventsOf(client), rawId);
          await assertBoundEventWritable(client, target.seriesItemId, "user");
        });
      }
      throw cannotChangeAttendees();
    }
    const queued = await withTransaction(pool, async (client) => {
      const ids = await calendarSyncIds(client);
      const target = await resolveTarget(client, ids, rawId);
      if (onlyOccurrence && target.recurrenceId === null) {
        throw new ValidationError("Only an occurrence of a series can be changed alone", { field: "onlyOccurrence" });
      }
      const read = await readAttendance(client, ids, target);
      if (!read.synced) {
        if (onlyOccurrence) {
          throw new ValidationError("An Event outside an account calendar changes for all its occurrences", {
            field: "onlyOccurrence",
          });
        }
        const people = add.map((invitee) => {
          if (invitee.personId === undefined) {
            throw new ValidationError("An Event outside an account calendar invites people of the People database", {
              field: "add",
              reason: "personRequired",
            });
          }
          return { personId: invitee.personId, email: invitee.email };
        });
        await changeEventInvitees(client, {
          eventId: target.seriesItemId,
          add: people,
          remove,
          ...(body.data.mailboxId === undefined ? {} : { mailboxId: body.data.mailboxId }),
          actingUserId: userId,
        });
        return false;
      }
      const { canInvite, canRemove } = read.attendance;
      if ((add.length > 0 && !canInvite) || (remove.length > 0 && !canRemove)) throw cannotChangeAttendees();
      await enqueueCalendarAttendeesChange(client, {
        eventItemId: target.seriesItemId,
        ...changes,
        ...(onlyOccurrence && target.recurrenceId !== null ? { recurrenceId: target.recurrenceId } : {}),
      });
      return true;
    });
    return { status: queued ? 202 : 200, body: { queued } };
  };
}
