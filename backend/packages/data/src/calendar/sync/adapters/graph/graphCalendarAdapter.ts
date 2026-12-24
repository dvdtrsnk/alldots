// The calendar sync adapter of Microsoft accounts (`graph_api`), over Microsoft Graph's calendar API.
//
// Fetches use `calendarView/delta` over the sync window. That view lists single Events and the occurrences and
// exceptions of series, never the series masters, so each series seen in a round is read by id with its instances:
// the master carries the RRULE, a rule occurrence that has no instance (deleted) or a cancelled one becomes an
// exception date, and each modified occurrence (`exception`) becomes an override with its `recurrenceId`.
//
// The cursor stores the round's `deltaLink` with the window it was made for. A new day's window, an expired link
// (410 `syncStateNotFound`) and an incremental round reporting removals start a full round: a removal names only an
// instance's id, which says neither which series lost an occurrence nor whether a whole series went.
import type { Pool } from "pg";
import { z } from "zod";
import { refreshAndPersistAccessToken } from "../../../../mail/mailOAuthAccess.js";
import { MICROSOFT_TOKEN_URL } from "../../../../mail/oauthTokenExchange.js";
import { logger } from "../../../logger.js";
import { parseRecurrenceRule, recurrenceDatesInZone, shiftDays } from "../../../recurrenceExpansion.js";
import {
  CalendarSyncEventConflictError,
  CalendarSyncProviderError,
  reportedIcalUid,
  type AttendeeChange,
  type CalendarChanges,
  type CalendarSyncAdapter,
  type CalendarSyncAdapterFactory,
  type CalendarSyncCursor,
  type CalendarSyncWindow,
  type InvitationResponse,
  type InvitedAttendee,
  type PutRemoteEventInput,
  type PutRemoteEventResult,
  type RemoteCalendar,
  type RemoteEvent,
  type RemoteEventRef,
  type SeriesOccurrence,
} from "../../adapter.js";
import { GRAPH_API_ROOT, GraphCalendarHttp, type GraphRequest } from "./graphCalendarHttp.js";
import {
  GraphEventUnreadableError,
  graphEventBodyOf,
  graphEventPatchOf,
  graphEventSchema,
  graphTransactionIdOf,
  localStartOf,
  originalStartOf,
  parseGraphEvent,
  remoteEventOf,
  rruleOfGraphMaster,
  seriesStartOf,
  zoneOfGraphEvent,
  type GraphEvent,
} from "./graphEventMapping.js";
import { GraphCalendarWriteUnsupportedError } from "./graphRecurrence.js";

/** An event's attendees as Microsoft gives them, every field kept, since a written list replaces Microsoft's. */
const graphAttendeeListSchema = z.object({
  "@odata.etag": z.string().nullish(),
  attendees: z
    .array(z.looseObject({ emailAddress: z.looseObject({ address: z.string().nullish() }).nullish() }))
    .default([]),
});

function graphRecipient(invited: InvitedAttendee) {
  return { emailAddress: { address: invited.email, ...(invited.name === null ? {} : { name: invited.name }) } };
}

/** Pages and items of one paged listing; more is refused as `invalidResponse`. */
const MAX_PAGES = 2_000;
const MAX_ITEMS_PER_FETCH = 100_000;
/** The sync's apply refuses a longer cursor; a longer `deltaLink` is dropped and the next pass fetches in full. */
const MAX_CURSOR_LENGTH = 2048;
const PAGE_SIZE = 100;
/** Counts as expired this long before the token's stated expiry. */
const ACCESS_TOKEN_EXPIRY_MARGIN_MS = 60_000;
/** The `credential_access_log` purpose of this adapter's token refreshes, as the sync job's own decrypt names it. */
const CALENDAR_SYNC_PURPOSE = "calendar_sync";

const CALENDAR_COLORS: Readonly<Record<string, string>> = {
  lightBlue: "#5B9BD5",
  lightGreen: "#70AD47",
  lightOrange: "#ED7D31",
  lightGray: "#A5A5A5",
  lightYellow: "#FFC000",
  lightTeal: "#4BACC6",
  lightPink: "#E86BA8",
  lightBrown: "#A5694F",
  lightRed: "#E84C4C",
};

const pageSchema = z.object({
  value: z.array(z.unknown()).max(1_000),
  "@odata.nextLink": z.string().nullish(),
  "@odata.deltaLink": z.string().nullish(),
});

const calendarSchema = z.object({
  id: z.string().min(1).max(MAX_CURSOR_LENGTH),
  name: z.string().nullish(),
  color: z.string().nullish(),
  hexColor: z.string().nullish(),
  canEdit: z.boolean().nullish(),
  canViewPrivateItems: z.boolean().nullish(),
});

const privateItemsSchema = z.object({ canViewPrivateItems: z.boolean().nullish() });

const cursorSchema = z.strictObject({
  v: z.literal(1),
  start: z.string(),
  end: z.string(),
  deltaLink: z.string(),
});

function invalidResponse(): CalendarSyncProviderError {
  return new CalendarSyncProviderError("invalidResponse", "Microsoft Graph sent an unusable calendar response");
}

function parseOrInvalid<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalidResponse();
  return parsed.data;
}

function colorOf(calendar: z.infer<typeof calendarSchema>): string | null {
  if (calendar.hexColor && /^#[0-9A-Fa-f]{6}$/.test(calendar.hexColor)) return calendar.hexColor.toUpperCase();
  return (calendar.color && CALENDAR_COLORS[calendar.color]) ?? null;
}

/** The window's days in UTC, a day wider on each side so no tenant zone loses an Event at the edges. */
function windowRange(window: CalendarSyncWindow): string {
  const start = `${shiftDays(window.start, -1)}T00:00:00Z`;
  const end = `${shiftDays(window.end, 2)}T00:00:00Z`;
  return `startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}`;
}

const GRAPH_ANSWER_ACTIONS: Readonly<Record<InvitationResponse, string>> = {
  accepted: "accept",
  tentative: "tentativelyAccept",
  declined: "decline",
};

function eventPath(id: string): string {
  return `${GRAPH_API_ROOT}/me/events/${encodeURIComponent(id)}`;
}

/** What one delta round reported. */
interface DeltaRound {
  singles: GraphEvent[];
  /** Series seen through an occurrence or exception, or listed as a master. */
  seriesIds: Set<string>;
  /** Single Events that are cancelled. */
  cancelledIds: Set<string>;
  removedIds: Set<string>;
  deltaLink: string;
  /** Entries left out because they could not be read. */
  unreadable: number;
}

/** What a fetch reads: its days, the ids of the stored overrides, and whether private Events come without details. */
interface FetchScope {
  window: CalendarSyncWindow;
  known: ReadonlySet<string>;
  hidesPrivate: boolean;
}

/** A series as its master and instances describe it. */
interface SeriesChanges {
  upserts: RemoteEvent[];
  /** Ids to drop: cancelled overrides, or the master when it is gone or cancelled. */
  deletions: string[];
}

export interface GraphCalendarAdapterOptions {
  getAccessToken: () => Promise<string>;
  /** The tenant's zone: an Event without its own is written in it, and it names Windows zones it agrees with. */
  tenantTimeZone: string;
  fetchImpl?: typeof fetch;
}

export class GraphCalendarAdapter implements CalendarSyncAdapter {
  private readonly http: GraphCalendarHttp;
  private readonly tenantTimeZone: string;

  constructor(options: GraphCalendarAdapterOptions) {
    this.http = new GraphCalendarHttp(options.getAccessToken, options.fetchImpl ?? fetch);
    this.tenantTimeZone = options.tenantTimeZone;
  }

  async listCalendars(signal: AbortSignal): Promise<RemoteCalendar[]> {
    const calendars: RemoteCalendar[] = [];
    await this.eachPage(
      `${GRAPH_API_ROOT}/me/calendars?$top=${PAGE_SIZE}&$select=id,name,color,hexColor,canEdit,canViewPrivateItems`,
      signal,
      { forbiddenMeansConsent: true },
      (item) => {
        const calendar = parseOrInvalid(calendarSchema, item);
        calendars.push({
          remoteId: calendar.id,
          url: null,
          name: calendar.name?.trim() || null,
          color: colorOf(calendar),
          readOnly: calendar.canEdit !== true,
          ctag: null,
          ...(calendar.canViewPrivateItems == null ? {} : { canViewPrivateItems: calendar.canViewPrivateItems }),
        });
      },
    );
    return calendars;
  }

  async fetchChanges(
    calendar: RemoteCalendar,
    syncState: CalendarSyncCursor | null,
    options: { window: CalendarSyncWindow; signal: AbortSignal; known?: readonly RemoteEventRef[] },
  ): Promise<CalendarChanges> {
    const { window, signal } = options;
    const scope: FetchScope = {
      window,
      known: new Set((options.known ?? []).map((ref) => ref.remoteId)),
      hidesPrivate: calendar.canViewPrivateItems === false,
    };
    const stored = this.storedCursor(syncState);
    if (stored !== null && stored.start === window.start && stored.end === window.end) {
      const round = await this.deltaRound(stored.deltaLink, signal);
      if (round !== null && round.removedIds.size === 0) return this.incrementalChanges(round, scope, signal);
    }
    const initial = `${GRAPH_API_ROOT}/me/calendars/${encodeURIComponent(calendar.remoteId)}/calendarView/delta?${windowRange(window)}`;
    const round = await this.deltaRound(initial, signal);
    // A new round has no sync state that could have expired.
    if (round === null) throw new CalendarSyncProviderError("providerUnavailable");
    return this.fullChanges(round, scope, signal);
  }

  async putEvent(
    calendar: RemoteCalendar,
    event: PutRemoteEventInput,
    signal: AbortSignal,
  ): Promise<PutRemoteEventResult> {
    const { ref, fields } = event;
    const body =
      event.base === undefined
        ? graphEventBodyOf(fields, this.tenantTimeZone)
        : graphEventPatchOf(fields, event.base, this.tenantTimeZone);
    if (ref !== null && Object.keys(body).length === 0) return ref;
    let saved: GraphEvent;
    if (ref !== null) {
      const response = await this.http.send(
        {
          method: "PATCH",
          url: eventPath(ref.remoteId),
          body,
          ...(ref.etag !== null ? { headers: { "If-Match": ref.etag } } : {}),
          tolerate: [404, 410],
        },
        signal,
      );
      // Deleted at Microsoft since the last sync: the caller reads it again and lets the deletion win.
      if (response.status === 404 || response.status === 410) {
        throw new CalendarSyncEventConflictError("The Event is gone at Microsoft since it was last synced");
      }
      saved = parseGraphEvent(response.json);
    } else if (fields.recurrenceId !== null) {
      // Microsoft makes an override by changing the occurrence the series has at that start.
      if (!event.seriesRef) {
        throw new GraphCalendarWriteUnsupportedError(
          "A new override is made by changing its occurrence at Microsoft, which needs its series",
        );
      }
      const occurrence = await this.occurrenceAt(event.seriesRef.remoteId, fields.recurrenceId, signal);
      // The caller knows no change of the day, so the write would replace one made at Microsoft.
      if (occurrence.type === "exception") {
        throw new CalendarSyncEventConflictError("The occurrence was changed at Microsoft since it was last synced");
      }
      const response = await this.http.send(
        {
          method: "PATCH",
          url: eventPath(occurrence.id),
          body,
          ...(occurrence["@odata.etag"] ? { headers: { "If-Match": occurrence["@odata.etag"] } } : {}),
        },
        signal,
      );
      saved = parseGraphEvent(response.json);
    } else {
      const response = await this.http.send(
        {
          method: "POST",
          url: `${GRAPH_API_ROOT}/me/calendars/${encodeURIComponent(calendar.remoteId)}/events`,
          body: { ...body, transactionId: graphTransactionIdOf(calendar.remoteId, event.createKey ?? null, fields) },
        },
        signal,
      );
      saved = parseOrInvalid(graphEventSchema, response.json);
    }
    if (fields.recurrenceRule !== null && fields.exceptionDates !== null && fields.exceptionDates.length > 0) {
      // Deleting an occurrence changes the master's etag, so the master is read again for the one to return.
      if (await this.deleteExcludedOccurrences(saved, fields.exceptionDates, signal)) {
        const reread = await this.http.send({ method: "GET", url: eventPath(saved.id) }, signal);
        saved = parseGraphEvent(reread.json);
      }
    }
    return {
      remoteId: saved.id,
      href: null,
      etag: saved["@odata.etag"] ?? null,
      icalUid: reportedIcalUid(saved.iCalUId),
    };
  }

  /**
   * A cancelled Event, or one Microsoft no longer has, is `null`. A series is read with its instances in `window`; an
   * exception, or a stored one that is a plain occurrence again, is read by its id, whatever its day.
   */
  async getEvent(
    calendar: RemoteCalendar,
    ref: RemoteEventRef,
    options: { window: CalendarSyncWindow; signal: AbortSignal },
  ): Promise<RemoteEvent | null> {
    const { window, signal } = options;
    let event = await this.liveEvent(ref.remoteId, signal);
    if (event === null) return null;
    let hidesPrivate = calendar.canViewPrivateItems === false;
    if (event.sensitivity === "private" && calendar.canViewPrivateItems === undefined) {
      hidesPrivate = await this.hidesPrivateItems(calendar, signal);
      // Read again after the right to see it, which may have been given since: the first read then has no details.
      if (!hidesPrivate) event = await this.liveEvent(ref.remoteId, signal);
      if (event === null) return null;
    }
    if (event.type === "seriesMaster") {
      const series = await this.seriesChanges(event.id, { window, known: new Set(), hidesPrivate }, signal);
      return series.upserts.find((upsert) => upsert.remoteId === event.id) ?? null;
    }
    if (event.type === "exception" || event.type === "occurrence") {
      if (!event.seriesMasterId) throw new GraphEventUnreadableError();
      const master = await this.liveMaster(event.seriesMasterId, signal);
      if (master === null) return null;
      const original = originalStartOf(event);
      if (original === null) throw new GraphEventUnreadableError();
      const zone = zoneOfGraphEvent(master, this.tenantTimeZone);
      return remoteEventOf(event, {
        seriesRemoteId: event.seriesMasterId,
        zone,
        recurrenceRule: null,
        exceptionDates: null,
        recurrenceId: localStartOf(original, zone, master.isAllDay === true),
        hidesPrivate,
      });
    }
    return remoteEventOf(event, {
      seriesRemoteId: null,
      zone: zoneOfGraphEvent(event, this.tenantTimeZone),
      recurrenceRule: null,
      exceptionDates: null,
      recurrenceId: null,
      hidesPrivate,
    });
  }

  /** `null` for an Event that is cancelled or that Microsoft no longer has. */
  private async liveEvent(id: string, signal: AbortSignal): Promise<GraphEvent | null> {
    const response = await this.http.send({ method: "GET", url: eventPath(id), tolerate: [404] }, signal);
    if (response.status === 404) return null;
    const event = parseGraphEvent(response.json);
    return event.isCancelled ? null : event;
  }

  /** Whether the calendar shows the account its private Events without their details. */
  private async hidesPrivateItems(calendar: RemoteCalendar, signal: AbortSignal): Promise<boolean> {
    const { json } = await this.http.send(
      {
        method: "GET",
        url: `${GRAPH_API_ROOT}/me/calendars/${encodeURIComponent(calendar.remoteId)}?$select=id,canViewPrivateItems`,
      },
      signal,
    );
    return parseOrInvalid(privateItemsSchema, json).canViewPrivateItems === false;
  }

  /**
   * Microsoft's own answer actions, with `sendResponse` so the organizer gets the answer; an `occurrence` is answered
   * on the series' occurrence at its original start.
   */
  async respondToInvitation(
    _calendar: RemoteCalendar,
    ref: RemoteEventRef,
    answer: { response: InvitationResponse; attendeeEmails: readonly string[]; occurrence?: SeriesOccurrence },
    signal: AbortSignal,
  ): Promise<"answered" | "gone"> {
    const eventId =
      answer.occurrence === undefined
        ? ref.remoteId
        : (await this.occurrenceAt(ref.remoteId, answer.occurrence.recurrenceId, signal)).id;
    const response = await this.http.send(
      {
        method: "POST",
        url: `${eventPath(eventId)}/${GRAPH_ANSWER_ACTIONS[answer.response]}`,
        body: { sendResponse: true },
        tolerate: [404],
      },
      signal,
    );
    return response.status === 404 ? "gone" : "answered";
  }

  /**
   * The organizer patches the merged `attendees` (every attendee as Microsoft gave it, since a written list replaces
   * Microsoft's) and Exchange invites the added and cancels the removed. A guest only adds, through `forward`, which
   * sends the meeting to the added addresses and tells the organizer. An `occurrence` changes the series' occurrence
   * at its original start.
   */
  async changeAttendees(
    _calendar: RemoteCalendar,
    ref: RemoteEventRef,
    change: AttendeeChange,
    signal: AbortSignal,
  ): Promise<"changed" | "gone"> {
    const eventId =
      change.occurrence === undefined
        ? ref.remoteId
        : (await this.occurrenceAt(ref.remoteId, change.occurrence.recurrenceId, signal)).id;
    if (change.asGuest) {
      if (change.remove.length > 0) {
        throw new GraphCalendarWriteUnsupportedError("A guest cannot remove attendees of a Microsoft event");
      }
      if (change.add.length === 0) return "changed";
      const forwarded = await this.http.send(
        {
          method: "POST",
          url: `${eventPath(eventId)}/forward`,
          body: { toRecipients: change.add.map(graphRecipient) },
          tolerate: [404],
        },
        signal,
      );
      return forwarded.status === 404 ? "gone" : "changed";
    }
    const read = await this.http.send(
      { method: "GET", url: `${eventPath(eventId)}?$select=attendees`, tolerate: [404] },
      signal,
    );
    if (read.status === 404) return "gone";
    const event = parseOrInvalid(graphAttendeeListSchema, read.json);
    const removed = new Set(change.remove.map((email) => email.toLowerCase()));
    const kept = event.attendees.filter((attendee) => {
      const email = attendee.emailAddress?.address;
      return email == null || !removed.has(email.toLowerCase());
    });
    const present = new Set(kept.flatMap((attendee) => attendee.emailAddress?.address?.toLowerCase() ?? []));
    const added = change.add
      .filter((invited) => !present.has(invited.email.toLowerCase()))
      .map((invited) => ({ ...graphRecipient(invited), type: "required" }));
    if (added.length === 0 && kept.length === event.attendees.length) return "changed";
    const written = await this.http.send(
      {
        method: "PATCH",
        url: eventPath(eventId),
        body: { attendees: [...kept, ...added] },
        ...(event["@odata.etag"] ? { headers: { "If-Match": event["@odata.etag"] } } : {}),
        tolerate: [404],
      },
      signal,
    );
    return written.status === 404 ? "gone" : "changed";
  }

  async deleteEvent(_calendar: RemoteCalendar, event: RemoteEventRef, signal: AbortSignal): Promise<void> {
    await this.http.send(
      {
        method: "DELETE",
        url: eventPath(event.remoteId),
        ...(event.etag !== null ? { headers: { "If-Match": event.etag } } : {}),
        // Already gone at Microsoft: what the delete asked for.
        tolerate: [404, 410],
      },
      signal,
    );
  }

  /** A cursor this adapter did not write, or one for another address, counts as none: the fetch is full. */
  private storedCursor(syncState: CalendarSyncCursor | null): z.infer<typeof cursorSchema> | null {
    if (syncState?.syncToken == null) return null;
    let value: unknown;
    try {
      value = JSON.parse(syncState.syncToken);
    } catch {
      return null;
    }
    const parsed = cursorSchema.safeParse(value);
    return parsed.success && parsed.data.deltaLink.startsWith(`${GRAPH_API_ROOT}/`) ? parsed.data : null;
  }

  private cursorOf(window: CalendarSyncWindow, deltaLink: string): CalendarSyncCursor {
    const syncToken = JSON.stringify({ v: 1, start: window.start, end: window.end, deltaLink });
    return { syncToken: syncToken.length <= MAX_CURSOR_LENGTH ? syncToken : null, ctag: null };
  }

  /** Every page of a listing; `onItem` sees each entry of `value`. Returns the last page's `deltaLink`, if any. */
  private async eachPage(
    firstUrl: string,
    signal: AbortSignal,
    options: Pick<GraphRequest, "tolerate" | "forbiddenMeansConsent">,
    onItem: (item: unknown) => void,
  ): Promise<{ status: number; deltaLink: string | null }> {
    const { tolerate } = options;
    let url: string | null = firstUrl;
    let deltaLink: string | null = null;
    let items = 0;
    for (let pages = 0; url !== null; pages += 1) {
      if (pages >= MAX_PAGES) throw invalidResponse();
      const response = await this.http.send(
        { method: "GET", url, prefer: `odata.maxpagesize=${PAGE_SIZE}`, ...options },
        signal,
      );
      if (tolerate?.includes(response.status)) return { status: response.status, deltaLink: null };
      const page = parseOrInvalid(pageSchema, response.json);
      items += page.value.length;
      if (items > MAX_ITEMS_PER_FETCH) throw invalidResponse();
      page.value.forEach(onItem);
      deltaLink = page["@odata.deltaLink"] ?? null;
      url = page["@odata.nextLink"] ?? null;
    }
    return { status: 200, deltaLink };
  }

  /** `null` when Graph no longer knows the round's sync state (410). */
  private async deltaRound(url: string, signal: AbortSignal): Promise<DeltaRound | null> {
    const round: DeltaRound = {
      singles: [],
      seriesIds: new Set(),
      cancelledIds: new Set(),
      removedIds: new Set(),
      deltaLink: "",
      unreadable: 0,
    };
    const { status, deltaLink } = await this.eachPage(url, signal, { tolerate: [410] }, (item) => {
      // One Event that cannot be read is left out of the round rather than failing every pass of the account.
      const event = readableOrNull(() => parseGraphEvent(item));
      if (event === null) {
        round.unreadable += 1;
      } else if (event["@removed"]) {
        round.removedIds.add(event.id);
      } else if (event.type === "seriesMaster") {
        round.seriesIds.add(event.id);
      } else if (event.type === "occurrence" || event.type === "exception") {
        if (!event.seriesMasterId) {
          round.unreadable += 1;
          return;
        }
        round.seriesIds.add(event.seriesMasterId);
      } else if (event.isCancelled) {
        round.cancelledIds.add(event.id);
      } else {
        round.singles.push(event);
      }
    });
    if (status === 410) return null;
    if (deltaLink === null) throw invalidResponse();
    round.deltaLink = deltaLink;
    return round;
  }

  private async fullChanges(round: DeltaRound, scope: FetchScope, signal: AbortSignal): Promise<CalendarChanges> {
    const upserts = this.singleUpserts(round, scope);
    for (const seriesId of round.seriesIds)
      upserts.push(...(await this.fetchedSeries(round, seriesId, scope, signal)).upserts);
    logUnreadable(round);
    return {
      full: true,
      upserts: unique(upserts),
      deletions: [],
      nextSyncState: this.cursorOf(scope.window, round.deltaLink),
    };
  }

  /** Changed series are sent whole: an unchanged master or override writes nothing in the apply. */
  private async incrementalChanges(
    round: DeltaRound,
    scope: FetchScope,
    signal: AbortSignal,
  ): Promise<CalendarChanges> {
    const upserts = this.singleUpserts(round, scope);
    const deletions = new Set(round.cancelledIds);
    for (const seriesId of round.seriesIds) {
      const series = await this.fetchedSeries(round, seriesId, scope, signal);
      upserts.push(...series.upserts);
      for (const id of series.deletions) deletions.add(id);
    }
    logUnreadable(round);
    const kept = unique(upserts);
    const upserted = new Set(kept.map((event) => event.remoteId));
    return {
      full: false,
      upserts: kept,
      deletions: [...deletions].filter((id) => !upserted.has(id)),
      nextSyncState: this.cursorOf(scope.window, round.deltaLink),
    };
  }

  private singleUpserts(round: DeltaRound, { hidesPrivate }: FetchScope): RemoteEvent[] {
    const upserts: RemoteEvent[] = [];
    for (const event of round.singles) {
      const mapped = readableOrNull(() =>
        remoteEventOf(event, {
          seriesRemoteId: null,
          zone: zoneOfGraphEvent(event, this.tenantTimeZone),
          recurrenceRule: null,
          exceptionDates: null,
          recurrenceId: null,
          hidesPrivate,
        }),
      );
      if (mapped === null) round.unreadable += 1;
      else upserts.push(mapped);
    }
    return upserts;
  }

  /**
   * A series of a fetch: one whose master or any instance cannot be read is left out whole (neither upserted nor
   * deleted), since an instance that cannot be placed would read as a deleted occurrence.
   */
  private async fetchedSeries(
    round: DeltaRound,
    seriesId: string,
    scope: FetchScope,
    signal: AbortSignal,
  ): Promise<SeriesChanges> {
    try {
      return await this.seriesChanges(seriesId, scope, signal);
    } catch (error) {
      if (!(error instanceof GraphEventUnreadableError)) throw error;
      round.unreadable += 1;
      return { upserts: [], deletions: [] };
    }
  }

  /** The master of a series; `null` when it is gone, cancelled or no longer a series. */
  private async liveMaster(seriesId: string, signal: AbortSignal): Promise<GraphEvent | null> {
    const master = await this.liveEvent(seriesId, signal);
    return master?.type === "seriesMaster" ? master : null;
  }

  /**
   * The master and its overrides: the exceptions, and every plain occurrence whose id is in `known`. Microsoft resets
   * an exception to a plain occurrence with its id unchanged, and the stored override then takes the series' content.
   */
  private async seriesChanges(seriesId: string, scope: FetchScope, signal: AbortSignal): Promise<SeriesChanges> {
    const { window, known, hidesPrivate } = scope;
    const master = await this.liveMaster(seriesId, signal);
    if (master === null) return { upserts: [], deletions: [seriesId] };
    const zone = zoneOfGraphEvent(master, this.tenantTimeZone);
    const allDay = master.isAllDay === true;
    const rule = rruleOfGraphMaster(master, zone);

    const instances: GraphEvent[] = [];
    const listed = await this.eachPage(
      `${eventPath(seriesId)}/instances?${windowRange(window)}`,
      signal,
      { tolerate: [404] },
      (item) => instances.push(parseGraphEvent(item)),
    );
    if (listed.status === 404) return { upserts: [], deletions: [seriesId] };

    const present = new Set<string>();
    const excluded = new Set<string>();
    const overrides: RemoteEvent[] = [];
    const deletions: string[] = [];
    for (const instance of instances) {
      const original = originalStartOf(instance);
      if (original === null) continue;
      const recurrenceId = localStartOf(original, zone, allDay);
      const isOverride = instance.type === "exception" || known.has(instance.id);
      if (instance.isCancelled) {
        excluded.add(recurrenceId);
        if (isOverride) deletions.push(instance.id);
        continue;
      }
      present.add(recurrenceId);
      if (isOverride) {
        overrides.push(
          remoteEventOf(instance, {
            seriesRemoteId: seriesId,
            zone,
            recurrenceRule: null,
            exceptionDates: null,
            recurrenceId,
            hidesPrivate,
          }),
        );
      }
    }
    // A rule occurrence of the window without an instance was deleted at Microsoft. A rule outside the subset the
    // expansion reads leaves only the cancelled instances as exceptions.
    const parsedRule = rule === null ? null : parseRecurrenceRule(rule);
    if (parsedRule !== null) {
      const start = seriesStartOf(master, zone);
      for (const day of recurrenceDatesInZone(parsedRule, start, allDay, zone, {
        from: window.start,
        to: window.end,
      })) {
        const key = allDay ? day : `${day}T${start.time}`;
        if (!present.has(key)) excluded.add(key);
      }
    }
    const exceptionDates = [...excluded].sort();
    const masterEvent = remoteEventOf(master, {
      seriesRemoteId: null,
      zone,
      recurrenceRule: rule,
      exceptionDates: exceptionDates.length > 0 ? exceptionDates : null,
      recurrenceId: null,
      hidesPrivate,
    });
    return { upserts: [masterEvent, ...overrides], deletions };
  }

  /** The live instance of the series whose original start, in the series' zone, is `recurrenceId`. */
  private async occurrenceAt(seriesId: string, recurrenceId: string, signal: AbortSignal): Promise<GraphEvent> {
    const masterResponse = await this.http.send({ method: "GET", url: eventPath(seriesId) }, signal);
    const master = parseGraphEvent(masterResponse.json);
    const zone = zoneOfGraphEvent(master, this.tenantTimeZone);
    const allDay = master.isAllDay === true;
    const day = recurrenceId.slice(0, 10);
    const found: GraphEvent[] = [];
    await this.eachPage(
      `${eventPath(seriesId)}/instances?${windowRange({ start: day, end: day })}&$select=id,type,originalStart,start,isCancelled`,
      signal,
      {},
      (item) => {
        const instance = parseGraphEvent(item);
        const original = originalStartOf(instance);
        if (!instance.isCancelled && original !== null && localStartOf(original, zone, allDay) === recurrenceId) {
          found.push(instance);
        }
      },
    );
    const [occurrence] = found;
    if (occurrence === undefined) {
      throw new GraphCalendarWriteUnsupportedError("The Microsoft series has no occurrence at that start");
    }
    return occurrence;
  }

  /** Deletes the occurrences the exception dates name that still exist; `true` when any was deleted. */
  private async deleteExcludedOccurrences(master: GraphEvent, exceptionDates: string[], signal: AbortSignal) {
    const zone = zoneOfGraphEvent(master, this.tenantTimeZone);
    const allDay = master.isAllDay === true;
    const wanted = new Set(exceptionDates);
    const days = exceptionDates.map((value) => value.slice(0, 10)).sort();
    const range = windowRange({ start: days[0]!, end: days[days.length - 1]! });
    const doomed: string[] = [];
    await this.eachPage(
      `${eventPath(master.id)}/instances?${range}&$select=id,type,originalStart,start`,
      signal,
      {},
      (item) => {
        const instance = parseGraphEvent(item);
        const original = originalStartOf(instance);
        if (original !== null && wanted.has(localStartOf(original, zone, allDay))) doomed.push(instance.id);
      },
    );
    for (const id of doomed)
      await this.http.send({ method: "DELETE", url: eventPath(id), tolerate: [404, 410] }, signal);
    return doomed.length > 0;
  }
}

/** `null` when `read` finds the Event unreadable; any other failure is thrown as it is. */
function readableOrNull<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof GraphEventUnreadableError) return null;
    throw error;
  }
}

function logUnreadable(round: DeltaRound): void {
  // A count only: the entries themselves carry the user's calendar.
  if (round.unreadable > 0)
    logger.warn({ unreadable: round.unreadable }, "Microsoft Graph Events left out of the calendar sync");
}

/** The last of several entries with one id wins; a series can be reached through more than one instance. */
function unique(events: RemoteEvent[]): RemoteEvent[] {
  return [...new Map(events.map((event) => [event.remoteId, event])).values()];
}

export interface GraphCalendarSyncRuntime {
  pool: Pool;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}

let runtime: GraphCalendarSyncRuntime | null = null;

/**
 * Set by the composition root that runs calendar sync jobs (and cleared when it stops): the refresh of a Microsoft
 * account's token needs the pool and the app's OAuth client.
 */
export function setGraphCalendarSyncRuntime(value: GraphCalendarSyncRuntime | null): void {
  runtime = value;
}

/**
 * The stored refresh token is read under its row lock by `refreshAndPersistAccessToken`, not taken from
 * `account.credential`: that copy may be one another refresh already rotated. One token serves the adapter's pass
 * until it nears its expiry.
 */
export const createGraphCalendarSyncAdapter: CalendarSyncAdapterFactory = (account) => {
  const current = runtime;
  if (current === null) {
    throw new Error("No Microsoft Graph OAuth client is configured for calendar sync in this process");
  }
  let kept: { accessToken: string; expiresAt: Date } | null = null;
  const getAccessToken = async () => {
    if (kept !== null && Date.now() < kept.expiresAt.getTime() - ACCESS_TOKEN_EXPIRY_MARGIN_MS) return kept.accessToken;
    kept = await refreshAndPersistAccessToken(current.pool, {
      mailboxItemId: account.accountItemId,
      tokenUrl: MICROSOFT_TOKEN_URL,
      clientId: current.clientId,
      clientSecret: current.clientSecret,
      purpose: CALENDAR_SYNC_PURPOSE,
      ...(current.fetchImpl ? { fetchImpl: current.fetchImpl } : {}),
    });
    return kept.accessToken;
  };
  return new GraphCalendarAdapter({
    getAccessToken,
    tenantTimeZone: account.tenantTimeZone,
    ...(current.fetchImpl ? { fetchImpl: current.fetchImpl } : {}),
  });
};
