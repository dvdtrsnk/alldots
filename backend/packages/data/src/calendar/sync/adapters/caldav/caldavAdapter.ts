// The calendar sync adapter of iCloud and generic CalDAV accounts (sync mode `imap`): the account's stored password
// over Basic authentication, discovery from iCloud's CalDAV root or the account's CalDAV address, changes by
// sync-collection or, on a server without a sync-token, by the ctag and the resources' ETags, and conditional writes.
import { createHash, randomUUID } from "node:crypto";
import type { OutboundAddressPolicy } from "../../../../net/outboundAddressPolicy.js";
import { logger } from "../../../logger.js";
import {
  CalendarSyncEventConflictError,
  CalendarSyncProviderError,
  CalendarSyncWriteUnsupportedError,
  MAX_EVENT_COMPONENT_LENGTH,
  remoteAddressKey,
  reportedIcalUid,
  type CalendarChanges,
  type CalendarSyncAccount,
  type CalendarSyncAdapter,
  type CalendarSyncCursor,
  type CalendarSyncWindow,
  type RemoteCalendar,
  type RemoteEvent,
  type PutRemoteEventResult,
  type RemoteEventRef,
} from "../../adapter.js";
import {
  collectionVersion,
  createResource,
  deleteResource,
  discoverCalendarHome,
  fetchResource,
  fetchResources,
  invalidResponse,
  listCalendarCollections,
  listEventHrefs,
  listResourceEtags,
  replaceResource,
  syncChanges,
  type CalendarResourceText,
} from "./caldavClient.js";
import { ICLOUD_CALDAV_URL } from "./caldavConnectVerification.js";
import { withCalDavSession, type CalDavLogin, type CalDavSession } from "./caldavHttp.js";
import {
  CalendarResourceUnreadableError,
  holdsNoEvent,
  overrideText,
  parseCalendarResource,
  parseOverrideRemoteId,
  removeOccurrence,
  serializeNewResource,
  changeAttendeeList,
  setAttendeeParticipation,
  updateResource,
  type ParsedResource,
} from "./caldavIcal.js";

const PARTSTATS = { accepted: "ACCEPTED", tentative: "TENTATIVE", declined: "DECLINED" } as const;

/** Where discovery starts: iCloud's root, the account's CalDAV address, or the well-known address of its domain. */
function caldavStartUrl(input: { provider: string | null; caldavUrl: string | null; address: string }): URL {
  if (input.provider === "icloud") return new URL(ICLOUD_CALDAV_URL);
  if (input.caldavUrl !== null) return new URL(input.caldavUrl);
  const domain = input.address.slice(input.address.lastIndexOf("@") + 1);
  return new URL(`https://${domain}/.well-known/caldav`);
}

export interface CalDavAdapterOptions {
  /** The outbound policy every request is held to; the process's policy when absent. */
  policy?: OutboundAddressPolicy;
}

function calendarUrl(calendar: RemoteCalendar): URL {
  if (calendar.url === null) throw new Error(`CalDAV calendar ${calendar.remoteId} has no address`);
  const url = new URL(calendar.url);
  if (!url.pathname.endsWith("/")) url.pathname = `${url.pathname}/`;
  return url;
}

/** The name of the resource made for a local Event: the same for every create of it. */
function createdResourceName(createKey: string): string {
  return createHash("sha256").update(createKey).digest("hex").slice(0, 32);
}

function eventHref(ref: RemoteEventRef): URL {
  if (ref.href === null) throw new Error(`CalDAV Event ${ref.remoteId} has no address`);
  return new URL(ref.href);
}

/**
 * The characters of the Events, as JSON, that one fetch of a calendar keeps: 4 KiB for each of the 25,000 Events that a
 * pass takes of a calendar.
 */
const MAX_KEPT_EVENT_CHARACTERS = 100 * 1024 * 1024;

interface ReadResource {
  address: string;
  /** `null` for a resource that is no Event of the calendar: a task, a journal or one ical.js cannot read. */
  parsed: ParsedResource | null;
  /** Whether it was read and holds no VEVENT. */
  isWithoutEvent: boolean;
}

function readResource({ href, etag, text }: CalendarResourceText): ReadResource {
  const parsed = parseCalendarResource(text, { href: href.href, etag });
  return {
    address: remoteAddressKey(href.href),
    // A copy, because a string cut from the answer, such as a UID or an ETag, keeps the whole answer in memory.
    parsed: structuredClone(parsed),
    isWithoutEvent: parsed === null && holdsNoEvent(text),
  };
}

/**
 * The resources at `hrefs` that hold Events, cancelled ones included. `read` has the addresses of all that were read
 * whole, those without an Event too; `unread` counts the ones the server did not answer. Events larger together than a
 * fetch may keep are refused as soon as they are.
 */
async function readResources(
  session: CalDavSession,
  url: URL,
  hrefs: readonly URL[],
): Promise<{ resources: ParsedResource[]; read: Set<string>; unread: number }> {
  let kept = 0;
  const { resources: answers, unread } = await fetchResources(session, url, hrefs, (resource) => {
    const answer = readResource(resource);
    kept += JSON.stringify(answer.parsed).length;
    if (kept > MAX_KEPT_EVENT_CHARACTERS) throw invalidResponse("The CalDAV calendar's Events are too large");
    return answer;
  });
  const resources = answers.flatMap(({ parsed }) => parsed ?? []);
  const leftOut = answers.length - resources.length;
  if (leftOut > 0) logger.info({ unreadable: leftOut }, "CalDAV resources left out of the calendar sync");
  const read = answers.filter(({ parsed, isWithoutEvent }) => parsed !== null || isWithoutEvent);
  return { resources, read: new Set(read.map(({ address }) => address)), unread };
}

interface KnownResource {
  etags: Set<string | null>;
  remoteIds: string[];
}

/** The stored Events by their resource; one resource holds a series' master and its overrides. */
function knownResources(known: readonly RemoteEventRef[]): Map<string, KnownResource> {
  const resources = new Map<string, KnownResource>();
  for (const ref of known) {
    if (ref.href === null) continue;
    const key = remoteAddressKey(ref.href);
    const resource = resources.get(key) ?? { etags: new Set(), remoteIds: [] };
    resource.etags.add(ref.etag);
    resource.remoteIds.push(ref.remoteId);
    resources.set(key, resource);
  }
  return resources;
}

/** The address that the stored Events of each UID are from: that of the series or single Event, else of an override. */
function storedAddresses(known: readonly RemoteEventRef[]): Map<string, string> {
  const addresses = new Map<string, string>();
  for (const { remoteId, href } of known) {
    if (href === null) continue;
    const override = parseOverrideRemoteId(remoteId);
    const uid = override?.[0] ?? remoteId;
    if (override === null || !addresses.has(uid)) addresses.set(uid, remoteAddressKey(href));
  }
  return addresses;
}

/**
 * The Events of the resources read, those of one UID all from one resource, though a client's copy can leave two with
 * the same UID in a calendar: from the one they are stored from, else from the first. `isUnread` tells of an address
 * that the calendar still lists and this pass did not read: the stored Events stay those of that resource.
 */
function eventsOf(
  resources: readonly ParsedResource[],
  known: readonly RemoteEventRef[],
  isUnread: (address: string) => boolean = () => false,
): RemoteEvent[] {
  const addresses = storedAddresses(known);
  const chosen = new Map<string, ParsedResource>();
  for (const resource of resources) {
    if (resource.events.length === 0) continue;
    const storedFrom = addresses.get(resource.uid);
    const isStoredFrom = storedFrom === remoteAddressKey(resource.href);
    if (!isStoredFrom && storedFrom !== undefined && isUnread(storedFrom)) continue;
    if (isStoredFrom || !chosen.has(resource.uid)) chosen.set(resource.uid, resource);
  }
  return [...chosen.values()].flatMap((resource) => resource.events);
}

/**
 * The cursor after a pass in which a listed resource was not answered, with which the next pass lists the resources again:
 * no sync-token, and an empty ctag, which counts as none. The sync stores the calendar's own ctag in place of `null`.
 */
const COMPARE_AGAIN: CalendarSyncCursor = { syncToken: null, ctag: "" };

/**
 * The changes of a calendar whose server has no sync-token, by its ETags: every resource is listed with its ETag, only
 * a new resource, one `known` names no ETag of or one whose ETag differs from the stored Events' is fetched, and a stored
 * Event whose resource is no longer listed, or was read and no longer holds it, is deleted. A listed resource that was
 * not answered or cannot be read deletes nothing, and its Events keep their ETag. Like a resource that holds no Event (a
 * task, a cancelled Event), which is never stored, it is fetched again by every pass that compares the ETags. A resource
 * the server did not answer makes the next pass compare them.
 */
async function reconcileByEtags(
  session: CalDavSession,
  url: URL,
  known: readonly RemoteEventRef[],
  version: CalendarSyncCursor,
): Promise<CalendarChanges> {
  const stored = knownResources(known);
  const listed = await listResourceEtags(session, url);
  const listedKeys = new Set<string>();
  const changed: URL[] = [];
  for (const resource of listed) {
    const key = remoteAddressKey(resource.href.href);
    listedKeys.add(key);
    const previous = stored.get(key);
    const unchanged =
      previous !== undefined &&
      resource.etag !== null &&
      previous.etags.size === 1 &&
      previous.etags.has(resource.etag);
    if (!unchanged) changed.push(resource.href);
  }
  const { resources, read, unread } = await readResources(session, url, changed);
  const upserts = eventsOf(resources, known, (key) => listedKeys.has(key) && !read.has(key));
  const upserted = new Set(upserts.map((event) => event.remoteId));
  const deletions = new Set<string>();
  for (const [key, resource] of stored) {
    if (listedKeys.has(key) && !read.has(key)) continue;
    for (const remoteId of resource.remoteIds) if (!upserted.has(remoteId)) deletions.add(remoteId);
  }
  return { full: false, upserts, deletions: [...deletions], nextSyncState: unread > 0 ? COMPARE_AGAIN : version };
}

/** A server with a sync-token lists the window's Events by a calendar-query; one without one is compared by ETags. */
async function fullFetch(
  session: CalDavSession,
  url: URL,
  window: CalendarSyncWindow,
  known: readonly RemoteEventRef[],
): Promise<CalendarChanges> {
  // Read before the listing, so a change made during it comes again with the next fetch.
  const version = await collectionVersion(session, url);
  if (version.syncToken === null) return reconcileByEtags(session, url, known, version);
  const hrefs = await listEventHrefs(session, url, window);
  const { resources, unread } = await readResources(session, url, hrefs);
  return {
    full: true,
    upserts: eventsOf(resources, known),
    deletions: [],
    nextSyncState: unread > 0 ? COMPARE_AGAIN : version,
  };
}

/**
 * Incremental when the delta names every Event it touches: sync-collection gives addresses only, so a deleted
 * resource, or a changed series whose overrides may have gone, is re-read by a full fetch instead. A resource that was
 * read and holds only what is cancelled deletes its stored Events. The token stays when a changed resource was not
 * answered, so the next pass gets that change again. A server without a sync-token is skipped while its ctag stays the
 * same, and otherwise compared by its resources' ETags.
 */
async function fetchChanges(
  session: CalDavSession,
  calendar: RemoteCalendar,
  cursor: CalendarSyncCursor | null,
  options: { window: CalendarSyncWindow; known: readonly RemoteEventRef[] },
): Promise<CalendarChanges> {
  const url = calendarUrl(calendar);
  if (cursor?.syncToken) {
    const delta = await syncChanges(session, url, cursor.syncToken);
    if (delta.kind === "changes" && delta.deleted === 0) {
      const { resources, unread } = await readResources(session, url, delta.changed);
      if (!resources.some((resource) => resource.recurring && resource.events.length > 0)) {
        const stored = knownResources(options.known);
        const cancelled = resources.filter((resource) => resource.events.length === 0);
        return {
          full: false,
          upserts: eventsOf(resources, options.known),
          deletions: cancelled.flatMap(({ href }) => stored.get(remoteAddressKey(href))?.remoteIds ?? []),
          nextSyncState: { syncToken: unread > 0 ? cursor.syncToken : delta.syncToken, ctag: calendar.ctag },
        };
      }
    }
    return fullFetch(session, url, options.window, options.known);
  }
  if (cursor?.ctag && cursor.ctag === calendar.ctag) {
    return { full: false, upserts: [], deletions: [], nextSyncState: { syncToken: null, ctag: calendar.ctag } };
  }
  return fullFetch(session, url, options.window, options.known);
}

interface LiveResource extends CalendarResourceText {
  /** `null` when the resource cannot be read as a whole. */
  parsed: ParsedResource | null;
}

/** The resource at `href`; `null` when the server no longer has it, or has all of it cancelled. */
async function fetchLiveResource(session: CalDavSession, href: URL): Promise<LiveResource | null> {
  const resource = await fetchResource(session, href);
  if (resource === null) return null;
  const parsed = parseCalendarResource(resource.text, { href: resource.href.href, etag: resource.etag });
  return parsed !== null && parsed.events.length === 0 ? null : { ...resource, parsed };
}

/**
 * Refuses a new override of an occurrence that has a live one, which no stored Event names yet and the write would
 * replace. A resource that cannot be read as a whole does not tell which occurrences have one.
 */
function requireNoLiveOverride({ parsed }: LiveResource, recurrenceId: string): void {
  if (parsed === null) throw invalidResponse("The CalDAV resource is unreadable");
  if (parsed.events.some(({ fields }) => fields.recurrenceId === recurrenceId)) {
    throw new CalendarSyncEventConflictError();
  }
}

function edited<T>(edit: () => T): T {
  try {
    return edit();
  } catch (error) {
    if (error instanceof CalendarResourceUnreadableError) throw invalidResponse("The CalDAV resource is unreadable");
    throw error;
  }
}

/** The answer of a write: every event of a resource has the resource's UID, which an override's id holds with its start. */
function answerOf(remoteId: string, href: URL, etag: string | null): PutRemoteEventResult {
  const uid = parseOverrideRemoteId(remoteId)?.[0] ?? remoteId;
  return { remoteId, href: href.href, etag, icalUid: reportedIcalUid(uid) };
}

/**
 * The event `event` of the resource `text` with the text of its override, which a new override of the day can be made
 * of; an event that is no override, and one whose text is longer than a fetch may answer, has none.
 */
function withComponent(event: RemoteEvent, text: string): RemoteEvent {
  const { recurrenceId } = event.fields;
  if (event.seriesRemoteId === null || recurrenceId === null) return event;
  let component: string | null;
  try {
    component = overrideText(text, recurrenceId);
  } catch (error) {
    // The override is written anew from the series then: a value elsewhere in the resource keeps no Event unread.
    if (!(error instanceof CalendarResourceUnreadableError)) throw error;
    logger.warn("CalDAV override unreadable; a later restore of the day is written from its series");
    return event;
  }
  return component === null || component.length > MAX_EVENT_COMPONENT_LENGTH ? event : { ...event, component };
}

/** `replaceResource`, `null` when the server refuses the object itself. */
async function replaceUnlessRefused(
  ...args: Parameters<typeof replaceResource>
): Promise<Awaited<ReturnType<typeof replaceResource>> | null> {
  try {
    return await replaceResource(...args);
  } catch (error) {
    if (error instanceof CalendarSyncProviderError && error.code === "invalidResponse") {
      logger.warn({ code: error.code }, "CalDAV server refused the kept override; writing the day from its series");
      return null;
    }
    throw error;
  }
}

/**
 * `account.serverSettings` must be set: an `imap` account has its user name there. Every method opens its own session
 * (HTTP clients closed when it settles) under the pass's `signal`.
 */
export function createCalDavAdapter(
  account: CalendarSyncAccount,
  options: CalDavAdapterOptions = {},
): CalendarSyncAdapter {
  const settings = account.serverSettings;
  if (settings === null) throw new Error(`Account ${account.accountItemId} has no mail server settings`);
  const login: CalDavLogin = { username: settings.username, password: account.credential };
  let start = caldavStartUrl({
    provider: account.provider,
    caldavUrl: settings.caldavUrl,
    address: account.primaryAddress ?? settings.username,
  });
  // Only an account with no CalDAV server stored resolves one, from its domain's well-known address.
  let resolvesServer = account.provider !== "icloud" && settings.caldavUrl === null;
  let delegatedServer: URL | null = null;
  const session = <T>(
    signal: AbortSignal,
    fn: (session: CalDavSession) => Promise<T>,
    resolveServer = false,
  ): Promise<T> =>
    withCalDavSession(
      login,
      { signal, start, resolveServer, ...(options.policy ? { policy: options.policy } : {}) },
      fn,
    );

  return {
    listCalendars: (signal) =>
      session(
        signal,
        async (s) => {
          const home = await discoverCalendarHome(s, start);
          const server = s.delegatedServer();
          if (server !== null) {
            // The rest of the pass, and every pass once the job stored it, starts at the delegated server.
            start = server;
            delegatedServer = server;
            resolvesServer = false;
          }
          return listCalendarCollections(s, home);
        },
        resolvesServer,
      ),

    delegatedServerUrl: () => delegatedServer?.href ?? null,

    fetchChanges: (calendar, cursor, { window, signal, known }) =>
      session(signal, (s) => fetchChanges(s, calendar, cursor, { window, known })),

    putEvent: (calendar, { ref: eventRef, fields, icalUid, seriesRef, createKey, component }, signal) =>
      session(signal, async (s) => {
        const url = calendarUrl(calendar);
        // A new override is written into its series' resource, which then holds it as one more VEVENT.
        const ref = eventRef ?? (fields.recurrenceId !== null ? (seriesRef ?? null) : null);
        if (ref === null) {
          if (fields.recurrenceId !== null) {
            throw new Error("An override is written into its series' resource, which needs the series' address");
          }
          // The resource's name is always generated (a UID may hold characters no path segment should), from the
          // local Event when there is one, so that a repeated create meets the resource the first one made.
          const name = createKey ? createdResourceName(createKey) : randomUUID();
          const uid = icalUid || name;
          const href = new URL(`${name}.ics`, url);
          const outcome = await createResource(s, href, serializeNewResource(uid, fields));
          if (outcome.kind === "written") return answerOf(uid, href, outcome.etag);
          if (!createKey) throw new CalendarSyncEventConflictError();
          // The resource of an earlier attempt: these fields are written onto it, also when it is cancelled there.
          const existing = await fetchResource(s, href);
          if (existing === null) throw new CalendarSyncEventConflictError();
          const { text, remoteId } = edited(() => updateResource(existing.text, fields));
          const replaced = await replaceResource(s, href, text, existing.etag);
          if (replaced.kind !== "written") throw new CalendarSyncEventConflictError();
          return answerOf(remoteId, href, replaced.etag);
        }
        const href = eventHref(ref);
        const current = await fetchLiveResource(s, href);
        if (current === null || (ref.etag !== null && current.etag !== ref.etag)) {
          throw new CalendarSyncEventConflictError();
        }
        if (eventRef === null && fields.recurrenceId !== null) requireNoLiveOverride(current, fields.recurrenceId);
        if (component) {
          const { text, remoteId } = edited(() => updateResource(current.text, fields, component));
          const outcome = await replaceUnlessRefused(s, href, text, current.etag);
          if (outcome !== null) {
            if (outcome.kind !== "written") throw new CalendarSyncEventConflictError();
            return answerOf(remoteId, href, outcome.etag);
          }
          // The server does not take the object with what the override had: the day is written from the series.
        }
        const { text, remoteId } = edited(() => updateResource(current.text, fields));
        const outcome = await replaceResource(s, href, text, current.etag);
        if (outcome.kind !== "written") throw new CalendarSyncEventConflictError();
        return answerOf(remoteId, href, outcome.etag);
      }),

    getEvent: (_calendar, ref, { signal }) =>
      session(signal, async (s) => {
        const current = await fetchResource(s, eventHref(ref));
        if (current === null) return null;
        const parsed = parseCalendarResource(current.text, { href: current.href.href, etag: current.etag });
        if (parsed === null) throw invalidResponse("The CalDAV resource is unreadable");
        const event = parsed.events.find(({ remoteId }) => remoteId === ref.remoteId) ?? null;
        // The series comes first; its ETag is the whole resource's, whose overrides the answer does not name.
        const holdsOverrides = event !== null && event.seriesRemoteId === null && parsed.events.length > 1;
        if (holdsOverrides) return { ...event, hasUnreadOverrides: true };
        return event === null ? null : withComponent(event, current.text);
      }),

    // The attendee's PARTSTAT written to the resource: a server with scheduling (RFC 6638) sends the organizer the
    // reply itself.
    respondToInvitation: (_calendar, ref, { response, attendeeEmails, occurrence }, signal) =>
      session(signal, async (s) => {
        const href = eventHref(ref);
        const current = await fetchLiveResource(s, href);
        if (current === null) return "gone";
        const addresses = new Set(attendeeEmails.map((email) => email.toLowerCase()));
        const recurrenceId = occurrence?.recurrenceId ?? null;
        const text = edited(() => setAttendeeParticipation(current.text, addresses, PARTSTATS[response], recurrenceId));
        if (text === null)
          throw new CalendarSyncWriteUnsupportedError("The account is no attendee of the CalDAV Event");
        const outcome = await replaceResource(s, href, text, current.etag);
        if (outcome.kind === "conflict") throw new CalendarSyncEventConflictError();
        return outcome.kind === "gone" ? "gone" : "answered";
      }),

    changeAttendees: (_calendar, ref, { add, remove, ownAddresses, asGuest, occurrence }, signal) =>
      session(signal, async (s) => {
        const organizer = ownAddresses[0];
        if (asGuest || organizer === undefined) {
          throw new CalendarSyncWriteUnsupportedError("Only the organizer changes the attendees of a CalDAV Event");
        }
        const href = eventHref(ref);
        const current = await fetchLiveResource(s, href);
        if (current === null) return "gone";
        const recurrenceId = occurrence?.recurrenceId ?? null;
        const text = edited(() => changeAttendeeList(current.text, { add, remove, organizer, recurrenceId }));
        if (text === null) return "changed";
        const outcome = await replaceResource(s, href, text, current.etag);
        if (outcome.kind === "conflict") throw new CalendarSyncEventConflictError();
        return outcome.kind === "gone" ? "gone" : "changed";
      }),

    deleteEvent: (_calendar, ref, signal) =>
      session(signal, async (s) => {
        const href = eventHref(ref);
        const occurrence = parseOverrideRemoteId(ref.remoteId);
        if (occurrence === null) {
          const outcome = await deleteResource(s, href, ref.etag);
          if (outcome.kind === "conflict") throw new CalendarSyncEventConflictError();
          return;
        }
        // An override lives in its series' resource: the occurrence is cancelled there, not the resource deleted.
        const current = await fetchLiveResource(s, href);
        if (current === null) return;
        if (ref.etag !== null && current.etag !== ref.etag) throw new CalendarSyncEventConflictError();
        const text = edited(() => removeOccurrence(current.text, occurrence[1]));
        const outcome = await replaceResource(s, href, text, current.etag);
        if (outcome.kind === "conflict") throw new CalendarSyncEventConflictError();
      }),
  };
}
