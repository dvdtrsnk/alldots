import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createUser } from "../auth/usersStore.js";
import {
  CalendarSyncEventConflictError,
  CalendarSyncProviderError,
  CalendarSyncReauthorizationRequiredError,
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAccount,
  type CalendarSyncAdapter,
  type RemoteCalendar,
  type RemoteEvent,
  type RemoteEventFields,
  type RemoteEventRef,
} from "../calendar/sync/adapter.js";
import { CALENDAR_SYNC_ADAPTERS } from "../calendar/sync/adapters/index.js";
import { createCalDavAdapter } from "../calendar/sync/adapters/caldav/caldavAdapter.js";
import { verifyCalDavServer } from "../calendar/sync/adapters/caldav/caldavConnectVerification.js";
import {
  CalDavAuthFailedError,
  CalDavServerInvalidError,
  CalDavServerUnreachableError,
} from "../calendar/sync/adapters/caldav/caldavErrors.js";
import { discoverCalendarHome, fetchResources } from "../calendar/sync/adapters/caldav/caldavClient.js";
import { overrideRemoteId } from "../calendar/sync/adapters/caldav/caldavIcal.js";
import {
  allowsWellKnownDelegation,
  caldavCredentialScope,
  withCalDavSession,
} from "../calendar/sync/adapters/caldav/caldavHttp.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import {
  listEventRemoteStates,
  listSyncedAccountCalendars,
  resolveCalendarSyncIds,
  type CalendarSyncIds,
} from "../calendar/sync/calendarSyncStore.js";
import { ensureEventPage } from "../calendar/eventPages.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { itemDeleteWithClient } from "../chokePoint/itemTrash.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { storeCredential } from "../credentials/externalCredentialsStore.js";
import { withTransaction } from "../db/pool.js";
import { ensureMailAccountSyncState } from "../mail/mailAccountSyncStateStore.js";
import { writeMailboxAddresses } from "../mail/mailboxAddresses.js";
import { getMailServerSettings, upsertMailServerSettings } from "../mail/mailServerSettingsStore.js";
import type { OutboundAddressPolicy } from "../net/outboundAddressPolicy.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { seedSystem } from "../seed/seedSystem.js";
import { calendarResource, veventsOf } from "../testSupport/calDavSeries.js";
import { FakeCalDavServer } from "../testSupport/fakeCalDavServer.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const LOGIN = { username: "owner@example.test", password: "app-specific-password" };

/**
 * Plain `http:` to the IP literal 127.0.0.1 only: every DNS name is refused, so a redirect to `localhost` is refused
 * although a server listens there, which `tsdav`'s own fetch would reach.
 */
const LOOPBACK_LITERAL_POLICY: OutboundAddressPolicy = {
  isTestPolicy: true,
  protocols: ["http:"],
  allowsIpLiteral: (address) => address === "127.0.0.1",
  allowsResolvedAddress: () => false,
};

const WINDOW = { start: "2025-11-20", end: "2028-11-20" };

const lines = (...rows: string[]): string => `${rows.join("\r\n")}\r\n`;

const PRAGUE_VTIMEZONE = [
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Prague",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "TZNAME:CEST",
  "DTSTART:19700329T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "TZNAME:CET",
  "DTSTART:19701025T030000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
];

/** A weekly series in Prague with an excluded week, an override, an alarm, an organizer and an attendee. */
const STANDUP_ICS = lines(
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Example//Calendar//EN",
  ...PRAGUE_VTIMEZONE,
  "BEGIN:VEVENT",
  "UID:standup-uid",
  "DTSTAMP:20261101T080000Z",
  "SUMMARY:Standup",
  "LOCATION:Room 4",
  "DESCRIPTION:Daily notes",
  "DTSTART;TZID=Europe/Prague:20261118T090000",
  "DTEND;TZID=Europe/Prague:20261118T091500",
  "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=10",
  "EXDATE;TZID=Europe/Prague:20261202T090000",
  "ORGANIZER;CN=Boss:mailto:boss@example.test",
  "ATTENDEE;CN=Owner;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION:mailto:owner@example.test",
  "X-CUSTOM-FLAG:kept",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "DESCRIPTION:Standup",
  "TRIGGER:-PT15M",
  "END:VALARM",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:standup-uid",
  "DTSTAMP:20261101T080000Z",
  "RECURRENCE-ID;TZID=Europe/Prague:20261125T090000",
  "SUMMARY:Standup (late)",
  "DTSTART;TZID=Europe/Prague:20261125T100000",
  "DTEND;TZID=Europe/Prague:20261125T101500",
  "END:VEVENT",
  "END:VCALENDAR",
);

const NEW_YEAR_ICS = lines(
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Example//Calendar//EN",
  "BEGIN:VEVENT",
  "UID:new-year-uid",
  "DTSTAMP:20261101T080000Z",
  "SUMMARY:New Year",
  "DTSTART;VALUE=DATE:20270101",
  "DTEND;VALUE=DATE:20270102",
  "END:VEVENT",
  "END:VCALENDAR",
);

const singleIcs = (uid: string, summary: string): string =>
  lines(
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Example//Calendar//EN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTAMP:20261101T080000Z",
    `SUMMARY:${summary}`,
    "DTSTART:20261126T110000Z",
    "DTEND:20261126T120000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  );

const TODO_ICS = lines(
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Example//Calendar//EN",
  "BEGIN:VTODO",
  "UID:todo-uid",
  "SUMMARY:Buy milk",
  "END:VTODO",
  "END:VCALENDAR",
);

/** The resource with its first VEVENT cancelled, in a spelling a parser has to accept. */
function cancelled(text: string): string {
  return text.replace("BEGIN:VEVENT\r\n", "BEGIN:VEVENT\r\nSTATUS:cancelled\r\n");
}

const EXDATE_LINE = "EXDATE;TZID=Europe/Prague:20261202T090000";
/** The series cancelled, its override not. */
const CANCELLED_SERIES_ICS = cancelled(STANDUP_ICS);
/** The override cancelled, with a property the sync does not model. */
const CANCELLED_DAY_ICS = STANDUP_ICS.replace(
  "SUMMARY:Standup (late)\r\n",
  "SUMMARY:Standup (late)\r\nSTATUS:CANCELLED\r\nX-CANCEL-REASON:holiday\r\n",
);

const STANDUP_FIELDS = {
  name: "Standup",
  date: "2026-11-18",
  endDate: null,
  timeFrom: "09:00",
  timeTo: "09:15",
  timeZone: "Europe/Prague",
  recurrenceRule: "FREQ=WEEKLY;COUNT=10;BYDAY=WE",
  exceptionDates: ["2026-12-02T09:00"],
  recurrenceId: null,
  place: "Room 4",
  description: "Daily notes",
  url: null,
  alertMinutes: 15,
};

const LATE_STANDUP_FIELDS = {
  name: "Standup (late)",
  date: "2026-11-25",
  endDate: null,
  timeFrom: "10:00",
  timeTo: "10:15",
  timeZone: "Europe/Prague",
  recurrenceRule: null,
  exceptionDates: null,
  recurrenceId: "2026-11-25T09:00",
  place: null,
  description: null,
  url: null,
  alertMinutes: null,
};

let server: FakeCalDavServer;

function account(caldavUrl: string, overrides: Partial<CalendarSyncAccount> = {}): CalendarSyncAccount {
  return {
    accountItemId: "00000000-0000-4000-8000-000000000001",
    provider: "generic",
    syncMode: "imap",
    primaryAddress: LOGIN.username,
    credential: LOGIN.password,
    serverSettings: { username: LOGIN.username, caldavUrl },
    tenantTimeZone: "Europe/Prague",
    ...overrides,
  };
}

function adapter(overrides: Partial<CalendarSyncAccount> = {}, caldavUrl = `${server.origin}/.well-known/caldav`) {
  return createCalDavAdapter(account(caldavUrl, overrides), { policy: LOOPBACK_LITERAL_POLICY });
}

const signal = (): AbortSignal => AbortSignal.timeout(30_000);

const fetchOptions = (known: readonly RemoteEventRef[] = []) => ({ window: WINDOW, signal: signal(), known });

async function calendarNamed(caldav: CalendarSyncAdapter, name: string): Promise<RemoteCalendar> {
  const found = (await caldav.listCalendars(signal())).find((calendar) => calendar.name === name);
  if (!found) throw new Error(`no calendar ${name}`);
  return found;
}

function byRemoteId(events: RemoteEvent[]): Map<string, RemoteEvent> {
  return new Map(events.map((event) => [event.remoteId, event]));
}

function eventNamed(events: RemoteEvent[], name: string): RemoteEvent {
  const found = events.find((event) => event.fields.name === name);
  if (!found) throw new Error(`no event ${name}`);
  return found;
}

/** The resource's content lines with the given names, unfolded. */
function propertyLines(text: string, names: string[]): string[] {
  return text
    .replace(/\r\n[ \t]/g, "")
    .split("\r\n")
    .filter((line) => names.some((name) => line.startsWith(`${name}:`) || line.startsWith(`${name};`)));
}

/** The resource without its last VEVENT, which in `STANDUP_ICS` is the override. */
function withoutLastVevent(text: string): string {
  const start = text.lastIndexOf("BEGIN:VEVENT\r\n");
  const end = text.indexOf("END:VEVENT\r\n", start) + "END:VEVENT\r\n".length;
  return text.slice(0, start) + text.slice(end);
}

/** The resource without its first VEVENT, which in `STANDUP_ICS` is the series. */
function withoutFirstVevent(text: string): string {
  const start = text.indexOf("BEGIN:VEVENT\r\n");
  const end = text.indexOf("END:VEVENT\r\n", start) + "END:VEVENT\r\n".length;
  return text.slice(0, start) + text.slice(end);
}

function refsOf(events: readonly RemoteEvent[]): RemoteEventRef[] {
  return events.map(({ remoteId, href, etag }) => ({ remoteId, href, etag }));
}

/** The bytes that are still referenced, large strings included, which are counted outside the heap. */
async function memoryInUse(): Promise<number> {
  setFlagsFromString("--expose-gc");
  // What an ended request still holds is let go only with the next turns of the event loop.
  for (let round = 0; round < 3; round += 1) {
    await delay(50);
    runInNewContext("gc()");
  }
  const { heapUsed, external } = process.memoryUsage();
  return heapUsed + external;
}

function multigetHrefsSince(index: number): string[] {
  return server.requests.slice(index).flatMap((request) => request.hrefs);
}

function requestsSince(index: number): string[] {
  return server.requests.slice(index).map((request) => `${request.method} ${request.report ?? request.path}`);
}

async function listen(handler: () => void): Promise<{ server: Server; port: number }> {
  const listening = createServer((_req, res) => {
    handler();
    res.end();
  });
  await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
  const address = listening.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return { server: listening, port: address.port };
}

async function closeServer(listening: Server): Promise<void> {
  listening.closeAllConnections();
  await new Promise<void>((resolve) => listening.close(() => resolve()));
}

beforeEach(async () => {
  server = new FakeCalDavServer(LOGIN);
  await server.start();
  server.addCalendar("work", {
    displayName: "Work",
    color: "#FF2968FF",
    privileges: ["read", "write"],
    components: ["VEVENT", "VTODO"],
  });
  server.addCalendar("holidays", { displayName: "Holidays", color: "#1BADF8", privileges: ["read"], components: [] });
  server.addCalendar("tasks", { displayName: "Tasks", color: null, privileges: ["all"], components: ["VTODO"] });
  server.putResource("work", "standup.ics", STANDUP_ICS);
  server.putResource("work", "lunch.ics", singleIcs("lunch-uid", "Lunch"));
  server.putResource("work", "todo.ics", TODO_ICS);
  server.putResource("holidays", "new-year.ics", NEW_YEAR_ICS);
});

afterEach(async () => {
  await server.close();
});

describe("CalDAV adapter against a fake server", () => {
  it("is the production adapter of password accounts", () => {
    expect(CALENDAR_SYNC_ADAPTERS.imap).toBeTypeOf("function");
  });

  it("discovers the calendar home through the well-known redirect and lists Event calendars", async () => {
    const calendars = await adapter().listCalendars(signal());
    expect(calendars).toEqual([
      {
        remoteId: "/calendars/owner/work/",
        url: `${server.origin}/calendars/owner/work/`,
        name: "Work",
        color: "#FF2968",
        readOnly: false,
        ctag: expect.any(String),
      },
      {
        remoteId: "/calendars/owner/holidays/",
        url: `${server.origin}/calendars/owner/holidays/`,
        name: "Holidays",
        color: "#1BADF8",
        readOnly: true,
        ctag: expect.any(String),
      },
    ]);
    expect(server.requests.slice(0, 2).map((request) => request.path)).toEqual(["/.well-known/caldav", "/"]);
  });

  it("refuses a calendar listing that is no multistatus instead of reading it as no calendars", async () => {
    server.plainPages.add("/calendars/owner/");
    await expect(adapter().listCalendars(signal())).rejects.toMatchObject({ code: "invalidResponse" });
  });

  it("reads a full calendar: the series with its zone, exclusions, alarm and people, its override, an all-day Event", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const changes = await caldav.fetchChanges(work, null, fetchOptions());
    expect(changes.full).toBe(true);
    expect(changes.deletions).toEqual([]);
    expect(changes.nextSyncState).toEqual({ syncToken: expect.stringContaining("/sync/"), ctag: work.ctag });
    const events = byRemoteId(changes.upserts);
    expect([...events.keys()].sort()).toEqual(['["standup-uid","2026-11-25T09:00"]', "lunch-uid", "standup-uid"]);
    expect(events.get("standup-uid")).toEqual({
      remoteId: "standup-uid",
      href: `${server.origin}/calendars/owner/work/standup.ics`,
      etag: server.resource("work", "standup.ics")?.etag,
      seriesRemoteId: null,
      fields: STANDUP_FIELDS,
      organizer: { email: "boss@example.test", name: "Boss", role: null, status: null },
      attendees: [{ email: "owner@example.test", name: "Owner", role: "REQ-PARTICIPANT", status: "NEEDS-ACTION" }],
      icalUid: "standup-uid",
      sequence: null,
    });
    expect(events.get('["standup-uid","2026-11-25T09:00"]')).toMatchObject({
      seriesRemoteId: "standup-uid",
      fields: LATE_STANDUP_FIELDS,
    });
    expect(events.get("lunch-uid")?.fields).toMatchObject({
      date: "2026-11-26",
      timeFrom: "11:00",
      timeTo: "12:00",
      timeZone: "UTC",
    });

    const holidays = await calendarNamed(caldav, "Holidays");
    const allDay = await caldav.fetchChanges(holidays, null, fetchOptions());
    expect(allDay.upserts.map((event) => event.fields)).toEqual([
      expect.objectContaining({ name: "New Year", date: "2027-01-01", endDate: null, timeFrom: null, timeZone: null }),
    ]);
  });

  it("fetches a changed Event through sync-collection and multiget only", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const first = await caldav.fetchChanges(work, null, fetchOptions());
    server.putResource("work", "lunch.ics", singleIcs("lunch-uid", "Lunch with Peter"));
    const before = server.requests.length;
    const changes = await caldav.fetchChanges(work, first.nextSyncState, fetchOptions());
    expect(changes.full).toBe(false);
    expect(changes.deletions).toEqual([]);
    expect(changes.upserts.map((event) => [event.remoteId, event.fields.name])).toEqual([
      ["lunch-uid", "Lunch with Peter"],
    ]);
    expect(changes.nextSyncState.syncToken).not.toBe(first.nextSyncState.syncToken);
    expect(requestsSince(before)).toEqual(["REPORT sync-collection", "REPORT calendar-multiget"]);
  });

  it.each([
    ["a deleted resource", () => server.deleteResource("work", "lunch.ics"), ["standup-uid"]],
    [
      "a changed series",
      () => server.putResource("work", "standup.ics", STANDUP_ICS.replace("SUMMARY:Standup\r\n", "SUMMARY:Sync\r\n")),
      ["lunch-uid", "standup-uid"],
    ],
    ["an expired token", () => server.expireSyncTokens("work"), ["lunch-uid", "standup-uid"]],
  ])("reads the whole calendar again after %s", async (_label, change, masters) => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const first = await caldav.fetchChanges(work, null, fetchOptions());
    change();
    const changes = await caldav.fetchChanges(work, first.nextSyncState, fetchOptions());
    expect(changes.full).toBe(true);
    expect(
      changes.upserts
        .filter((event) => event.seriesRemoteId === null)
        .map((event) => event.remoteId)
        .sort(),
    ).toEqual(masters);
  });

  it("falls back to the ctag and the resources' ETags on a server without sync-collection", async () => {
    server.syncCollectionSupported = false;
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const first = await caldav.fetchChanges(work, null, fetchOptions());
    expect(first.nextSyncState).toEqual({ syncToken: null, ctag: work.ctag });
    expect(first.upserts.map((event) => event.remoteId).sort()).toEqual([
      '["standup-uid","2026-11-25T09:00"]',
      "lunch-uid",
      "standup-uid",
    ]);

    let before = server.requests.length;
    const unchanged = await caldav.fetchChanges(work, first.nextSyncState, fetchOptions(refsOf(first.upserts)));
    expect(unchanged).toEqual({ full: false, upserts: [], deletions: [], nextSyncState: first.nextSyncState });
    expect(requestsSince(before)).toEqual([]);

    server.putResource("work", "lunch.ics", singleIcs("lunch-uid", "Lunch moved"));
    const relisted = await calendarNamed(caldav, "Work");
    expect(relisted.ctag).not.toBe(work.ctag);
    before = server.requests.length;
    const changed = await caldav.fetchChanges(relisted, first.nextSyncState, fetchOptions(refsOf(first.upserts)));
    expect(changed).toMatchObject({
      full: false,
      deletions: [],
      nextSyncState: { syncToken: null, ctag: relisted.ctag },
    });
    expect(changed.upserts.map((event) => [event.remoteId, event.fields.name])).toEqual([["lunch-uid", "Lunch moved"]]);
    expect(requestsSince(before)).toEqual([
      "PROPFIND /calendars/owner/work/",
      "PROPFIND /calendars/owner/work/",
      "REPORT calendar-multiget",
    ]);
    // The task holds no Event and is stored nowhere, so it is read again with the changed resource.
    expect(multigetHrefsSince(before)).toEqual(["/calendars/owner/work/lunch.ics", "/calendars/owner/work/todo.ics"]);
  });

  describe("on a server like Purelymail: no ctag, no sync-token, no VEVENT filter without a time-range", () => {
    beforeEach(() => {
      server.behaveLikePurelymail();
      server.deleteResource("work", "todo.ics");
    });

    const SERIES_AND_LUNCH = ['["standup-uid","2026-11-25T09:00"]', "lunch-uid", "standup-uid"];

    it("lists every resource by PROPFIND and reads it by multiget, asking the server to filter nothing", async () => {
      const caldav = adapter();
      const work = await calendarNamed(caldav, "Work");
      expect(work.ctag).toBeNull();
      const before = server.requests.length;
      const first = await caldav.fetchChanges(work, null, fetchOptions());
      expect(first).toMatchObject({ full: false, deletions: [], nextSyncState: { syncToken: null, ctag: null } });
      expect(first.upserts.map((event) => event.remoteId).sort()).toEqual(SERIES_AND_LUNCH);
      expect(requestsSince(before)).toEqual([
        "PROPFIND /calendars/owner/work/",
        "PROPFIND /calendars/owner/work/",
        "REPORT calendar-multiget",
      ]);
    });

    it("reads no resource again while every ETag is unchanged", async () => {
      const caldav = adapter();
      const work = await calendarNamed(caldav, "Work");
      const first = await caldav.fetchChanges(work, null, fetchOptions());
      const before = server.requests.length;
      const again = await caldav.fetchChanges(work, first.nextSyncState, fetchOptions(refsOf(first.upserts)));
      expect(again).toEqual({ full: false, upserts: [], deletions: [], nextSyncState: first.nextSyncState });
      expect(requestsSince(before)).toEqual(["PROPFIND /calendars/owner/work/", "PROPFIND /calendars/owner/work/"]);
    });

    describe("a series and its day that two resources hold", () => {
      const COPY_ICS = STANDUP_ICS.replaceAll("20261125", "20261209");
      const MASTER = "standup-uid";
      const DAY = '["standup-uid","2026-11-25T09:00"]';
      const COPY_DAY = '["standup-uid","2026-12-09T09:00"]';
      const addressOf = (file: string) => `${server.origin}/calendars/owner/work/${file}`;
      const refs = (file: string, etag: string | null, ...remoteIds: string[]) =>
        remoteIds.map((remoteId) => ({ remoteId, href: addressOf(file), etag }));

      async function changesFor(known: readonly RemoteEventRef[]) {
        const caldav = adapter();
        const work = await calendarNamed(caldav, "Work");
        const changes = await caldav.fetchChanges(work, { syncToken: null, ctag: null }, fetchOptions(known));
        const events = changes.upserts.filter(({ remoteId }) => remoteId.includes(MASTER));
        return {
          events: events.map(({ remoteId, href }) => [remoteId, href]),
          deletions: changes.deletions,
        };
      }

      beforeEach(() => server.putResource("work", "copy.ics", COPY_ICS));

      it.each([
        ["standup.ics", DAY],
        ["copy.ics", COPY_DAY],
      ])("come from the resource they are stored from (%s) when both are read", async (file, day) => {
        expect(await changesFor(refs(file, null, MASTER, day))).toEqual({
          events: [
            [MASTER, addressOf(file)],
            [day, addressOf(file)],
          ],
          deletions: [],
        });
      });

      /** Which Events of the series are stored from which resource after each of the steps, a pass after every one. */
      async function storedAfter(steps: readonly { change?: () => void; withoutEtags?: boolean }[]): Promise<string[]> {
        const caldav = adapter();
        const work = await calendarNamed(caldav, "Work");
        let known: RemoteEventRef[] = [];
        const seen: string[] = [];
        for (const { change, withoutEtags = false } of steps) {
          change?.();
          const compared = withoutEtags ? known.map((ref) => ({ ...ref, etag: null })) : known;
          const answer = await caldav.fetchChanges(work, { syncToken: null, ctag: null }, fetchOptions(compared));
          const upserts = refsOf(answer.upserts);
          const replaced = new Set([...answer.deletions, ...upserts.map(({ remoteId }) => remoteId)]);
          known = [...known.filter(({ remoteId }) => !replaced.has(remoteId)), ...upserts];
          const series = known.filter(({ remoteId }) => remoteId.includes(MASTER));
          seen.push(
            series
              .map(({ remoteId, href }) => `${remoteId} ${href?.split("/").at(-1)}`)
              .sort()
              .join(", "),
          );
        }
        return seen;
      }

      const removeCopy = () => server.deleteResource("work", "copy.ics");
      const putCopy = () => void server.putResource("work", "copy.ics", COPY_ICS);
      const changeCopy = () =>
        void server.putResource("work", "copy.ics", COPY_ICS.replace("SUMMARY:Standup", "SUMMARY:Copy"));
      const FIRST = `${DAY} standup.ics, ${MASTER} standup.ics`;
      const COPY = `${COPY_DAY} copy.ics, ${MASTER} copy.ics`;

      it("stay with their resource over several passes, also when the other one changes", async () => {
        expect(
          await storedAfter([
            { change: removeCopy },
            { change: putCopy },
            {},
            { withoutEtags: true },
            { change: changeCopy },
            { change: changeCopy, withoutEtags: true },
            {},
          ]),
        ).toEqual(Array.from({ length: 7 }, () => FIRST));
      });

      it.each([
        ["is deleted", () => void server.deleteResource("work", "standup.ics")],
        ["holds a task instead", () => void server.putResource("work", "standup.ics", TODO_ICS)],
        [
          "is cancelled",
          () =>
            void server.putResource(
              "work",
              "standup.ics",
              STANDUP_ICS.replaceAll("SUMMARY:", "STATUS:CANCELLED\r\nSUMMARY:"),
            ),
        ],
      ])("go to the other resource and stay there when theirs %s", async (_label, change) => {
        for (const withoutEtags of [false, true]) {
          server.putResource("work", "standup.ics", STANDUP_ICS);
          removeCopy();
          expect(
            await storedAfter([{}, { change: putCopy }, { change, withoutEtags }, {}, { withoutEtags: true }]),
          ).toEqual([FIRST, FIRST, COPY, COPY, COPY]);
        }
      });

      it("do not get back a day that was set back in their resource and is changed only in the other", async () => {
        const setBack = () => void server.putResource("work", "standup.ics", withoutLastVevent(STANDUP_ICS));
        const alone = `${MASTER} standup.ics`;
        const sameDayInCopy = () => void server.putResource("work", "copy.ics", STANDUP_ICS);
        const changedDayInCopy = () =>
          void server.putResource("work", "copy.ics", STANDUP_ICS.replace("Standup (late)", "Standup (later)"));
        expect(
          await storedAfter([
            { change: removeCopy },
            { change: sameDayInCopy },
            { change: setBack, withoutEtags: true },
            { change: changedDayInCopy },
            { change: changedDayInCopy, withoutEtags: true },
            {},
          ]),
        ).toEqual([FIRST, FIRST, alone, alone, alone, alone]);
      });

      it("come from the first when none is stored", async () => {
        const { events } = await changesFor([]);
        expect(events.map(([remoteId]) => remoteId)).toEqual([MASTER, DAY]);
        expect(new Set(events.map(([, href]) => href)).size).toBe(1);
      });
    });

    it.each([
      [
        "an Event created",
        () => server.putResource("work", "dinner.ics", singleIcs("dinner-uid", "Dinner")),
        { upserts: ["dinner-uid"], deletions: [], read: ["dinner.ics"] },
      ],
      [
        "an Event changed",
        () => server.putResource("work", "lunch.ics", singleIcs("lunch-uid", "Lunch moved")),
        { upserts: ["lunch-uid"], deletions: [], read: ["lunch.ics"] },
      ],
      [
        "an Event deleted",
        () => server.deleteResource("work", "lunch.ics"),
        { upserts: [], deletions: ["lunch-uid"], read: [] },
      ],
      [
        "an override removed from its series",
        () => server.putResource("work", "standup.ics", withoutLastVevent(STANDUP_ICS)),
        { upserts: ["standup-uid"], deletions: ['["standup-uid","2026-11-25T09:00"]'], read: ["standup.ics"] },
      ],
      [
        "an Event replaced by a task",
        () => server.putResource("work", "lunch.ics", TODO_ICS),
        { upserts: [], deletions: ["lunch-uid"], read: ["lunch.ics"] },
      ],
      [
        "a changed series that cannot be read",
        () => server.putResource("work", "standup.ics", "not a calendar"),
        { upserts: [], deletions: [], read: ["standup.ics"] },
      ],
      [
        "a changed Event the multiget does not answer",
        () => {
          server.putResource("work", "lunch.ics", singleIcs("lunch-uid", "Lunch moved"));
          server.unansweredResources.add("lunch.ics");
        },
        { upserts: [], deletions: [], read: ["lunch.ics"] },
      ],
    ])("finds %s on the server and reads only that resource", async (_label, change, expected) => {
      const caldav = adapter();
      const work = await calendarNamed(caldav, "Work");
      const first = await caldav.fetchChanges(work, null, fetchOptions());
      change();
      const before = server.requests.length;
      const changes = await caldav.fetchChanges(work, first.nextSyncState, fetchOptions(refsOf(first.upserts)));
      expect(changes.full).toBe(false);
      expect(changes.upserts.map((event) => event.remoteId)).toEqual(expected.upserts);
      expect(changes.deletions).toEqual(expected.deletions);
      expect(multigetHrefsSince(before)).toEqual(expected.read.map((file) => `/calendars/owner/work/${file}`));
      expect(requestsSince(before).filter((request) => request.startsWith("GET"))).toEqual([]);
    });
  });

  it("round-trips a zoned series with an exclusion and an override unchanged in every modelled field", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const fetched = (await caldav.fetchChanges(work, null, fetchOptions())).upserts;
    const master = eventNamed(fetched, "Standup");
    const override = eventNamed(fetched, "Standup (late)");

    const written = await caldav.putEvent(work, { ref: master, fields: master.fields, base: master.fields }, signal());
    const afterMaster = server.resource("work", "standup.ics");
    expect(written).toEqual({
      remoteId: "standup-uid",
      href: master.href,
      etag: afterMaster?.etag,
      icalUid: "standup-uid",
    });
    const overrideRef = { remoteId: override.remoteId, href: override.href, etag: written.etag };
    await caldav.putEvent(work, { ref: overrideRef, fields: override.fields, base: override.fields }, signal());

    const stored = server.resource("work", "standup.ics")?.text ?? "";
    const modelled = ["DTSTART", "DTEND", "RRULE", "EXDATE", "RECURRENCE-ID", "SUMMARY", "LOCATION", "TRIGGER"];
    expect(propertyLines(stored, modelled)).toEqual(propertyLines(STANDUP_ICS, modelled));
    expect(propertyLines(stored, ["ATTENDEE", "ORGANIZER", "X-CUSTOM-FLAG", "TZID"])).toEqual(
      propertyLines(STANDUP_ICS, ["ATTENDEE", "ORGANIZER", "X-CUSTOM-FLAG", "TZID"]),
    );

    const refetched = byRemoteId((await caldav.fetchChanges(work, null, fetchOptions())).upserts);
    expect(refetched.get(master.remoteId)?.fields).toEqual(master.fields);
    expect(refetched.get(override.remoteId)?.fields).toEqual(override.fields);
  });

  it("creates a new zoned series with its own VTIMEZONE and an override that read back as written", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const created = await caldav.putEvent(
      work,
      { ref: null, fields: STANDUP_FIELDS, icalUid: "standup-0f4c@alldots" },
      signal(),
    );
    expect(created).toMatchObject({ remoteId: "standup-0f4c@alldots", icalUid: "standup-0f4c@alldots" });
    expect(created.href).toMatch(new RegExp(`^${work.url}[0-9a-f-]{36}\\.ics$`));
    const file = created.href?.slice(work.url?.length ?? 0) ?? "";
    expect(server.resource("work", file)?.text).toContain("BEGIN:VTIMEZONE");
    expect(server.resource("work", file)?.text).toContain("UID:standup-0f4c@alldots");
    const override = await caldav.putEvent(
      work,
      { ref: created, fields: LATE_STANDUP_FIELDS, base: STANDUP_FIELDS },
      signal(),
    );
    expect(override).toMatchObject({
      remoteId: JSON.stringify([created.remoteId, "2026-11-25T09:00"]),
      icalUid: "standup-0f4c@alldots",
    });

    const events = byRemoteId((await caldav.fetchChanges(work, null, fetchOptions())).upserts);
    expect(events.get(created.remoteId)?.fields).toEqual(STANDUP_FIELDS);
    expect(events.get(override.remoteId)?.fields).toEqual(LATE_STANDUP_FIELDS);
  });

  it("adds a new override to its series' resource and reads single Events back", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const series = await caldav.putEvent(work, { ref: null, fields: STANDUP_FIELDS }, signal());
    const override = await caldav.putEvent(
      work,
      { ref: null, fields: LATE_STANDUP_FIELDS, seriesRef: series, base: STANDUP_FIELDS },
      signal(),
    );
    expect(override).toMatchObject({
      remoteId: JSON.stringify([series.remoteId, "2026-11-25T09:00"]),
      href: series.href,
      icalUid: series.remoteId,
    });

    const options = { window: WINDOW, signal: signal() };
    expect((await caldav.getEvent(work, override, options))?.fields).toEqual(LATE_STANDUP_FIELDS);
    expect(await caldav.getEvent(work, { ...override, etag: null }, options)).toMatchObject({
      seriesRemoteId: series.remoteId,
    });
    await caldav.deleteEvent(work, { ...series, etag: override.etag }, signal());
    expect(await caldav.getEvent(work, series, options)).toBeNull();
  });

  describe.each([{ syncToken: true }, { syncToken: false }])(
    "resources over the response cap (a server with a sync token: $syncToken)",
    ({ syncToken }) => {
      const MIB = 1024 * 1024;
      const big = (uid: string, bytes: number, name = "Big") =>
        singleIcs(uid, name).replace(
          "END:VEVENT",
          `ATTACH;ENCODING=BASE64;VALUE=BINARY:${"QUJD".repeat(bytes / 4)}\r\nEND:VEVENT`,
        );

      beforeEach(() => {
        if (!syncToken) server.behaveLikePurelymail();
        server.deleteResource("work", "todo.ics");
      });

      it("are read in smaller parts when only all of them together are", async () => {
        const uids = ["big-1", "big-2", "big-3"];
        for (const uid of uids) server.putResource("work", `${uid}.ics`, big(uid, 4 * MIB));
        const caldav = adapter();
        const work = await calendarNamed(caldav, "Work");

        const changes = await caldav.fetchChanges(work, null, fetchOptions());

        const read = changes.upserts.map((event) => event.remoteId);
        expect(read).toEqual(expect.arrayContaining([...uids, "lunch-uid", "standup-uid"]));
      });

      it("are handed over answer by answer", async () => {
        const files = ["big-1.ics", "big-2.ics", "big-3.ics"];
        for (const file of files) server.putResource("work", file, big(file, 4 * MIB));
        const start = new URL(server.origin);
        const calendar = new URL(server.calendarPath("work"), start);
        const hrefs = files.map((file) => new URL(file, calendar));

        await withCalDavSession(
          LOGIN,
          { signal: signal(), start, policy: LOOPBACK_LITERAL_POLICY },
          async (session) => {
            const read = await fetchResources(session, calendar, hrefs, ({ href }) => ({
              file: href.pathname.split("/").pop(),
              requests: server.requests.length,
            }));

            // The first request asks for all three and is refused.
            expect(read).toEqual({
              resources: [
                { file: "big-1.ics", requests: 2 },
                { file: "big-2.ics", requests: 2 },
                { file: "big-3.ics", requests: 3 },
              ],
              unread: 0,
            });
          },
        );
      });

      it("are not kept with the Events read from them", async () => {
        const files = ["big-1.ics", "big-2.ics", "big-3.ics", "big-4.ics"];
        for (const file of files)
          server.putResource("work", file, big(`a-long-uid-of-${file}`, 8 * MIB, "Quarterly planning meeting"));
        const caldav = adapter();
        const work = await calendarNamed(caldav, "Work");
        // The first answer has the server itself build its texts, which it keeps.
        await caldav.fetchChanges(work, null, fetchOptions());
        const before = await memoryInUse();

        const changes = await caldav.fetchChanges(work, null, fetchOptions());

        const kept = (await memoryInUse()) - before;
        expect(changes.upserts.filter(({ remoteId }) => remoteId.startsWith("a-long-uid-of-"))).toHaveLength(4);
        expect(kept).toBeLessThan(8 * MIB);
      });

      it("are left out when one alone is, and the others are read and the cursor goes on", async () => {
        const caldav = adapter();
        const work = await calendarNamed(caldav, "Work");
        const first = await caldav.fetchChanges(work, null, fetchOptions());
        const known = refsOf(first.upserts);
        server.putResource("work", "lunch.ics", big("lunch-uid", 11 * MIB));
        server.putResource("work", "dinner.ics", singleIcs("dinner-uid", "Dinner"));

        const changes = await caldav.fetchChanges(work, first.nextSyncState, fetchOptions(known));

        expect(changes).toMatchObject({ full: false, upserts: [{ remoteId: "dinner-uid" }], deletions: [] });
        expect(changes.nextSyncState.ctag).not.toBe("");
        if (syncToken) expect(changes.nextSyncState.syncToken).not.toBe(first.nextSyncState.syncToken);
      });
    },
  );

  it("refuses a calendar whose Events are together larger than a fetch keeps, before it has read all", async () => {
    server.behaveLikePurelymail();
    const days = Array.from({ length: 90 }, (_, day) => [
      `RECURRENCE-ID:${20260101 + Math.floor(day / 28) * 100 + (day % 28)}T110000Z`,
      "DTSTART:20261126T110000Z",
      `DESCRIPTION:${"a".repeat(99_000)}`,
    ]);
    // Each a little under the response cap, so that every one is read by a request of its own.
    for (let index = 0; index < 13; index += 1) {
      server.putResource("work", `big-${index}.ics`, calendarResource(`big-${index}`, ...days));
    }
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");

    await expect(caldav.fetchChanges(work, null, fetchOptions())).rejects.toMatchObject({
      code: "invalidResponse",
      message: "The CalDAV calendar's Events are too large",
    });

    const last = server.requests.flatMap(({ hrefs }) => (hrefs.length === 1 ? hrefs : [])).at(-1);
    expect(last).toMatch(/big-11\.ics$/);
  });

  it("gives up the connection of an answer over the response cap while the session goes on", async () => {
    server.putResource("work", "big.ics", "a".repeat(20 * 1024 * 1024));
    const start = new URL(server.origin);

    await withCalDavSession(LOGIN, { signal: signal(), start, policy: LOOPBACK_LITERAL_POLICY }, async (session) => {
      const answer = session.fetch(`${server.origin}${server.calendarPath("work")}big.ics`);
      await expect(answer).rejects.toThrow("larger than the cap");
      await vi.waitFor(async () => expect(await server.openConnections()).toBe(0));
    });
  });

  it("names an Event that two resources hold once in a full fetch and in a delta of a server with a sync token", async () => {
    server.putResource("work", "copy.ics", singleIcs("lunch-uid", "Lunch"));
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const lunches = (events: readonly RemoteEvent[]) => events.filter(({ remoteId }) => remoteId === "lunch-uid");

    const first = await caldav.fetchChanges(work, null, fetchOptions());
    expect(first.full).toBe(true);
    expect(lunches(first.upserts)).toHaveLength(1);

    const [storedFrom, other] = lunches(first.upserts)[0]?.href?.endsWith("copy.ics")
      ? ["copy.ics", "lunch.ics"]
      : ["lunch.ics", "copy.ics"];
    server.putResource("work", other, singleIcs("lunch-uid", "Lunch"));
    server.putResource("work", storedFrom, singleIcs("lunch-uid", "Lunch"));
    const delta = await caldav.fetchChanges(work, first.nextSyncState, fetchOptions(refsOf(first.upserts)));
    expect(delta.full).toBe(false);
    expect(delta.upserts).toMatchObject([{ remoteId: "lunch-uid", href: lunches(first.upserts)[0]?.href }]);

    server.putResource("work", other, singleIcs("lunch-uid", "Lunch moved"));
    const otherOnly = await caldav.fetchChanges(work, delta.nextSyncState, fetchOptions(refsOf(first.upserts)));
    expect(otherOnly.upserts).toMatchObject([{ remoteId: "lunch-uid", fields: { name: "Lunch moved" } }]);
    expect(otherOnly.upserts[0]?.href).toMatch(new RegExp(`/${other}$`));
  });

  describe.each([{ etags: true }, { etags: false }])("a new override (a server with ETags: $etags)", ({ etags }) => {
    const FIELDS = { ...LATE_STANDUP_FIELDS, name: "Retro" };

    /** Writes the override of 25 November into the resource that `change` makes of `STANDUP_ICS`. */
    async function writeInto(change: (standup: string) => string) {
      server.etagsSupported = etags;
      const etag = server.putResource("work", "standup.ics", change(STANDUP_ICS));
      const caldav = adapter();
      const work = await calendarNamed(caldav, "Work");
      const seriesRef = { remoteId: "standup-uid", href: `${work.url}standup.ics`, etag: etags ? etag : null };
      const before = server.resource("work", "standup.ics");
      const requestsBefore = server.requests.length;
      const answer = await caldav
        .putEvent(work, { ref: null, fields: FIELDS, seriesRef, base: STANDUP_FIELDS }, signal())
        .catch((error: unknown) => error);
      const sent = requestsSince(requestsBefore).filter((request) => !request.startsWith("GET"));
      return { answer, sent, isUntouched: server.resource("work", "standup.ics") === before };
    }

    it("is refused as a conflict, and nothing is sent, when the occurrence has a live one", async () => {
      const { answer, sent, isUntouched } = await writeInto((standup) => standup);

      expect(answer).toBeInstanceOf(CalendarSyncEventConflictError);
      expect({ sent, isUntouched }).toEqual({ sent: [], isUntouched: true });
    });

    it.each([
      {
        what: "has a cancelled one",
        change: (standup: string) => standup.replace("SUMMARY:Standup (late)", "$&\r\nSTATUS:CANCELLED"),
      },
      { what: "has none", change: withoutLastVevent },
    ])("is written when the occurrence $what", async ({ change }) => {
      const { answer, sent } = await writeInto(change);

      expect(answer).toMatchObject({ remoteId: overrideRemoteId("standup-uid", FIELDS.recurrenceId) });
      expect(sent).toEqual([`PUT ${server.calendarPath("work")}standup.ics`]);
      const [, override = [], ...others] = veventsOf(server.resource("work", "standup.ics")?.text ?? "");
      expect(others).toEqual([]);
      expect(propertyLines(override.join("\r\n"), ["SUMMARY", "STATUS"])).toEqual(["SUMMARY:Retro"]);
    });

    it("is not sent into a resource with an event that cannot be read", async () => {
      // The override of another day, without a start.
      const { answer, sent, isUntouched } = await writeInto((standup) =>
        withoutLastVevent(standup).replace(
          "END:VCALENDAR",
          [
            "BEGIN:VEVENT",
            "UID:standup-uid",
            "RECURRENCE-ID;TZID=Europe/Prague:20261209T090000",
            "SUMMARY:Unreadable",
            "END:VEVENT",
            "END:VCALENDAR",
          ].join("\r\n"),
        ),
      );

      expect(answer).toBeInstanceOf(CalendarSyncProviderError);
      expect(answer).toMatchObject({ code: "invalidResponse" });
      expect({ sent, isUntouched }).toEqual({ sent: [], isUntouched: true });
    });
  });

  describe("a write of one day of a series with guests and what the sync does not model", () => {
    const GUESTS = [
      "ORGANIZER;CN=Owner:mailto:owner@example.test",
      "ATTENDEE;CN=Anna;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED:mailto:anna@example.test",
      "ATTENDEE;CN=Petr;ROLE=OPT-PARTICIPANT;PARTSTAT=TENTATIVE;RSVP=TRUE:mailto:petr@example.test",
    ];
    const UNMODELLED = ["SEQUENCE:3", "CLASS:PRIVATE", "X-CUSTOM-FLAG:kept"];
    const AUDIO_ALARM = ["BEGIN:VALARM", "ACTION:AUDIO", "TRIGGER:-PT1H", "END:VALARM"];
    const REVIEW = [
      "BEGIN:VEVENT",
      "UID:standup-uid",
      "DTSTAMP:20261101T080000Z",
      "SUMMARY:Review",
      "LOCATION:Room 4",
      "DESCRIPTION:Weekly notes",
      "URL:https://example.test/review",
      "DTSTART;TZID=Europe/Prague:20261118T090000",
      "DTEND;TZID=Europe/Prague:20261118T091500",
      "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=10",
      "RDATE;TZID=Europe/Prague:20261120T090000",
      EXDATE_LINE,
      ...GUESTS,
      ...UNMODELLED,
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DESCRIPTION:Review",
      "TRIGGER:-PT15M",
      "END:VALARM",
      ...AUDIO_ALARM,
      "END:VEVENT",
    ];
    const reviewIcs = (...vevents: string[][]) =>
      lines(
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Example//Calendar//EN",
        ...PRAGUE_VTIMEZONE,
        ...vevents.flat(),
        "END:VCALENDAR",
      );
    const options = () => ({ window: WINDOW, signal: signal() });

    const vevents = () => veventsOf(server.resource("work", "standup.ics")?.text ?? "");

    async function review(...events: string[][]) {
      server.putResource("work", "standup.ics", reviewIcs(...events));
      const caldav = adapter();
      const work = await calendarNamed(caldav, "Work");
      const seriesRef: RemoteEventRef = { remoteId: "standup-uid", href: `${work.url}standup.ics`, etag: null };
      const series = await caldav.getEvent(work, seriesRef, options());
      if (series === null) throw new Error("no series");
      const dayFields = (day: string, changed: Partial<RemoteEventFields>): RemoteEventFields => ({
        ...series.fields,
        date: day,
        recurrenceRule: null,
        exceptionDates: null,
        recurrenceId: `${day}T09:00`,
        ...changed,
      });
      const writeNew = (fields: RemoteEventFields) =>
        caldav.putEvent(work, { ref: null, fields, seriesRef: series, base: series.fields }, signal());
      return { caldav, work, series, dayFields, writeNew };
    }

    const EMPTY = { place: null, description: null, url: null, alertMinutes: null };

    it.each<[string, string, Partial<RemoteEventFields>]>([
      ["renames it", "2026-11-25", { name: "Retro" }],
      ["moves it", "2026-11-25", { date: "2026-11-26", timeFrom: "14:00", timeTo: "14:30" }],
      ["makes it all-day and empty", "2026-11-25", { timeFrom: null, timeTo: null, timeZone: null, ...EMPTY }],
      ["restores it although the series excludes it", "2026-12-02", {}],
    ])("%s: a new override keeps the rest of the series, which stays as it is", async (_change, day, changed) => {
      const { caldav, work, series, dayFields, writeNew } = await review(REVIEW);
      const [seriesBefore] = vevents();
      const fields = dayFields(day, changed);

      const written = await writeNew(fields);

      const [seriesAfter, override, ...others] = vevents();
      expect(others).toEqual([]);
      expect(seriesAfter).toEqual(seriesBefore);
      expect(override).toEqual(expect.arrayContaining([...GUESTS, ...UNMODELLED, ...AUDIO_ALARM]));
      expect(propertyLines((override ?? []).join("\r\n"), ["RRULE", "RDATE", "EXDATE"])).toEqual([]);
      expect(override?.filter((line) => line === "ACTION:DISPLAY")).toHaveLength(fields.alertMinutes === null ? 0 : 1);
      const read = await caldav.getEvent(work, written, options());
      expect(read).toMatchObject({
        seriesRemoteId: "standup-uid",
        organizer: series.organizer,
        attendees: series.attendees,
      });
      expect(read?.fields).toEqual(fields);
      expect((await caldav.getEvent(work, { ...series, etag: null }, options()))?.fields).toEqual(series.fields);
    });

    it.each([
      { what: "a day without the series' alert has none", first: "TRIGGER:-PT15M", alertMinutes: null, displays: 0 },
      { what: "a day with the series' alert has both", first: "TRIGGER:-PT15M", alertMinutes: 15, displays: 2 },
      {
        what: "a day of a series whose first one rings at a fixed time has both",
        first: "TRIGGER;VALUE=DATE-TIME:20261118T070000Z",
        alertMinutes: null,
        displays: 2,
      },
    ])("of the display alarms of a series, $what", async ({ first, alertMinutes, displays }) => {
      const second = ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Review", "TRIGGER:-PT2H", "END:VALARM"];
      const event = [...REVIEW.slice(0, -1), ...second, "END:VEVENT"];
      const { caldav, work, dayFields, writeNew } = await review(
        event.map((line) => (line === "TRIGGER:-PT15M" ? first : line)),
      );
      const [seriesBefore] = vevents();
      expect(seriesBefore).toContain(first);
      const fields = dayFields("2026-11-25", { name: "Retro", alertMinutes });

      const written = await writeNew(fields);

      const [series, override] = vevents();
      expect(series).toEqual(seriesBefore);
      const actions = override?.filter((line) => line.startsWith("ACTION:")).sort();
      expect(actions).toEqual(["ACTION:AUDIO", ...Array<string>(displays).fill("ACTION:DISPLAY")]);
      expect((await caldav.getEvent(work, written, options()))?.fields).toEqual(fields);
    });

    it("a second change of the day changes only what differs", async () => {
      const { caldav, work, dayFields, writeNew } = await review(REVIEW);
      const first = dayFields("2026-11-25", { name: "Retro" });
      const written = await writeNew(first);
      const [seriesBefore, before = []] = vevents();

      await caldav.putEvent(work, { ref: written, fields: { ...first, place: "Room 9" }, base: first }, signal());

      const [seriesAfter, after = []] = vevents();
      expect(seriesAfter).toEqual(seriesBefore);
      const unstamped = (vevent: string[]) => vevent.filter((line) => !/^(DTSTAMP|LAST-MODIFIED):/.test(line)).sort();
      expect(unstamped(after)).toEqual(
        unstamped(before.map((line) => (line === "LOCATION:Room 4" ? "LOCATION:Room 9" : line))),
      );
    });

    /** The VEVENT a day had in another resource, in another zone, with what the sync does not model. */
    const HAD = [
      "BEGIN:VEVENT",
      "UID:another-uid",
      "DTSTAMP:20261101T080000Z",
      "SUMMARY:Review",
      "RECURRENCE-ID;TZID=America/New_York:20261125T030000",
      "DTSTART;TZID=America/New_York:20261125T030000",
      "DTEND;TZID=America/New_York:20261125T031500",
      "X-ALT-DESC;FMTTYPE=text/html:<b>Bring the plan</b>",
      "ATTACH:https://files.example/plan.pdf",
      "ATTENDEE;CN=Guest:mailto:guest@example.test",
      "END:VEVENT",
    ];
    const HAD_ALONE = HAD.slice(7, -1);

    async function writeDayItHad(refusedText: string | null) {
      const { caldav, work, series, dayFields } = await review(REVIEW);
      server.refusedText = refusedText;
      const fields = dayFields("2026-11-25", { name: "Retro" });
      const written = await caldav.putEvent(
        work,
        { ref: null, fields, seriesRef: series, base: series.fields, component: lines(...HAD) },
        signal(),
      );
      const [, override = []] = vevents();
      return { override, fields, read: await caldav.getEvent(work, written, options()) };
    }

    it("writes a new override from the one the day had, under the UID and in the zone of its resource", async () => {
      const { override, fields, read } = await writeDayItHad(null);

      expect(override).toEqual(expect.arrayContaining(["UID:standup-uid", ...HAD_ALONE]));
      expect(override).toContain("DTSTART;TZID=Europe/Prague:20261125T090000");
      expect(override).toContain("RECURRENCE-ID;TZID=Europe/Prague:20261125T090000");
      expect(override).not.toEqual(expect.arrayContaining(GUESTS.slice(0, 1)));
      expect(read?.fields).toEqual(fields);
      expect(read?.component).toContain("ATTACH:https://files.example/plan.pdf");
    });

    it("writes nothing of a day when the server does not take the object for now", async () => {
      server.refusedStatus = 423;

      await expect(writeDayItHad("X-ALT-DESC")).rejects.toMatchObject({ code: "providerUnavailable" });

      expect(vevents()).toHaveLength(1);
    });

    it("writes the day from its series when the server refuses what the day had", async () => {
      const { override, fields, read } = await writeDayItHad("X-ALT-DESC");

      expect(override).toEqual(expect.arrayContaining(GUESTS));
      for (const line of HAD_ALONE) expect(override).not.toContain(line);
      expect(read?.fields).toEqual(fields);
    });

    it("writes a bare override into a resource without the series", async () => {
      server.putResource(
        "work",
        "standup.ics",
        reviewIcs(REVIEW.map((line) => line.replace(/^RRULE.*/, "RECURRENCE-ID;TZID=Europe/Prague:20261118T090000"))),
      );
      const caldav = adapter();
      const work = await calendarNamed(caldav, "Work");
      const seriesRef: RemoteEventRef = { remoteId: "standup-uid", href: `${work.url}standup.ics`, etag: null };

      const written = await caldav.putEvent(
        work,
        { ref: null, fields: LATE_STANDUP_FIELDS, seriesRef, base: STANDUP_FIELDS },
        signal(),
      );

      expect(vevents()).toHaveLength(2);
      const override = vevents().find((vevent) => vevent.includes("SUMMARY:Standup (late)")) ?? [];
      expect(propertyLines(override.join("\r\n"), ["ORGANIZER", "ATTENDEE", "SEQUENCE", "CLASS"])).toEqual([]);
      expect((await caldav.getEvent(work, written, options()))?.fields).toEqual(LATE_STANDUP_FIELDS);
    });
  });

  it.each([
    ["a series next to a live override", "standup-uid", STANDUP_ICS, true],
    ["a series next to a cancelled override only", "standup-uid", CANCELLED_DAY_ICS, false],
    ["a series alone", "standup-uid", withoutLastVevent(STANDUP_ICS), false],
    ["an override", overrideRemoteId("standup-uid", "2026-11-25T09:00"), STANDUP_ICS, false],
    ["an override alone", overrideRemoteId("standup-uid", "2026-11-25T09:00"), withoutFirstVevent(STANDUP_ICS), false],
  ])("says of %s whether its ETag stands for days the answer does not name", async (_case, remoteId, text, marked) => {
    server.putResource("work", "standup.ics", text);
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const ref: RemoteEventRef = { remoteId, href: `${work.url}standup.ics`, etag: null };

    const event = await caldav.getEvent(work, ref, { window: WINDOW, signal: signal() });

    expect(event?.remoteId).toBe(remoteId);
    expect(event?.hasUnreadOverrides).toBe(marked ? true : undefined);
    const listed = (await caldav.fetchChanges(work, null, fetchOptions())).upserts;
    expect(listed.filter((upsert) => upsert.hasUnreadOverrides !== undefined)).toEqual([]);
  });

  it("creates with If-None-Match and reports a 412 on a write as a conflict, not a failure", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const lunch = eventNamed((await caldav.fetchChanges(work, null, fetchOptions())).upserts, "Lunch");
    const etagBefore = server.resource("work", "lunch.ics")?.etag;

    server.refuseNextWrite = true;
    const refused = caldav.putEvent(
      work,
      { ref: lunch, fields: { ...lunch.fields, name: "Brunch" }, base: lunch.fields },
      signal(),
    );
    await expect(refused).rejects.toBeInstanceOf(CalendarSyncEventConflictError);
    await expect(refused).rejects.not.toBeInstanceOf(CalendarSyncProviderError);

    server.putResource("work", "lunch.ics", singleIcs("lunch-uid", "Lunch elsewhere"));
    await expect(
      caldav.putEvent(work, { ref: lunch, fields: { ...lunch.fields, name: "Brunch" }, base: lunch.fields }, signal()),
    ).rejects.toBeInstanceOf(CalendarSyncEventConflictError);
    await expect(caldav.deleteEvent(work, { ...lunch, etag: etagBefore ?? null }, signal())).rejects.toBeInstanceOf(
      CalendarSyncEventConflictError,
    );
    expect(server.resource("work", "lunch.ics")?.text).toContain("SUMMARY:Lunch elsewhere");

    const created = await caldav.putEvent(work, { ref: null, fields: lunch.fields }, signal());
    server.refuseNextWrite = true;
    await expect(caldav.putEvent(work, { ref: null, fields: lunch.fields }, signal())).rejects.toBeInstanceOf(
      CalendarSyncEventConflictError,
    );
    expect(server.files("work")).toContain(created.href?.slice(work.url?.length ?? 0));
    expect(server.files("work")).toHaveLength(4);
  });

  it("names a local Event's resource after it, so a repeated create writes onto the first one's resource", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const lunch = eventNamed((await caldav.fetchChanges(work, null, fetchOptions())).upserts, "Lunch");
    const createKey = randomUUID();
    const before = server.files("work").length;

    const created = await caldav.putEvent(work, { ref: null, fields: lunch.fields, createKey }, signal());
    // Its answer lost, the create is repeated with the fields changed here meanwhile.
    const repeated = await caldav.putEvent(
      work,
      { ref: null, fields: { ...lunch.fields, name: "Brunch" }, createKey },
      signal(),
    );
    expect(repeated).toEqual({
      remoteId: created.remoteId,
      href: created.href,
      etag: expect.any(String),
      icalUid: created.remoteId,
    });
    expect(created.icalUid).toBe(created.remoteId);
    expect(repeated.etag).not.toBe(created.etag);
    expect(server.files("work")).toHaveLength(before + 1);
    const name = created.href?.slice(work.url?.length ?? 0) ?? "";
    expect(server.resource("work", name)?.text).toContain("SUMMARY:Brunch");

    const other = await caldav.putEvent(work, { ref: null, fields: lunch.fields, createKey: randomUUID() }, signal());
    expect(other.href).not.toBe(created.href);
    expect(other.remoteId).not.toBe(created.remoteId);
  });

  it("answers a repeated create with the UID of the resource it writes onto, not the one it was sent with", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const lunch = eventNamed((await caldav.fetchChanges(work, null, fetchOptions())).upserts, "Lunch");
    const create = { ref: null, fields: lunch.fields, createKey: randomUUID(), icalUid: "sent-uid" };
    const created = await caldav.putEvent(work, create, signal());
    expect(created.icalUid).toBe("sent-uid");
    const file = created.href?.slice(work.url?.length ?? 0) ?? "";
    server.putResource("work", file, singleIcs("kept-uid", "Lunch"));

    expect(await caldav.putEvent(work, create, signal())).toEqual({
      remoteId: "kept-uid",
      href: created.href,
      etag: server.resource("work", file)?.etag,
      icalUid: "kept-uid",
    });
    expect(propertyLines(server.resource("work", file)?.text ?? "", ["UID"])).toEqual(["UID:kept-uid"]);
  });

  it.each([
    { what: "a UID of the longest length a sync reads", sent: "u".repeat(2048), icalUid: "u".repeat(2048) },
    { what: "no UID for a longer one", sent: "u".repeat(2049), icalUid: null },
  ])("answers a create with $what", async ({ sent, icalUid }) => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const created = await caldav.putEvent(work, { ref: null, fields: STANDUP_FIELDS, icalUid: sent }, signal());
    expect(created).toMatchObject({ remoteId: sent, icalUid });
  });

  it("deletes a single Event with If-Match and cancels one occurrence inside its series", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const events = (await caldav.fetchChanges(work, null, fetchOptions())).upserts;
    await caldav.deleteEvent(work, eventNamed(events, "Lunch"), signal());
    expect(server.resource("work", "lunch.ics")).toBeUndefined();

    await caldav.deleteEvent(work, eventNamed(events, "Standup (late)"), signal());
    const after = byRemoteId((await caldav.fetchChanges(work, null, fetchOptions())).upserts);
    expect([...after.keys()]).toEqual(["standup-uid"]);
    expect(after.get("standup-uid")?.fields.exceptionDates).toEqual(["2026-11-25T09:00", "2026-12-02T09:00"]);
  });

  it("answers an invitation by writing the account attendee's PARTSTAT, conditional on the etag", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const events = (await caldav.fetchChanges(work, null, fetchOptions())).upserts;
    const standup = eventNamed(events, "Standup");
    const etagBefore = server.resource("work", "standup.ics")?.etag;
    const answer = { response: "declined", attendeeEmails: ["OWNER@example.test"] } as const;

    expect(await caldav.respondToInvitation(work, standup, answer, signal())).toBe("answered");

    // Unfolded: iCalendar folds lines longer than 75 octets.
    const text = (server.resource("work", "standup.ics")?.text ?? "").replaceAll("\r\n ", "");
    expect(text).toMatch(/ATTENDEE;CN=Owner;ROLE=REQ-PARTICIPANT;PARTSTAT=DECLINED:mailto:owner@example.test/);
    expect(text).toContain("ORGANIZER;CN=Boss:mailto:boss@example.test");
    expect(server.resource("work", "standup.ics")?.etag).not.toBe(etagBefore);
    const reread = await caldav.getEvent(work, { ...standup, etag: null }, { window: WINDOW, signal: signal() });
    expect(reread?.attendees).toEqual([
      { email: "owner@example.test", name: "Owner", role: "REQ-PARTICIPANT", status: "DECLINED" },
    ]);

    const lunch = eventNamed(events, "Lunch");
    await expect(
      caldav.respondToInvitation(
        work,
        lunch,
        { response: "accepted", attendeeEmails: ["owner@example.test"] },
        signal(),
      ),
    ).rejects.toBeInstanceOf(CalendarSyncWriteUnsupportedError);
    server.refuseNextWrite = true;
    await expect(caldav.respondToInvitation(work, standup, answer, signal())).rejects.toBeInstanceOf(
      CalendarSyncEventConflictError,
    );
    await caldav.deleteEvent(work, lunch, signal());
    expect(await caldav.respondToInvitation(work, lunch, { response: "accepted", attendeeEmails: [] }, signal())).toBe(
      "gone",
    );
  });

  it("invites to an Event the account organizes and removes from it, conditional on the etag", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const events = (await caldav.fetchChanges(work, null, fetchOptions())).upserts;
    const lunch = eventNamed(events, "Lunch");
    const base = { remove: [], ownAddresses: ["owner@example.test"], asGuest: false };

    expect(
      await caldav.changeAttendees(
        work,
        lunch,
        { ...base, add: [{ email: "anna@example.test", name: "Anna" }] },
        signal(),
      ),
    ).toBe("changed");

    const window = { window: WINDOW, signal: signal() };
    const invited = await caldav.getEvent(work, { ...lunch, etag: null }, window);
    expect(invited?.organizer?.email).toBe("owner@example.test");
    expect(invited?.attendees).toEqual([
      { email: "anna@example.test", name: "Anna", role: "REQ-PARTICIPANT", status: "NEEDS-ACTION" },
    ]);
    const current = { ...lunch, etag: server.resource("work", "lunch.ics")?.etag ?? null };
    expect(
      await caldav.changeAttendees(work, current, { ...base, add: [], remove: ["anna@example.test"] }, signal()),
    ).toBe("changed");
    expect((await caldav.getEvent(work, { ...lunch, etag: null }, window))?.attendees).toEqual([]);

    server.refuseNextWrite = true;
    await expect(
      caldav.changeAttendees(work, current, { ...base, add: [{ email: "jiri@example.test", name: null }] }, signal()),
    ).rejects.toBeInstanceOf(CalendarSyncEventConflictError);
    await expect(
      caldav.changeAttendees(
        work,
        current,
        { ...base, asGuest: true, add: [{ email: "jiri@example.test", name: null }] },
        signal(),
      ),
    ).rejects.toBeInstanceOf(CalendarSyncWriteUnsupportedError);
    await caldav.deleteEvent(work, { ...lunch, etag: null }, signal());
    expect(
      await caldav.changeAttendees(
        work,
        current,
        { ...base, add: [{ email: "jiri@example.test", name: null }] },
        signal(),
      ),
    ).toBe("gone");
  });

  it("answers one occurrence in its override, leaving the series' answer as it was", async () => {
    const caldav = adapter();
    const work = await calendarNamed(caldav, "Work");
    const events = (await caldav.fetchChanges(work, null, fetchOptions())).upserts;
    const standup = eventNamed(events, "Standup");
    const answer = {
      response: "tentative",
      attendeeEmails: ["owner@example.test"],
      occurrence: { recurrenceId: "2026-12-09T09:00", timeZone: "Europe/Prague" },
    } as const;

    expect(await caldav.respondToInvitation(work, standup, answer, signal())).toBe("answered");

    const after = byRemoteId((await caldav.fetchChanges(work, null, fetchOptions())).upserts);
    expect(after.get("standup-uid")?.attendees[0]?.status).toBe("NEEDS-ACTION");
    expect(after.get(overrideRemoteId("standup-uid", "2026-12-09T09:00"))).toMatchObject({
      seriesRemoteId: "standup-uid",
      fields: { date: "2026-12-09", timeFrom: "09:00", timeTo: "09:15", recurrenceId: "2026-12-09T09:00" },
      attendees: [{ email: "owner@example.test", status: "TENTATIVE" }],
    });
  });

  describe("an edit of a resource that holds a value ical.js cannot read", () => {
    const UNREADABLE_STANDUP_ICS = STANDUP_ICS.replace(
      "DTEND;TZID=Europe/Prague:20261118T091500",
      "DTEND;TZID=Europe/Prague:garbage",
    );

    it.each<[string, (caldav: CalendarSyncAdapter, work: RemoteCalendar, ref: RemoteEventRef) => Promise<unknown>]>([
      [
        "an update",
        (caldav, work, ref) =>
          caldav.putEvent(work, { ref, fields: { ...STANDUP_FIELDS, name: "Daily" }, base: STANDUP_FIELDS }, signal()),
      ],
      [
        "an invitation answer",
        (caldav, work, ref) =>
          caldav.respondToInvitation(work, ref, { response: "accepted", attendeeEmails: [LOGIN.username] }, signal()),
      ],
      [
        "an occurrence's cancellation",
        (caldav, work, ref) =>
          caldav.deleteEvent(work, { ...ref, remoteId: JSON.stringify(["standup-uid", "2026-11-25T09:00"]) }, signal()),
      ],
    ])("fails %s as an unreadable resource and writes nothing", async (_case, edit) => {
      const caldav = adapter();
      const work = await calendarNamed(caldav, "Work");
      // Changed at the server after the last sync stored the Event.
      const etag = server.putResource("work", "standup.ics", UNREADABLE_STANDUP_ICS);
      const ref = { remoteId: "standup-uid", href: `${server.origin}${server.calendarPath("work")}standup.ics`, etag };
      const requestsBefore = server.requests.length;

      const error = await edit(caldav, work, ref).then(
        () => null,
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(CalendarSyncProviderError);
      expect(error).toMatchObject({ code: "invalidResponse", message: "The CalDAV resource is unreadable" });
      expect(requestsSince(requestsBefore)).toEqual([`GET ${server.calendarPath("work")}standup.ics`]);
      expect(server.resource("work", "standup.ics")).toEqual({ text: UNREADABLE_STANDUP_ICS, etag });
    });
  });

  describe("a cancelled Event the server keeps in its resource", () => {
    const cancelledStart = "2026-11-25T09:00";
    const cancelledRef = overrideRemoteId("standup-uid", cancelledStart);
    const options = () => ({ window: WINDOW, signal: signal() });

    /** The last VEVENT of the resource as the server has it, `null` without a second one. */
    function overrideText(): string | null {
      const text = (server.resource("work", "standup.ics")?.text ?? "").replace(/\r\n[ \t]/g, "");
      const vevents = text.split("BEGIN:VEVENT\r\n").slice(1);
      return vevents.length < 2 ? null : (vevents.at(-1)?.split("END:VEVENT")[0] ?? null);
    }

    async function readStandup(resource: string) {
      server.putResource("work", "standup.ics", resource);
      const caldav = adapter();
      const work = await calendarNamed(caldav, "Work");
      const events = byRemoteId((await caldav.fetchChanges(work, null, fetchOptions())).upserts);
      return { caldav, work, events };
    }

    async function cancelledDay(resource = CANCELLED_DAY_ICS) {
      const { caldav, work, events } = await readStandup(resource);
      const standup = events.get("standup-uid");
      if (!standup) throw new Error("no standup");
      return { caldav, work, standup, before: overrideText() };
    }

    it("reads a cancelled override as an exception date of its series, listed and read alone", async () => {
      const { caldav, work, events } = await readStandup(CANCELLED_DAY_ICS);
      expect([...events.keys()].sort()).toEqual(["lunch-uid", "standup-uid"]);
      const fields = { ...STANDUP_FIELDS, exceptionDates: [cancelledStart, "2026-12-02T09:00"] };
      expect(events.get("standup-uid")?.fields).toEqual(fields);
      const ref = { remoteId: "standup-uid", href: events.get("standup-uid")?.href ?? null, etag: null };
      expect((await caldav.getEvent(work, ref, options()))?.fields).toEqual(fields);
      expect(await caldav.getEvent(work, { ...ref, remoteId: cancelledRef }, options())).toBeNull();
    });

    it("names the day once when the series excludes it as well", async () => {
      const { standup } = await cancelledDay(CANCELLED_DAY_ICS.replace(EXDATE_LINE, `${EXDATE_LINE},20261125T090000`));
      expect(standup.fields.exceptionDates).toEqual([cancelledStart, "2026-12-02T09:00"]);
    });

    it.each([
      ["a cancelled series with a live override", CANCELLED_SERIES_ICS],
      ["a cancelled override without its series", withoutFirstVevent(CANCELLED_DAY_ICS)],
    ])("has no Event of %s, and answers a write to it as to one that is gone", async (_case, resource) => {
      const { caldav, work, events } = await readStandup(resource);
      expect([...events.keys()]).toEqual(["lunch-uid"]);
      const stored = server.resource("work", "standup.ics");
      const href = `${work.url}standup.ics`;
      const series = { remoteId: "standup-uid", href, etag: null };
      const override = { remoteId: cancelledRef, href, etag: null };
      const requestsBefore = server.requests.length;

      expect(await caldav.getEvent(work, series, options())).toBeNull();
      expect(await caldav.getEvent(work, override, options())).toBeNull();
      await expect(
        caldav.putEvent(
          work,
          { ref: series, fields: { ...STANDUP_FIELDS, name: "Daily" }, base: STANDUP_FIELDS },
          signal(),
        ),
      ).rejects.toBeInstanceOf(CalendarSyncEventConflictError);
      const answer = { response: "accepted", attendeeEmails: [LOGIN.username] } as const;
      expect(await caldav.respondToInvitation(work, series, answer, signal())).toBe("gone");
      const invite = { add: [{ email: "anna@example.test", name: null }], remove: [], asGuest: false };
      expect(await caldav.changeAttendees(work, series, { ...invite, ownAddresses: [LOGIN.username] }, signal())).toBe(
        "gone",
      );
      await caldav.deleteEvent(work, override, signal());

      expect(requestsSince(requestsBefore).filter((request) => !request.startsWith("GET"))).toEqual([]);
      expect(server.resource("work", "standup.ics")).toEqual(stored);
    });

    it.each<[string, Partial<RemoteEventFields>, string[]]>([
      ["a new name", { name: "Daily" }, [EXDATE_LINE]],
      [
        "another cancelled day",
        { exceptionDates: [cancelledStart, "2026-12-02T09:00", "2026-12-09T09:00"] },
        [`${EXDATE_LINE},20261209T090000`],
      ],
      ["another rule", { recurrenceRule: "FREQ=WEEKLY;COUNT=12;BYDAY=WE" }, [EXDATE_LINE]],
      ["a longer meeting", { timeTo: "09:45" }, [EXDATE_LINE]],
    ])("leaves the cancelled override as it is when the series gets %s", async (_edit, edit, exdates) => {
      const { caldav, work, standup, before } = await cancelledDay();
      const fields = { ...standup.fields, ...edit };
      const written = await caldav.putEvent(work, { ref: standup, fields, base: standup.fields }, signal());

      expect(before).toContain("STATUS:CANCELLED");
      expect(overrideText()).toBe(before);
      expect(propertyLines(server.resource("work", "standup.ics")?.text ?? "", ["EXDATE"])).toEqual(exdates);
      expect((await caldav.getEvent(work, written, options()))?.fields).toEqual(fields);
    });

    it("leaves the cancelled override as it is when another day is cancelled or the invitation answered", async () => {
      const { caldav, work, standup, before } = await cancelledDay(
        CANCELLED_DAY_ICS.replace("STATUS:CANCELLED\r\n", "STATUS:CANCELLED\r\nATTENDEE:mailto:owner@example.test\r\n"),
      );
      const other = { ...standup, remoteId: overrideRemoteId("standup-uid", "2026-12-09T09:00") };
      await caldav.deleteEvent(work, other, signal());
      const answer = { response: "accepted", attendeeEmails: [LOGIN.username] } as const;
      expect(await caldav.respondToInvitation(work, standup, answer, signal())).toBe("answered");

      expect(overrideText()).toBe(before);
      const after = await caldav.getEvent(work, standup, options());
      expect(after?.fields.exceptionDates).toEqual([cancelledStart, "2026-12-02T09:00", "2026-12-09T09:00"]);
      expect(after?.attendees[0]?.status).toBe("ACCEPTED");
    });

    it("refuses an answer and an invitation for the cancelled day", async () => {
      const { caldav, work, standup } = await cancelledDay();
      const stored = server.resource("work", "standup.ics");
      const occurrence = { recurrenceId: cancelledStart, timeZone: "Europe/Prague" };
      await expect(
        caldav.respondToInvitation(
          work,
          standup,
          { response: "accepted", attendeeEmails: [LOGIN.username], occurrence },
          signal(),
        ),
      ).rejects.toBeInstanceOf(CalendarSyncWriteUnsupportedError);
      const invite = { add: [{ email: "anna@example.test", name: null }], remove: [], asGuest: false, occurrence };
      await expect(
        caldav.changeAttendees(work, standup, { ...invite, ownAddresses: [LOGIN.username] }, signal()),
      ).rejects.toBeInstanceOf(CalendarSyncWriteUnsupportedError);
      expect(server.resource("work", "standup.ics")).toEqual(stored);
    });

    it.each<[string, Partial<RemoteEventFields>, string[]]>([
      ["its day is back in the series", { exceptionDates: ["2026-12-02T09:00"] }, [EXDATE_LINE]],
      [
        "the series starts at another time",
        { timeFrom: "11:00", timeTo: "11:15", exceptionDates: ["2026-11-25T11:00", "2026-12-02T11:00"] },
        ["EXDATE;TZID=Europe/Prague:20261125T110000,20261202T110000"],
      ],
    ])("drops the cancelled override when %s", async (_edit, edit, exdates) => {
      const { caldav, work, standup } = await cancelledDay();
      const fields = { ...standup.fields, ...edit };
      const written = await caldav.putEvent(work, { ref: standup, fields, base: standup.fields }, signal());

      expect(overrideText()).toBeNull();
      expect(propertyLines(server.resource("work", "standup.ics")?.text ?? "", ["EXDATE"])).toEqual(exdates);
      expect((await caldav.getEvent(work, written, options()))?.fields).toEqual(fields);
    });

    it("makes the cancelled override an Event again when its occurrence is written", async () => {
      const { caldav, work, standup } = await cancelledDay();
      const written = await caldav.putEvent(
        work,
        { ref: null, fields: LATE_STANDUP_FIELDS, seriesRef: standup, base: standup.fields },
        signal(),
      );
      expect(written.remoteId).toBe(cancelledRef);
      expect(server.resource("work", "standup.ics")?.text.match(/BEGIN:VEVENT/g)).toHaveLength(2);
      expect(server.resource("work", "standup.ics")?.text).not.toContain("STATUS:");
      expect((await caldav.getEvent(work, written, options()))?.fields).toEqual(LATE_STANDUP_FIELDS);
      const series = await caldav.getEvent(work, { ...standup, etag: null }, options());
      expect(series?.fields).toEqual(STANDUP_FIELDS);
    });

    it("makes a cancelled Event live again when the local Event its resource is named after is created again", async () => {
      const caldav = adapter();
      const work = await calendarNamed(caldav, "Work");
      const lunch = eventNamed((await caldav.fetchChanges(work, null, fetchOptions())).upserts, "Lunch");
      const create = { ref: null, fields: lunch.fields, createKey: randomUUID() };
      const created = await caldav.putEvent(work, create, signal());
      const file = created.href?.slice(work.url?.length ?? 0) ?? "";
      server.putResource("work", file, cancelled(server.resource("work", file)?.text ?? ""));
      expect(await caldav.getEvent(work, created, options())).toBeNull();

      const repeated = await caldav.putEvent(work, create, signal());
      expect(repeated).toMatchObject({ remoteId: created.remoteId, href: created.href });
      expect((await caldav.getEvent(work, repeated, options()))?.fields).toEqual(lunch.fields);
    });
  });

  it("answers a refused login as needing reauthorization", async () => {
    const caldav = adapter({ credential: "wrong" });
    await expect(caldav.listCalendars(signal())).rejects.toBeInstanceOf(CalendarSyncReauthorizationRequiredError);
    await expect(
      verifyCalDavServer(
        {
          caldavUrl: `${server.origin}/.well-known/caldav`,
          username: LOGIN.username,
          password: "wrong",
          resolveServer: true,
        },
        { policy: LOOPBACK_LITERAL_POLICY },
      ),
    ).rejects.toBeInstanceOf(CalDavAuthFailedError);
  });

  it("answers an address the policy refuses and an unreachable server with the same error", async () => {
    const closed = await listen(() => undefined);
    await closeServer(closed.server);
    const outcomes = await Promise.all(
      ["http://10.0.0.1/.well-known/caldav", `http://127.0.0.1:${closed.port}/.well-known/caldav`].map(async (url) => {
        const sync = await adapter({}, url)
          .listCalendars(signal())
          .then(
            () => null,
            (error: unknown) => error,
          );
        const connect = await verifyCalDavServer(
          { caldavUrl: url, ...LOGIN, resolveServer: true },
          { policy: LOOPBACK_LITERAL_POLICY },
        ).then(
          () => null,
          (error: unknown) => error,
        );
        return { sync, connect };
      }),
    );
    for (const { sync, connect } of outcomes) {
      expect(sync).toBeInstanceOf(CalendarSyncProviderError);
      expect(sync).toMatchObject({ code: "providerUnavailable", message: "The CalDAV server could not be reached" });
      expect(connect).toBeInstanceOf(CalDavServerUnreachableError);
    }
    const [refused, unreachable] = outcomes;
    expect(refused?.sync).toEqual(unreachable?.sync);
    expect(refused?.connect).toEqual(unreachable?.connect);
  });

  it("does not follow a redirect off the account's server, so tsdav never fetches by itself", async () => {
    let hits = 0;
    const target = await listen(() => {
      hits += 1;
    });
    try {
      server.redirects.set("/start/", `http://localhost:${target.port}/`);
      await expect(adapter({}, `${server.origin}/start/`).listCalendars(signal())).rejects.toMatchObject({
        code: "invalidResponse",
      });
      expect(hits).toBe(0);
      expect(server.requests.map((request) => request.path)).toEqual(["/start/"]);
    } finally {
      await closeServer(target.server);
    }
  });

  it("follows at most three redirects", async () => {
    server.redirects.set("/a/", "/b/");
    server.redirects.set("/b/", "/c/");
    server.redirects.set("/c/", "/d/");
    server.redirects.set("/d/", "/");
    await expect(adapter({}, `${server.origin}/a/`).listCalendars(signal())).rejects.toMatchObject({
      code: "invalidResponse",
    });
    server.redirects.delete("/a/");
    await expect(adapter({}, `${server.origin}/b/`).listCalendars(signal())).resolves.toHaveLength(2);
  });

  describe("the login stays with the account's server", () => {
    let other: FakeCalDavServer;

    beforeEach(async () => {
      // Another server that would accept the same login, as one that collects it would.
      other = new FakeCalDavServer(LOGIN);
      await other.start();
      other.addCalendar("work", { displayName: "Elsewhere", color: null, privileges: ["all"], components: [] });
    });

    afterEach(async () => {
      await other.close();
    });

    it("refuses a redirect to another origin before any request reaches it", async () => {
      server.redirects.set("/start/", `${other.origin}/`);
      await expect(adapter({}, `${server.origin}/start/`).listCalendars(signal())).rejects.toMatchObject({
        code: "invalidResponse",
      });
      await expect(
        verifyCalDavServer(
          { caldavUrl: `${server.origin}/start/`, ...LOGIN, resolveServer: true },
          { policy: LOOPBACK_LITERAL_POLICY },
        ),
      ).rejects.toBeInstanceOf(CalDavServerInvalidError);
      expect(other.requests).toEqual([]);
    });

    it("refuses a calendar home another origin serves and never requests it", async () => {
      server.calendarHomeOrigin = other.origin;
      await expect(adapter().listCalendars(signal())).rejects.toMatchObject({ code: "invalidResponse" });
      expect(other.requests).toEqual([]);
    });

    describe("a well-known address that delegates the account to another server", () => {
      const wellKnown = () => `${server.origin}/.well-known/caldav`;

      beforeEach(() => {
        server.redirects.set("/.well-known/caldav", `${other.origin}/`);
      });

      it("is followed at connect, which reports the server, and the login goes only there", async () => {
        await expect(
          verifyCalDavServer(
            { caldavUrl: wellKnown(), ...LOGIN, resolveServer: true },
            { policy: LOOPBACK_LITERAL_POLICY },
          ),
        ).resolves.toEqual({ delegatedServerUrl: `${other.origin}/` });
        expect(other.requests.map((request) => request.path)).toEqual(["/", "/principals/owner/"]);
        expect(other.requests.filter((request) => !request.withAuthorization)).toEqual([]);
        expect(server.requests.map((request) => request.path)).toEqual(["/.well-known/caldav"]);
      });

      it("is followed after redirects within the well-known address's origin", async () => {
        server.redirects.set("/.well-known/caldav", "/.well-known/caldav/");
        server.redirects.set("/.well-known/caldav/", `${other.origin}/`);
        await expect(
          verifyCalDavServer(
            { caldavUrl: wellKnown(), ...LOGIN, resolveServer: true },
            { policy: LOOPBACK_LITERAL_POLICY },
          ),
        ).resolves.toEqual({ delegatedServerUrl: `${other.origin}/` });
        expect(server.requests.map((request) => request.path)).toEqual(["/.well-known/caldav", "/.well-known/caldav/"]);
        expect(other.requests.map((request) => request.path)).toEqual(["/", "/principals/owner/"]);
      });

      it("refuses a second hop off the delegated server, as from www. of the domain to its provider", async () => {
        const provider = new FakeCalDavServer(LOGIN);
        await provider.start();
        try {
          other.redirects.set("/www/", `${provider.origin}/`);
          server.redirects.set("/.well-known/caldav", `${other.origin}/www/`);
          await expect(
            verifyCalDavServer(
              { caldavUrl: wellKnown(), ...LOGIN, resolveServer: true },
              { policy: LOOPBACK_LITERAL_POLICY },
            ),
          ).rejects.toBeInstanceOf(CalDavServerInvalidError);
          expect(provider.requests).toEqual([]);
        } finally {
          await provider.close();
        }
      });

      it("is refused once the account has a server, at connect and in the sync", async () => {
        await expect(
          verifyCalDavServer(
            { caldavUrl: wellKnown(), ...LOGIN, resolveServer: false },
            { policy: LOOPBACK_LITERAL_POLICY },
          ),
        ).rejects.toBeInstanceOf(CalDavServerInvalidError);
        await expect(adapter({}, wellKnown()).listCalendars(signal())).rejects.toMatchObject({
          code: "invalidResponse",
        });
        expect(other.requests).toEqual([]);
      });

      it("holds the rest of the session to the delegated server", async () => {
        const discover = () =>
          withCalDavSession(
            LOGIN,
            { signal: signal(), start: new URL(wellKnown()), resolveServer: true, policy: LOOPBACK_LITERAL_POLICY },
            (session) => discoverCalendarHome(session, new URL(wellKnown())),
          );
        // A calendar home back on the well-known address's origin is outside the delegated server.
        other.calendarHomeOrigin = server.origin;
        await expect(discover()).rejects.toMatchObject({ code: "invalidResponse" });
        // So is a second redirect of the delegated request.
        other.calendarHomeOrigin = null;
        other.redirects.set("/", `${server.origin}/back/`);
        await expect(discover()).rejects.toMatchObject({ code: "invalidResponse" });
        expect(server.requests.map((request) => request.path)).toEqual(["/.well-known/caldav", "/.well-known/caldav"]);
      });

      it("is refused to an address the outbound policy refuses, before anything reaches it", async () => {
        server.redirects.set("/.well-known/caldav", "http://10.0.0.1/");
        await expect(
          verifyCalDavServer(
            { caldavUrl: wellKnown(), ...LOGIN, resolveServer: true },
            { policy: LOOPBACK_LITERAL_POLICY },
          ),
        ).rejects.toBeInstanceOf(CalDavServerUnreachableError);
      });
    });

    it("sends the login on every request to its own server", async () => {
      const caldav = adapter();
      const work = await calendarNamed(caldav, "Work");
      await caldav.fetchChanges(work, null, fetchOptions());
      // The well-known address answers its redirect before it asks for a login.
      expect(server.requests.filter((request) => request.path !== "/.well-known/caldav").length).toBeGreaterThan(3);
      expect(
        server.requests.filter((request) => request.path !== "/.well-known/caldav" && !request.withAuthorization),
      ).toEqual([]);
    });
  });

  it.each<[string, string, string, boolean]>([
    ["the start's own origin", "https://dav.example.test/.well-known/caldav", "https://dav.example.test/cal/", true],
    ["another port of the start's host", "https://dav.example.test/", "https://dav.example.test:8443/cal/", false],
    ["another host of a generic start", "https://dav.example.test/", "https://caldav.icloud.com/", false],
    ["iCloud's per-account host", "https://caldav.icloud.com/", "https://p42-caldav.icloud.com/123/principal/", true],
    ["a look-alike of iCloud", "https://caldav.icloud.com/", "https://p42-caldav.icloud.com.example.test/", false],
    ["iCloud over plain http", "https://caldav.icloud.com/", "http://p42-caldav.icloud.com/", false],
    ["iCloud on another port", "https://caldav.icloud.com/", "https://p42-caldav.icloud.com:8443/", false],
    ["an iCloud host from a generic start", "https://dav.example.test/", "https://p42-caldav.icloud.com/", false],
  ])("scopes the login: %s", (_case, start, target, allowed) => {
    expect(caldavCredentialScope(new URL(start)).allows(new URL(target))).toBe(allowed);
  });

  it.each<[string, string, boolean]>([
    ["an https server on a DNS name", "https://caldav.provider.test/dav/", true],
    ["plain http", "http://caldav.provider.test/dav/", false],
    ["a private address literal", "https://10.0.0.1/dav/", false],
    ["a loopback address literal", "https://127.0.0.1/dav/", false],
    ["a local name", "https://caldav.local/dav/", false],
    ["another port", "https://caldav.provider.test:8443/dav/", false],
    ["an address with userinfo", "https://user:secret@caldav.provider.test/dav/", false],
  ])("lets a well-known address delegate to %s: %s", (_case, target, allowed) => {
    const production: OutboundAddressPolicy = {
      isTestPolicy: false,
      protocols: ["https:"],
      allowsResolvedAddress: () => true,
      allowsIpLiteral: () => false,
    };
    expect(allowsWellKnownDelegation(new URL(target), production)).toBe(allowed);
  });
});

describe("a calendar sync pass with the CalDAV adapter", () => {
  pinServerDay("2026-12-01");

  let admin: Pool;
  let runtime: Pool;
  let tenant: string;

  function inTenant<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return runInTenant(tenant, () => withTransaction(runtime, fn));
  }

  beforeAll(async () => {
    admin = getTestPool();
    runtime = await createRuntimeRolePool(admin, "alldots_data");
    await resetDatabase(admin);
    tenant = await createTestTenant(admin);
    await createUser(admin, {
      tenantId: tenant,
      email: "caldav-owner@example.test",
      passwordHash: "unused",
      locale: "en",
    });
    await runInTenant(tenant, () => seedSystem(runtime));
  });

  afterAll(async () => {
    await runtime.end();
  });

  const storedCaldavUrl = "https://caldav.example.test/dav/";

  async function calendarSyncIds(): Promise<CalendarSyncIds> {
    const ids = await inTenant((client) => resolveCalendarSyncIds(client));
    if (ids === null) throw new Error("no calendar databases");
    return ids;
  }

  /** A generic password account with Calendars on, whose stored CalDAV address is `caldavUrl`. */
  async function createPasswordAccount(
    ids: CalendarSyncIds,
    name: string,
    caldavUrl: string | null = storedCaldavUrl,
  ): Promise<string> {
    return inTenant(async (client) => {
      const mailbox = await createChokePoint(runtime).createItem({
        databaseId: ids.mailboxesDatabaseId,
        properties: { name, provider: "generic", mailEnabled: true, calendarsEnabled: true },
      });
      const { mailboxesDatabaseId } = ids;
      await writeMailboxAddresses(client, { mailboxesDatabaseId, mailboxItemId: mailbox.id, address: LOGIN.username });
      await storeCredential(client, {
        itemId: mailbox.id,
        credentialType: "plain_password",
        plaintext: LOGIN.password,
      });
      await upsertMailServerSettings(client, mailbox.id, {
        imap: { host: "imap.example.test", port: 993, security: "tls" },
        smtp: { host: "smtp.example.test", port: 465, security: "tls" },
        username: LOGIN.username,
        caldavUrl,
      });
      await ensureMailAccountSyncState(client, { itemId: mailbox.id, syncMode: "imap" });
      return mailbox.id;
    });
  }

  /** The stored address is https on a public name; the test server is the same login on loopback. */
  function loopbackCalDav(given: CalendarSyncAccount): CalendarSyncAdapter {
    return createCalDavAdapter(
      { ...given, serverSettings: { username: LOGIN.username, caldavUrl: `${server.origin}/` } },
      { policy: LOOPBACK_LITERAL_POLICY },
    );
  }

  it("reads the account's login and CalDAV address and syncs the calendars and Events", async () => {
    const ids = await calendarSyncIds();
    const accountId = await createPasswordAccount(ids, "Fastmail");

    const seen: CalendarSyncAccount[] = [];
    const result = await runInTenant(tenant, () =>
      handleCalendarAccountSyncTask(
        runtime,
        { accountItemId: accountId },
        {
          adapters: {
            imap: (given) => {
              seen.push(given);
              return loopbackCalDav(given);
            },
          },
        },
      ),
    );
    expect(seen.map((given) => given.serverSettings)).toEqual([
      { username: LOGIN.username, caldavUrl: storedCaldavUrl },
    ]);
    expect(seen[0]?.credential).toBe(LOGIN.password);
    expect(result).toMatchObject({ kind: "applied", skippedEvents: 0 });
    expect(result?.kind === "applied" ? result.added.length : 0).toBe(4);

    const rows = await inTenant(async (client) => {
      const { rows: items } = await client.query<Record<string, unknown>>(
        `SELECT i.properties->>'name' AS name, i.properties->>'remoteName' AS remote_name,
                i.properties->>'recurrenceRule' AS rule, i.properties->>'timeZone' AS zone
           FROM items i
          WHERE i.deleted_at IS NULL
            AND ((i.database_id = $1 AND i.properties->>'kind' = 'account') OR i.database_id = $2)
          ORDER BY 1, 2`,
        [ids.calendarsDatabaseId, ids.eventsDatabaseId],
      );
      return z
        .array(
          z.object({
            name: z.string().nullable(),
            remote_name: z.string().nullable(),
            rule: z.string().nullable(),
            zone: z.string().nullable(),
          }),
        )
        .parse(items);
    });
    expect(rows).toEqual([
      { name: "Lunch", remote_name: null, rule: null, zone: "UTC" },
      { name: "New Year", remote_name: null, rule: null, zone: null },
      { name: "Standup", remote_name: null, rule: "FREQ=WEEKLY;COUNT=10;BYDAY=WE", zone: "Europe/Prague" },
      { name: "Standup (late)", remote_name: null, rule: null, zone: "Europe/Prague" },
      { name: null, remote_name: "Holidays", rule: null, zone: null },
      { name: null, remote_name: "Work", rule: null, zone: null },
    ]);
  });

  describe("an account whose well-known address delegated it to another server", () => {
    const delegated = "https://caldav.provider.test/dav/";

    /** The loopback adapter, reporting the delegation for an account without a stored CalDAV address. */
    function delegatingCalDav(seen: Array<string | null>) {
      return (given: CalendarSyncAccount): CalendarSyncAdapter => {
        const caldavUrl = given.serverSettings?.caldavUrl ?? null;
        seen.push(caldavUrl);
        const real = loopbackCalDav(given);
        return caldavUrl === null ? { ...real, delegatedServerUrl: () => delegated } : real;
      };
    }

    const storedAddress = (accountId: string) =>
      inTenant(async (client) => (await getMailServerSettings(client, accountId))?.caldavUrl ?? null);

    it("stores that server, and every later pass starts there", async () => {
      const ids = await calendarSyncIds();
      const accountId = await createPasswordAccount(ids, "Custom domain", null);
      const seen: Array<string | null> = [];
      const pass = () =>
        runInTenant(tenant, () =>
          handleCalendarAccountSyncTask(
            runtime,
            { accountItemId: accountId },
            { adapters: { imap: delegatingCalDav(seen) } },
          ),
        );

      await expect(pass()).resolves.toMatchObject({ kind: "applied" });
      expect(await storedAddress(accountId)).toBe(delegated);
      await expect(pass()).resolves.toMatchObject({ kind: "applied" });
      expect(seen).toEqual([null, delegated]);
    });

    it("keeps a CalDAV address the account already has", async () => {
      const ids = await calendarSyncIds();
      const accountId = await createPasswordAccount(ids, "Set up with its address");
      const adapters = {
        imap: (given: CalendarSyncAccount) => ({ ...loopbackCalDav(given), delegatedServerUrl: () => delegated }),
      };
      await expect(
        runInTenant(tenant, () => handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }, { adapters })),
      ).resolves.toMatchObject({ kind: "applied" });
      expect(await storedAddress(accountId)).toBe(storedCaldavUrl);
    });
  });

  it("applies Events created and deleted on a server like Purelymail, and reads nothing again when none changed", async () => {
    server.behaveLikePurelymail();
    server.deleteResource("work", "todo.ics");
    const ids = await calendarSyncIds();
    const accountId = await createPasswordAccount(ids, "Purelymail");
    const pass = () =>
      runInTenant(tenant, () =>
        handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }, { adapters: { imap: loopbackCalDav } }),
      );
    const remoteIdsOf = (events: ReadonlyArray<{ remoteId: string }> | undefined) =>
      (events ?? []).map((event) => event.remoteId).sort();

    const first = await pass();
    expect(first?.kind === "applied" ? remoteIdsOf(first.added) : null).toEqual([
      '["standup-uid","2026-11-25T09:00"]',
      "lunch-uid",
      "new-year-uid",
      "standup-uid",
    ]);
    const lunch = await inTenant(async (client) => {
      const calendars = await listSyncedAccountCalendars(client, ids, accountId);
      const work = calendars.find((calendar) => calendar.remoteId === "/calendars/owner/work/");
      if (!work) throw new Error("no Work calendar");
      expect(work).toMatchObject({ syncToken: null, ctag: null });
      return (await listEventRemoteStates(client, work.calendarItemId)).find((event) => event.remoteId === "lunch-uid");
    });
    if (!lunch) throw new Error("no remote state of lunch");

    server.putResource("work", "dinner.ics", singleIcs("dinner-uid", "Dinner"));
    server.deleteResource("work", "lunch.ics");
    const second = await pass();
    expect(second).toMatchObject({ kind: "applied", changed: [] });
    expect(second?.kind === "applied" ? remoteIdsOf(second.added) : null).toEqual(["dinner-uid"]);
    expect(second?.kind === "applied" ? remoteIdsOf(second.cancelled) : null).toEqual(["lunch-uid"]);
    const lunchItem = await inTenant((client) => getItemById(client, ids.eventsDatabaseId, lunch.eventItemId));
    expect(lunchItem?.deletedAt ?? null).not.toBeNull();

    const before = server.requests.length;
    const third = await pass();
    expect(third).toMatchObject({ kind: "applied", added: [], changed: [], cancelled: [] });
    expect(server.requests.slice(before).filter((request) => request.method !== "PROPFIND")).toEqual([]);
  });

  it("finds the last of 101 deleted Events in the next pass, though the collection did not change since", async () => {
    const uids = Array.from({ length: 101 }, (_, index) => `bulk-${index}`);
    for (const uid of uids) server.putResource("work", `${uid}.ics`, singleIcs(uid, uid));
    const ids = await calendarSyncIds();
    const accountId = await createPasswordAccount(ids, "Bulk deletion");
    const cancelledBy = async () => {
      const result = await runInTenant(tenant, () =>
        handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }, { adapters: { imap: loopbackCalDav } }),
      );
      return result?.kind === "applied" ? result.cancelled.map((event) => event.remoteId) : null;
    };
    const workCursor = () =>
      inTenant(async (client) => {
        const calendars = await listSyncedAccountCalendars(client, ids, accountId);
        const work = calendars.find((calendar) => calendar.remoteId === "/calendars/owner/work/");
        return work && { syncToken: work.syncToken, ctag: work.ctag };
      });
    expect(await cancelledBy()).toEqual([]);
    for (const uid of uids) server.deleteResource("work", `${uid}.ics`);

    const first = await cancelledBy();
    expect(first).toHaveLength(100);
    expect(await workCursor()).toEqual({ syncToken: null, ctag: null });
    const second = await cancelledBy();
    expect([...(first ?? []), ...(second ?? [])].sort()).toEqual([...uids].sort());
    expect((await workCursor())?.syncToken).not.toBeNull();
    expect(await cancelledBy()).toEqual([]);
  }, 120_000);

  describe.each<[string, () => void]>([
    ["with a sync token", () => undefined],
    ["with a ctag and no sync token", () => (server.syncCollectionSupported = false)],
    ["like Purelymail, with neither", () => server.behaveLikePurelymail()],
  ])("on a server %s", (_server, configure) => {
    const LATE_STANDUP_ID = overrideRemoteId("standup-uid", "2026-11-25T09:00");
    const NOTHING: Record<"added" | "changed" | "cancelled", string[]> = { added: [], changed: [], cancelled: [] };

    /** An account that has synced once unless `synced` is `false`, and the remote ids each further pass applies. */
    async function syncedAccount(synced = true) {
      configure();
      server.deleteResource("work", "todo.ics");
      const ids = await calendarSyncIds();
      const accountId = await createPasswordAccount(ids, "Provider changes");
      const pass = async () => {
        const result = await runInTenant(tenant, () =>
          handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }, { adapters: { imap: loopbackCalDav } }),
        );
        if (result?.kind !== "applied") throw new Error("the pass applied nothing");
        const remoteIds = (events: ReadonlyArray<{ remoteId: string }>) => events.map((event) => event.remoteId).sort();
        return {
          added: remoteIds(result.added),
          changed: remoteIds(result.changed),
          cancelled: remoteIds(result.cancelled),
        };
      };
      /** The live Events of the Work calendar by remote id, as the last pass left them. */
      const events = () =>
        inTenant(async (client) => {
          const calendars = await listSyncedAccountCalendars(client, ids, accountId);
          const work = calendars.find((calendar) => calendar.remoteId === "/calendars/owner/work/");
          if (!work) throw new Error("no Work calendar");
          const states = await listEventRemoteStates(client, work.calendarItemId);
          const live = new Map<string, Record<string, unknown>>();
          for (const state of states) {
            const item = await getItemById(client, ids.eventsDatabaseId, state.eventItemId);
            if (item && !item.deletedAt) live.set(state.remoteId, item.properties);
          }
          return live;
        });
      if (synced) await pass();
      return { pass, events };
    }

    /** A pass that finds nothing new reads no resource: the failure left no full fetch behind. */
    async function expectSettled(pass: () => Promise<typeof NOTHING>): Promise<void> {
      const before = server.requests.length;
      expect(await pass()).toEqual(NOTHING);
      expect(multigetHrefsSince(before)).toEqual([]);
    }

    it.each<[string, (file: string) => void, (file: string) => void]>([
      [
        "answered with 403",
        (file) => server.resourceStatuses.set(file, 403),
        (file) => server.resourceStatuses.delete(file),
      ],
      [
        "answered with 503",
        (file) => server.resourceStatuses.set(file, 503),
        (file) => server.resourceStatuses.delete(file),
      ],
      [
        "left out of the multiget",
        (file) => server.unansweredResources.add(file),
        (file) => server.unansweredResources.delete(file),
      ],
    ])("keeps the Events of a resource %s and applies its change in the next pass", async (_failure, fail, recover) => {
      const { pass, events } = await syncedAccount();
      server.putResource("work", "lunch.ics", singleIcs("lunch-uid", "Lunch moved"));
      server.putResource("work", "dinner.ics", singleIcs("dinner-uid", "Dinner"));
      fail("lunch.ics");
      expect(await pass()).toEqual({ ...NOTHING, added: ["dinner-uid"] });
      expect((await events()).get("lunch-uid")?.name).toBe("Lunch");

      recover("lunch.ics");
      expect(await pass()).toEqual({ ...NOTHING, changed: ["lunch-uid"] });
      expect((await events()).get("lunch-uid")?.name).toBe("Lunch moved");
      await expectSettled(pass);
    });

    it.each([403, 503])("keeps a series answered with %i while another Event is deleted", async (status) => {
      const { pass, events } = await syncedAccount();
      server.putResource("work", "standup.ics", STANDUP_ICS.replace("SUMMARY:Standup\r\n", "SUMMARY:Daily\r\n"));
      server.deleteResource("work", "lunch.ics");
      server.resourceStatuses.set("standup.ics", status);
      expect(await pass()).toEqual({ ...NOTHING, cancelled: ["lunch-uid"] });
      expect([...(await events()).keys()].sort()).toEqual([LATE_STANDUP_ID, "standup-uid"]);

      server.resourceStatuses.clear();
      expect(await pass()).toEqual({ ...NOTHING, changed: ["standup-uid"] });
      await expectSettled(pass);
    });

    it("deletes nothing when the calendar answers a page that is no multistatus", async () => {
      const { pass, events } = await syncedAccount();
      const before = await events();
      server.putResource("work", "lunch.ics", singleIcs("lunch-uid", "Lunch moved"));
      server.plainPages.add("/calendars/owner/work/");
      await expect(pass()).rejects.toMatchObject({ code: "invalidResponse" });
      expect(await events()).toEqual(before);

      server.plainPages.clear();
      expect(await pass()).toEqual({ ...NOTHING, changed: ["lunch-uid"] });
    });

    it("adds an Event whose resource failed in the first pass with the next one", async () => {
      const { pass } = await syncedAccount(false);
      server.resourceStatuses.set("lunch.ics", 503);
      expect((await pass()).added).toEqual([LATE_STANDUP_ID, "new-year-uid", "standup-uid"]);
      server.resourceStatuses.clear();
      expect(await pass()).toEqual({ ...NOTHING, added: ["lunch-uid"] });
      await expectSettled(pass);
    });

    it.each([404, 410])("deletes the Event whose resource is answered with %i", async (status) => {
      const { pass, events } = await syncedAccount();
      server.putResource("work", "lunch.ics", singleIcs("lunch-uid", "Lunch moved"));
      server.resourceStatuses.set("lunch.ics", status);
      expect(await pass()).toEqual({ ...NOTHING, cancelled: ["lunch-uid"] });
      expect([...(await events()).keys()].sort()).toEqual([LATE_STANDUP_ID, "standup-uid"]);
    });

    it.each([
      [
        "single Event",
        "lunch.ics",
        cancelled(singleIcs("lunch-uid", "Lunch")),
        singleIcs("lunch-uid", "Lunch"),
        ["lunch-uid"],
      ],
      ["series", "standup.ics", CANCELLED_SERIES_ICS, STANDUP_ICS, [LATE_STANDUP_ID, "standup-uid"]],
    ])("cancels a cancelled %s and adds it when confirmed again", async (_kind, file, gone, confirmed, remoteIds) => {
      const { pass, events } = await syncedAccount();
      const before = [...(await events()).keys()].sort();
      server.putResource("work", file, gone);
      expect(await pass()).toEqual({ ...NOTHING, cancelled: remoteIds });
      expect([...(await events()).keys()].sort()).toEqual(before.filter((remoteId) => !remoteIds.includes(remoteId)));
      expect(await pass()).toEqual(NOTHING);

      server.putResource("work", file, confirmed);
      expect(await pass()).toEqual({ ...NOTHING, added: remoteIds });
      expect([...(await events()).keys()].sort()).toEqual(before);
    });

    it("sets the occurrence of a removed override back to its series, on the same item", async () => {
      const { pass, events } = await syncedAccount();
      const seriesId = z.string().parse((await events()).get(LATE_STANDUP_ID)?.seriesId);
      const occurrences = () =>
        inTenant(async (client) => {
          const { rows } = await client.query<{ id: string; properties: Record<string, unknown> }>(
            "SELECT id, properties FROM items WHERE properties->>'seriesId' = $1 AND deleted_at IS NULL",
            [seriesId],
          );
          return rows;
        });
      const [before] = await occurrences();

      server.putResource("work", "standup.ics", withoutLastVevent(STANDUP_ICS));
      expect(await pass()).toEqual({ ...NOTHING, changed: [LATE_STANDUP_ID] });

      const after = await occurrences();
      expect(after).toMatchObject([
        {
          id: before?.id,
          properties: {
            name: "Standup",
            place: "Room 4",
            date: "2026-11-25",
            timeFrom: "09:00",
            timeTo: "09:15",
            occurrenceDate: "2026-11-25",
          },
        },
      ]);
      expect(after[0]?.properties.recurrenceId ?? null).toBeNull();
      await expectSettled(pass);
    });

    it("cancels the day of a cancelled override and brings it back when confirmed again", async () => {
      const { pass, events } = await syncedAccount();
      server.putResource("work", "standup.ics", CANCELLED_DAY_ICS);
      expect(await pass()).toEqual({ added: [], changed: ["standup-uid"], cancelled: [LATE_STANDUP_ID] });
      let stored = await events();
      expect([...stored.keys()].sort()).toEqual(["lunch-uid", "standup-uid"]);
      expect(stored.get("standup-uid")?.exceptionDates).toEqual(["2026-11-25T09:00", "2026-12-02T09:00"]);

      server.putResource("work", "standup.ics", STANDUP_ICS);
      expect(await pass()).toEqual({ added: [LATE_STANDUP_ID], changed: ["standup-uid"], cancelled: [] });
      stored = await events();
      expect(stored.get("standup-uid")?.exceptionDates).toEqual(["2026-12-02T09:00"]);
      expect(stored.get(LATE_STANDUP_ID)).toMatchObject({ name: "Standup (late)", recurrenceId: "2026-11-25T09:00" });
      await expectSettled(pass);
    });
  });

  describe("a series of which several days changed here between two passes", () => {
    const CHANGED = ["2026-12-09", "2026-12-16", "2026-12-23", "2026-12-30", "2027-01-06", "2027-01-13"];
    const CANCELLED = "2027-01-20";
    const USER = { writerKind: "user" } as const;
    const SERIES_ICS = withoutLastVevent(STANDUP_ICS);

    /** What the queue holds for the tenant under `prefix`, taken from it as workers do. */
    async function takeJobs(prefix: string): Promise<string[]> {
      const { rows } = await admin.query<{ key: string }>(
        `DELETE FROM graphile_worker._private_jobs WHERE key LIKE $1 || '%' AND payload->>'tenantId' = $2 RETURNING key`,
        [prefix, tenant],
      );
      return rows.map(({ key }) => key.slice(prefix.length)).sort();
    }

    it.each([
      { what: "the series unchanged there", place: "Room 4", meanwhile: () => undefined },
      {
        what: "a change of the series made there meanwhile kept",
        place: "Room 9",
        meanwhile: () =>
          void server.putResource("work", "standup.ics", SERIES_ICS.replace("LOCATION:Room 4", "LOCATION:Room 9")),
      },
    ])("brings every exception and the exception date to the provider, with $what", async ({ place, meanwhile }) => {
      const ids = await calendarSyncIds();
      server.putResource("work", "standup.ics", SERIES_ICS);
      const accountId = await createPasswordAccount(ids, `Several days ${place}`);
      const adapters = { imap: loopbackCalDav };
      const pass = () =>
        runInTenant(tenant, () => handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }, { adapters }));
      await pass();
      const { rows } = await admin.query<{ id: string }>(
        `SELECT e.event_item_id AS id FROM event_remote_state e
           JOIN item_relations r ON e.calendar_item_id IN (r.item_a, r.item_b)
          WHERE e.remote_id = 'standup-uid' AND $1 IN (r.item_a, r.item_b)`,
        [accountId],
      );
      const seriesId = z.object({ id: z.uuid() }).parse(rows[0]).id;
      const open = (day: string) =>
        inTenant((client) =>
          ensureEventPage(client, `${seriesId}@${day}`, { writer: USER, actingUserId: randomUUID() }),
        );
      const databaseId = ids.eventsDatabaseId;
      const dayIds: string[] = [];
      for (const day of CHANGED) {
        const { eventId } = await open(day);
        dayIds.push(eventId);
        const propertiesPatch = { timeFrom: "11:00", timeTo: "11:15" };
        await inTenant((client) =>
          updateItemWithClient(client, { databaseId, itemId: eventId, propertiesPatch }, { writer: USER }),
        );
      }
      const { eventId: cancelledId } = await open(CANCELLED);
      dayIds.push(cancelledId);
      await inTenant((client) =>
        itemDeleteWithClient(client, databaseId, cancelledId, {
          writer: USER,
          queueAffinity: createActionQueueAffinity(),
        }),
      );
      meanwhile();

      // Workers run what is queued: the pushes, and the pass a refused one asks for.
      for (let round = 0; round < 2 * dayIds.length; round += 1) {
        for (const eventItemId of await takeJobs("calendar-event-push:")) {
          await runInTenant(tenant, () => handleCalendarEventPushTask(runtime, { eventItemId }, { adapters }));
        }
        for (const _account of await takeJobs("calendar-account-sync:")) await pass();
      }

      const { rows: states } = await admin.query<{ status: string }>(
        "SELECT status FROM calendar_event_push_state WHERE event_item_id = ANY($1)",
        [dayIds],
      );
      expect(states.map(({ status }) => status)).toEqual(dayIds.map(() => "sent"));
      const text = server.resource("work", "standup.ics")?.text ?? "";
      expect(propertyLines(text, ["RECURRENCE-ID"]).sort()).toEqual(
        CHANGED.map((day) => `RECURRENCE-ID;TZID=Europe/Prague:${day.replaceAll("-", "")}T090000`),
      );
      expect(text.match(/DTSTART;TZID=Europe\/Prague:\d{8}T110000/g)).toHaveLength(CHANGED.length);
      expect(propertyLines(text, ["EXDATE"])).toEqual([`${EXDATE_LINE},20270120T090000`]);
      const master = text.slice(0, text.indexOf("END:VEVENT"));
      expect(propertyLines(master, ["LOCATION"])).toEqual([`LOCATION:${place}`]);
      const series = await inTenant((client) => getItemById(client, databaseId, seriesId));
      expect(series?.properties.place).toBe(place);
    });
  });
});
