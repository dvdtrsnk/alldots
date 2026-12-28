// The contract between the calendar sync of an internet account and the provider adapter that talks to its server
// (CalDAV, Google Calendar, Microsoft Graph). An adapter does network only: it holds no database client, and what it
// returns is validated by the apply before anything is written.
import type { SyncMode } from "../../mail/mailAccountSyncStateStore.js";

/** A calendar as the provider lists it. `remoteId` is stable for the calendar's life at the provider. */
export interface RemoteCalendar {
  remoteId: string;
  /** The calendar's address at the provider (a CalDAV collection URL), when it has one. */
  url: string | null;
  name: string | null;
  /** `#RRGGBB`, or `null` when the provider has none or it is not in that form. */
  color: string | null;
  readOnly: boolean;
  /** CalDAV `getctag` or an equivalent collection version, when the provider has one. */
  ctag: string | null;
  /** Whether the account sees the details of the calendar's private Events; absent where the provider does not say. */
  canViewPrivateItems?: boolean;
}

/** What a calendar's last applied fetch left for the next one; `null` before its first fetch. */
export interface CalendarSyncCursor {
  syncToken: string | null;
  ctag: string | null;
}

/**
 * The days a full fetch covers, `YYYY-MM-DD` in the tenant's zone, end inclusive: one year back to two years ahead
 * of the pass's day. A fetch with a cursor is incremental and may ignore it.
 */
export interface CalendarSyncWindow {
  start: string;
  end: string;
}

/**
 * The stored fields of an Event, as the Events database names them. Times are wall clock in `timeZone` (an IANA name;
 * `null` means the tenant's zone); an all-day Event has `timeFrom` and `timeTo` `null`, and `endDate` is its last day.
 * `recurrenceRule` is RRULE text without the `RRULE:` prefix, `exceptionDates` the starts it excludes and
 * `recurrenceId` the start an override replaces, all as local starts (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`) in the
 * series' zone.
 */
export interface RemoteEventFields {
  name: string | null;
  date: string;
  endDate: string | null;
  timeFrom: string | null;
  timeTo: string | null;
  timeZone: string | null;
  recurrenceRule: string | null;
  exceptionDates: string[] | null;
  recurrenceId: string | null;
  place: string | null;
  description: string | null;
  url: string | null;
  alertMinutes: number | null;
}

/** An organizer or attendee as the provider reports it; kept in `base_snapshot` for invitations. */
export interface RemoteParticipant {
  email: string | null;
  name: string | null;
  /** The provider's role value as sent (`REQ-PARTICIPANT`, `optional`, …). */
  role: string | null;
  /** The provider's participation status as sent (`ACCEPTED`, `needsAction`, …). */
  status: string | null;
}

/**
 * One Event at the provider. An override of one occurrence of a series is its own `RemoteEvent` with
 * `seriesRemoteId` (the master's `remoteId` in the same calendar) and `fields.recurrenceId`; a master or a single
 * Event has `seriesRemoteId` `null`.
 */
export interface RemoteEvent {
  remoteId: string;
  /** The Event's resource address (a CalDAV object URL), when it has one. */
  href: string | null;
  etag: string | null;
  seriesRemoteId: string | null;
  fields: RemoteEventFields;
  organizer: RemoteParticipant | null;
  attendees: RemoteParticipant[];
  /** The iCalendar `UID` (Google `iCalUID`, Graph `iCalUId`), when the provider reports it. */
  icalUid?: string | null;
  /** The iCalendar `SEQUENCE`, when the provider reports it (Graph does not). */
  sequence?: number | null;
  /**
   * The account's own participation status as the provider reports it apart from `attendees` (the Google attendee
   * marked `self`, Graph's `responseStatus`); absent or `null` when the attendee is found by address instead.
   */
  selfStatus?: string | null;
  /** Whether attendees may add guests (Google's `guestsCanInviteOthers`); absent for providers without the setting. */
  guestsCanInviteOthers?: boolean | null;
  /**
   * The account may not see the Event's details, so the provider left them out: what is missing or empty here says
   * nothing about the Event. Its schedule, alert and identity are the provider's. In a stored version: nobody saw the
   * details yet.
   */
  detailsHidden?: true;
  /**
   * Only in an answer of `getEvent` for a series, never stored: its ETag also stands for live overrides that the answer
   * does not name, for CalDAV keeps a series and its overrides in one resource. Stored with the series, the ETag says
   * that they were read, so whoever stores the answer keeps the former one (`mergedEtagOf`).
   */
  hasUnreadOverrides?: true;
  /**
   * Only in an answer of `getEvent` for an exception, never stored with it: the provider's own text of the exception,
   * which `putEvent` takes for a new one. CalDAV alone gives it.
   */
  component?: string;
}

/** An answer to an invitation, as the account's attendee gives it at the provider. */
export type InvitationResponse = "accepted" | "tentative" | "declined";

/** An attendee to invite, by its address; `name` is shown by the provider when given. */
export interface InvitedAttendee {
  email: string;
  name: string | null;
}

/**
 * A change of an Event's attendees. `ownAddresses` are the account's, the first written as the organizer of an Event
 * that has none. `asGuest`: the account attends someone else's Event and may only add, where the provider lets a guest
 * invite. With `occurrence`, the Event is the series and only that occurrence changes.
 */
export interface AttendeeChange {
  add: readonly InvitedAttendee[];
  remove: readonly string[];
  ownAddresses: readonly string[];
  asGuest: boolean;
  occurrence?: SeriesOccurrence;
}

/**
 * One occurrence of a series: its original start in the series' zone (`YYYY-MM-DDTHH:MM`, `YYYY-MM-DD` for an
 * all-day series), the format of `RemoteEventFields.recurrenceId`, and that zone (`null` for an all-day series).
 */
export interface SeriesOccurrence {
  recurrenceId: string;
  timeZone: string | null;
}

/**
 * The result of one fetch. With `full`, `upserts` is every Event of the calendar in the window the adapter could read,
 * and a stored Event missing from it is not deleted for that: the pass asks for it with `getEvent`. Without it, `upserts`
 * and `deletions` (remote ids) are the changes since the cursor. `nextSyncState` is stored only when the apply commits.
 */
export interface CalendarChanges {
  full: boolean;
  upserts: RemoteEvent[];
  deletions: string[];
  nextSyncState: CalendarSyncCursor;
}

/** The address of an Event already at the provider, as the last sync stored it. */
export interface RemoteEventRef {
  remoteId: string;
  href: string | null;
  etag: string | null;
}

/** What a `RemoteEvent.href` is compared by: a server may percent-encode a path differently from one answer to the next. */
export function remoteAddressKey(href: string): string {
  const { origin, pathname } = new URL(href);
  try {
    return `${origin}${decodeURIComponent(pathname)}`;
  } catch (error) {
    // A stray `%` that is no escape: the path is compared as sent.
    if (error instanceof URIError) return href;
    throw error;
  }
}

/** Where a written Event is at the provider now, and the UID the provider holds it under when its answer names it. */
export interface PutRemoteEventResult extends RemoteEventRef {
  icalUid?: string | null;
}

/** The longest `component` an adapter answers with; a longer one is left out. */
export const MAX_EVENT_COMPONENT_LENGTH = 1_000_000;

const MAX_ICAL_UID_LENGTH = 2048;

/** The UID of a write's answer as a read reports it: `null` for a missing one or one longer than a sync stores. */
export function reportedIcalUid(uid: string | null | undefined): string | null {
  return uid && uid.length <= MAX_ICAL_UID_LENGTH ? uid : null;
}

/**
 * `ref` is `null` for an Event the provider does not have yet, which is sent whole. For one it has, `base` is the
 * provider's fields as last read or written: Google and Graph get only the properties whose modelled value differs from
 * it, since the model holds less than the provider does (a text rendering of a body, one reminder), and nothing at all
 * when none does. A new override (`seriesRef`) changes an instance Google and Graph have already, which still has its
 * series' content: `seriesRef` is the series' Event, whose occurrence at `fields.recurrenceId` changes, and `base` the
 * series' fields. CalDAV compares with its resource instead.
 */
export type PutRemoteEventInput = RemoteEventContent &
  (
    | { ref: null; seriesRef?: undefined; base?: undefined }
    | { ref: null; seriesRef: RemoteEventRef; base: RemoteEventFields }
    | { ref: RemoteEventRef; seriesRef?: undefined; base: RemoteEventFields }
  );

interface RemoteEventContent {
  fields: RemoteEventFields;
  /**
   * The iCalendar UID a new Event is created with (Google `iCalUID`, the CalDAV resource's `UID`); ignored when `ref`
   * is set and by providers that assign their own (Microsoft Graph).
   */
  icalUid?: string | null;
  /**
   * For a new Event (`ref` `null`, no `recurrenceId`): the id of the local Event it is made for. Google and CalDAV name
   * the provider's Event after it, so a create repeated after a lost answer finds the Event the first one made and
   * writes these fields onto it instead of making a second. Microsoft Graph names its Events itself and recognises
   * only a repeat with the same fields (its `transactionId`).
   */
  createKey?: string | null;
  /**
   * For a new override (`seriesRef`): the `component` a `getEvent` once answered for an exception of this occurrence,
   * whose content beside `fields` the new one keeps. Providers that give no such text ignore it.
   */
  component?: string | null;
}

/**
 * Every method honours `signal` (the pass's deadline). Failures are thrown as the error classes below; anything else
 * is recorded as `unexpected`.
 */
export interface CalendarSyncAdapter {
  listCalendars(signal: AbortSignal): Promise<RemoteCalendar[]>;
  /**
   * The CalDAV server `listCalendars` was delegated to by the well-known address of an account with none stored, which
   * the pass stores as the account's CalDAV address; `null` otherwise. Other providers leave it out.
   */
  delegatedServerUrl?(): string | null;
  /**
   * A `null` cursor asks for a full fetch of `window`. `known` is the calendar's stored Events, those bound to a space
   * included (remote id, href, ETag): CalDAV compares its resources' ETags against them, and Microsoft sends an
   * occurrence among them as an override, though it is a plain occurrence of its series again. After a pass that did not
   * store everything, or while another pass is storing, all their ETags are `null`: a CalDAV server whose
   * resources are compared by ETags is then asked for every one it lists, unless its ctag did not change.
   */
  fetchChanges(
    calendar: RemoteCalendar,
    syncState: CalendarSyncCursor | null,
    options: { window: CalendarSyncWindow; signal: AbortSignal; known: readonly RemoteEventRef[] },
  ): Promise<CalendarChanges>;
  /**
   * Creates the Event, or writes `fields` onto it when `ref` is set (conditional on `ref.etag` when the provider
   * supports it). A conditional write the provider refuses throws `CalendarSyncEventConflictError`, and so does a new
   * override of an occurrence that has a version of its own there. A new Event's answer names the UID it has at the
   * provider, which is not always the one it was sent with.
   */
  putEvent(calendar: RemoteCalendar, event: PutRemoteEventInput, signal: AbortSignal): Promise<PutRemoteEventResult>;
  deleteEvent(calendar: RemoteCalendar, event: RemoteEventRef, signal: AbortSignal): Promise<void>;
  /**
   * The provider's current version of one Event. `null` only when the provider answers that it no longer has the Event
   * or that it is cancelled, for an exception also when its series is gone, cancelled or no longer a series: callers
   * take it for a deletion while the account lists the calendar. Google's adapter answers an exception as long as Google has it, whatever became of its
   * series. A version the adapter cannot read throws the provider error `invalidResponse`. `window` bounds only the
   * exception dates of a series master; an Event outside it is answered like any other. A series whose ETag also stands
   * for overrides is marked (`hasUnreadOverrides`).
   */
  getEvent(
    calendar: RemoteCalendar,
    event: RemoteEventRef,
    options: { window: CalendarSyncWindow; signal: AbortSignal },
  ): Promise<RemoteEvent | null>;
  /**
   * Sets the account's own attendance of the Event (a master or single Event) to `response` and has the provider tell
   * the organizer: Google patches the attendee's `responseStatus` with `sendUpdates=all`, Graph answers through
   * `accept` / `tentativelyAccept` / `decline` with `sendResponse`, CalDAV writes the attendee's `PARTSTAT` so the
   * server schedules the reply. `attendeeEmails` are the account's addresses, for providers that find the attendee
   * by address. With `occurrence`, `event` is the series and only that occurrence is answered: CalDAV writes the
   * `PARTSTAT` in the occurrence's override (adding it), Google and Graph answer the series' instance at that original
   * start. `gone` when the provider no longer has the Event; an Event without the account as an attendee, or an
   * occurrence the series does not have, throws `CalendarSyncWriteUnsupportedError`.
   */
  respondToInvitation(
    calendar: RemoteCalendar,
    event: RemoteEventRef,
    answer: { response: InvitationResponse; attendeeEmails: readonly string[]; occurrence?: SeriesOccurrence },
    signal: AbortSignal,
  ): Promise<"answered" | "gone">;
  /**
   * Invites and removes attendees, and the provider tells them: CalDAV writes the `ATTENDEE` lines so the server
   * schedules the invitations and cancellations, Google writes the merged `attendees` with `sendUpdates=all`, Graph
   * patches the merged `attendees` or, for a guest, forwards the meeting. Without `occurrence` a CalDAV series changes
   * in its master and every override. `gone` when the provider no longer has the Event; a change the provider does not
   * let the account make, or an occurrence the series does not have, throws `CalendarSyncWriteUnsupportedError`.
   */
  changeAttendees(
    calendar: RemoteCalendar,
    event: RemoteEventRef,
    change: AttendeeChange,
    signal: AbortSignal,
  ): Promise<"changed" | "gone">;
  /**
   * Moves an Event to another calendar of the account, keeping its identity at the provider. A provider without a
   * move leaves it out, and the caller deletes the Event and creates it in the other calendar.
   */
  moveEvent?(
    from: RemoteCalendar,
    to: RemoteCalendar,
    event: RemoteEventRef,
    signal: AbortSignal,
  ): Promise<RemoteEventRef>;
}

/** What an adapter factory gets to reach the account's server; `credential` is the stored secret as decrypted. */
export interface CalendarSyncAccount {
  accountItemId: string;
  provider: string | null;
  syncMode: SyncMode;
  primaryAddress: string | null;
  credential: string;
  /**
   * The login name and CalDAV address of a password account (`mail_account_server_settings`), the address `null` until
   * discovery from the domain's well-known address resolved one; `null` without a row.
   */
  serverSettings: { username: string; caldavUrl: string | null } | null;
  /** The tenant's IANA zone, the zone of an Event without one of its own. */
  tenantTimeZone: string;
}

export type CalendarSyncAdapterFactory = (account: CalendarSyncAccount) => CalendarSyncAdapter;

/** The adapter of each sync mode: `imap` accounts use CalDAV, `gmail_api` Google Calendar, `graph_api` Graph. */
export type CalendarSyncAdapterRegistry = Readonly<Partial<Record<SyncMode, CalendarSyncAdapterFactory>>>;

/** The provider refused the credential (HTTP 401, a revoked token): the account needs a new sign-in. */
export class CalendarSyncReauthorizationRequiredError extends Error {
  constructor(message = "The provider refused the account's credential") {
    super(message);
    this.name = "CalendarSyncReauthorizationRequiredError";
  }
}

/** The credential works but does not grant calendar access (a missing OAuth scope, HTTP 403 for the calendar API). */
export class CalendarSyncConsentRequiredError extends Error {
  constructor(message = "The account's grant does not include calendar access") {
    super(message);
    this.name = "CalendarSyncConsentRequiredError";
  }
}

/**
 * A conditional write found the Event changed or gone at the provider (HTTP 412, or an ETag other than the one the
 * sync stored), or a new override met a version of its occurrence that is there already. Not a sync failure: the caller
 * fetches the provider's version and decides again, or waits for the pass that brings it.
 */
export class CalendarSyncEventConflictError extends Error {
  constructor(message = "The Event changed at the provider since it was last synced") {
    super(message);
    this.name = "CalendarSyncEventConflictError";
  }
}

/** A write the provider cannot represent (an RRULE outside its patterns, an occurrence it does not have, …). */
export class CalendarSyncWriteUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalendarSyncWriteUnsupportedError";
  }
}

/** The stable codes a provider failure is recorded under in `last_error_code`. */
export const CALENDAR_SYNC_PROVIDER_ERROR_CODES = [
  "rateLimited",
  "providerUnavailable",
  "invalidResponse",
  "timeout",
] as const;
export type CalendarSyncProviderErrorCode = (typeof CALENDAR_SYNC_PROVIDER_ERROR_CODES)[number];

/** A provider failure the adapter recognised; the pass ends with status `error` and the code. */
export class CalendarSyncProviderError extends Error {
  readonly code: CalendarSyncProviderErrorCode;

  constructor(code: CalendarSyncProviderErrorCode, message = `Calendar provider failure: ${code}`) {
    super(message);
    this.name = "CalendarSyncProviderError";
    this.code = code;
  }
}
