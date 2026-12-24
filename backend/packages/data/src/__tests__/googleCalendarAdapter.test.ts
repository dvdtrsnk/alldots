import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createUser } from "../auth/usersStore.js";
import { logger as calendarLogger } from "../calendar/logger.js";
import {
  CalendarSyncEventConflictError,
  CalendarSyncWriteUnsupportedError,
  type AttendeeChange,
  type PutRemoteEventInput,
  type RemoteCalendar,
  type RemoteEventFields,
} from "../calendar/sync/adapter.js";
import {
  GoogleCalendarAdapter,
  googleEventIdOf,
  setGoogleCalendarSyncRuntime,
  type GoogleCalendarSyncRuntime,
} from "../calendar/sync/adapters/google/googleCalendarAdapter.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { resolveCalendarSyncIds, type CalendarSyncIds } from "../calendar/sync/calendarSyncStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDecryptedCredential, storeCredential } from "../credentials/externalCredentialsStore.js";
import { withTransaction } from "../db/pool.js";
import { ForbiddenError } from "../errors.js";
import { ensureMailAccountSyncState, recordGrantedOauthScopes } from "../mail/mailAccountSyncStateStore.js";
import { writeMailboxAddresses } from "../mail/mailboxAddresses.js";
import { seedSystem } from "../seed/seedSystem.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const API = "https://www.googleapis.com/calendar/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const PRIMARY = "me@example.test";
const HOLIDAYS = "cs.czech#holiday@group.v.calendar.google.com";
const REFRESH_TOKEN = "1//refresh-token-of-the-account";
const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar";
const USER_WRITER = { writerKind: "user" } as const;

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/googleCalendar/${name}.json`, import.meta.url), "utf8"));
}

/** The `standup` master as the first events page lists it, for `events.get`. */
function standupMaster(): unknown {
  const page = z.object({ items: z.array(z.object({ id: z.string() }).loose()) }).parse(fixture("primaryEventsPage1"));
  return page.items.find((item) => item.id === "standup");
}

interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

interface RecordedRequest {
  method: string;
  /** Below the API base, decoded. */
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: unknown;
}

type Route = (request: RecordedRequest) => Reply | undefined;

/** Google's token endpoint and Calendar API over the recorded responses; an unrouted request fails the test. */
class FakeGoogle {
  readonly requests: RecordedRequest[] = [];
  tokenRequests = 0;
  tokenStatus = 200;
  private routes: Route[] = [];

  on(method: string, path: string, reply: (request: RecordedRequest) => Reply | undefined): this {
    this.routes.push((request) => (request.method === method && request.path === path ? reply(request) : undefined));
    return this;
  }

  /** Replaces every route; the request log stays. */
  reset(): this {
    this.routes = [];
    return this;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.href === TOKEN_URL) {
      this.tokenRequests += 1;
      const form =
        init?.body instanceof URLSearchParams
          ? init.body
          : new URLSearchParams(typeof init?.body === "string" ? init.body : "");
      expect(form.get("grant_type")).toBe("refresh_token");
      expect(form.get("refresh_token")).toBe(REFRESH_TOKEN);
      return this.tokenStatus === 200
        ? Response.json({ access_token: `access-${this.tokenRequests}`, expires_in: 3599, token_type: "Bearer" })
        : Response.json({ error: "invalid_grant" }, { status: this.tokenStatus });
    }
    if (!url.href.startsWith(`${API}/`)) throw new Error(`unexpected request to ${url.origin}`);
    const request: RecordedRequest = {
      method: init?.method ?? "GET",
      path: decodeURIComponent(url.pathname.slice(new URL(API).pathname.length)),
      query: url.searchParams,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    this.requests.push(request);
    for (const route of this.routes) {
      const reply = route(request);
      if (reply !== undefined) {
        return reply.body === undefined
          ? new Response(null, { status: reply.status, headers: reply.headers })
          : Response.json(reply.body, { status: reply.status, headers: reply.headers });
      }
    }
    throw new Error(`no recorded response for ${request.method} ${request.path}?${request.query.toString()}`);
  };

  eventRequests(calendarId: string): RecordedRequest[] {
    return this.requests.filter((request) => request.path === `/calendars/${calendarId}/events`);
  }
}

/** The first pass's answers: both calendars listed in full, the primary one over two pages. */
function firstPassRoutes(google: FakeGoogle): FakeGoogle {
  return google
    .on("GET", "/users/me/calendarList", () => ({ status: 200, body: fixture("calendarList") }))
    .on("GET", `/calendars/${PRIMARY}/events`, (request) =>
      request.query.has("syncToken")
        ? undefined
        : {
            status: 200,
            body: fixture(request.query.has("pageToken") ? "primaryEventsPage2" : "primaryEventsPage1"),
          },
    )
    .on("GET", `/calendars/${HOLIDAYS}/events`, (request) =>
      request.query.has("syncToken") ? undefined : { status: 200, body: fixture("holidaysEvents") },
    );
}

let admin: Pool;
let runtime: Pool;
let tenant: string;
let foreign: string;
let userId: string;
let google: FakeGoogle;

function inTenant<T>(fn: (client: PoolClient) => Promise<T>, tenantId = tenant): Promise<T> {
  return runInTenant(tenantId, () => withTransaction(runtime, fn));
}

async function ids(tenantId = tenant): Promise<CalendarSyncIds> {
  const resolved = await inTenant((client) => resolveCalendarSyncIds(client), tenantId);
  if (resolved === null) throw new Error("the tenant has no calendar databases");
  return resolved;
}

function googleRuntime(): GoogleCalendarSyncRuntime {
  return { pool: runtime, clientId: "client-id", clientSecret: "client-secret", fetchImpl: google.fetch };
}

/** A Google account with Calendars on, its refresh token stored and the given grant recorded. */
async function createGoogleAccount(grantedScopes: string[], tenantId = tenant): Promise<string> {
  const { mailboxesDatabaseId } = await ids(tenantId);
  return inTenant(async (client) => {
    const mailbox = await createChokePoint(runtime).createItem({
      databaseId: mailboxesDatabaseId,
      properties: { name: "Google", provider: "gmail", mailEnabled: true, calendarsEnabled: true },
    });
    await writeMailboxAddresses(client, { mailboxesDatabaseId, mailboxItemId: mailbox.id, address: PRIMARY });
    await storeCredential(client, {
      itemId: mailbox.id,
      credentialType: "oauth2_refresh_token",
      plaintext: REFRESH_TOKEN,
    });
    await ensureMailAccountSyncState(client, { itemId: mailbox.id, syncMode: "gmail_api" });
    await recordGrantedOauthScopes(client, mailbox.id, grantedScopes);
    return mailbox.id;
  }, tenantId);
}

const GRANT = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
  CALENDAR_SCOPE,
];

/** A pass through the production adapter registry. */
function runPass(accountId: string, tenantId = tenant) {
  return runInTenant(tenantId, () => handleCalendarAccountSyncTask(runtime, { accountItemId: accountId }));
}

const itemRow = z.object({
  id: z.uuid(),
  properties: z.record(z.string(), z.unknown()),
  row_version: z.string(),
  deleted: z.boolean(),
  remote_id: z.string().nullable(),
});

async function syncedItems(tenantId = tenant) {
  const { calendarsDatabaseId, eventsDatabaseId } = await ids(tenantId);
  return inTenant(async (client) => {
    const { rows } = await client.query<Record<string, unknown>>(
      `SELECT i.id, i.properties, i.xmin::text AS row_version, (i.deleted_at IS NOT NULL) AS deleted,
              COALESCE(c.remote_id, e.remote_id) AS remote_id
         FROM items i
         LEFT JOIN calendar_remote_state c ON c.calendar_item_id = i.id
         LEFT JOIN event_remote_state e ON e.event_item_id = i.id
        WHERE (i.database_id = $1 AND i.properties->>'kind' = 'account') OR i.database_id = $2
        ORDER BY i.id`,
      [calendarsDatabaseId, eventsDatabaseId],
    );
    return z.array(itemRow).parse(rows);
  }, tenantId);
}

async function itemByRemoteId(remoteId: string) {
  const found = (await syncedItems()).find((item) => item.remote_id === remoteId);
  if (!found) throw new Error(`no synced item for ${remoteId}`);
  return found;
}

async function syncTokens(): Promise<Record<string, string | null>> {
  return inTenant(async (client) => {
    const { rows } = await client.query<{ remote_id: string; sync_token: string | null }>(
      "SELECT remote_id, sync_token FROM calendar_remote_state ORDER BY remote_id",
    );
    return Object.fromEntries(rows.map((row) => [row.remote_id, row.sync_token]));
  });
}

async function baseSnapshot(remoteId: string): Promise<unknown> {
  return inTenant(async (client) => {
    const { rows } = await client.query<{ base_snapshot: unknown }>(
      "SELECT base_snapshot FROM event_remote_state WHERE remote_id = $1",
      [remoteId],
    );
    return rows[0]?.base_snapshot;
  });
}

const syncStateRow = z.object({ status: z.string(), last_error_code: z.string().nullable() });

async function syncState(accountId: string) {
  return inTenant(async (client) => {
    const { rows } = await client.query<Record<string, unknown>>(
      "SELECT status, last_error_code FROM calendar_account_sync_state WHERE account_item_id = $1",
      [accountId],
    );
    return rows[0] === undefined ? null : syncStateRow.parse(rows[0]);
  });
}

async function renameEvent(eventItemId: string, name: string) {
  const { eventsDatabaseId } = await ids();
  return runInTenant(tenant, () =>
    createChokePoint(runtime).updateItem(
      { databaseId: eventsDatabaseId, itemId: eventItemId, propertiesPatch: { name } },
      userId,
      userId,
      USER_WRITER,
    ),
  );
}

describe("Google Calendar adapter", () => {
  beforeAll(async () => {
    admin = getTestPool();
    runtime = await createRuntimeRolePool(admin, "alldots_data");
  });

  afterAll(async () => {
    await runtime.end();
  });

  beforeEach(async () => {
    // The sync window is a year back and two ahead of today; the recorded events sit in late 2026.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T09:00:00Z") });
    await resetDatabase(admin);
    tenant = await createTestTenant(admin);
    foreign = await createTestTenant(admin);
    for (const id of [tenant, foreign]) {
      const user = await createUser(admin, {
        tenantId: id,
        email: `${randomUUID()}@example.test`,
        passwordHash: "unused",
        locale: "en",
      });
      if (id === tenant) userId = user.id;
      await runInTenant(id, () => seedSystem(runtime));
    }
    google = new FakeGoogle();
    setGoogleCalendarSyncRuntime(googleRuntime());
  });

  afterEach(() => {
    setGoogleCalendarSyncRuntime(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("the first pass lists the calendars and maps an all-day multi-day event and a zoned recurring series", async () => {
    const warn = vi.spyOn(calendarLogger, "warn");
    firstPassRoutes(google);
    const accountId = await createGoogleAccount(GRANT);

    const result = await runPass(accountId);
    expect(result?.kind === "applied" ? result.added.map((event) => event.remoteId).sort() : null).toEqual([
      "20270101_newyear",
      "conf2026",
      "lateshow",
      "standup",
      "standup_20261125T140000Z",
    ]);

    expect((await itemByRemoteId(PRIMARY)).properties).toMatchObject({
      kind: "account",
      remoteName: PRIMARY,
      remoteColor: "#9FE1E7",
      readOnly: false,
    });
    expect((await itemByRemoteId(HOLIDAYS)).properties).toMatchObject({
      kind: "account",
      remoteName: "Czech holidays",
      remoteColor: "#16A765",
      readOnly: true,
    });

    const conference = (await itemByRemoteId("conf2026")).properties;
    expect(conference).toMatchObject({ name: "Conference", place: "Brno", date: "2026-12-07", endDate: "2026-12-09" });
    // An empty field is not stored.
    expect([conference.timeFrom, conference.timeTo, conference.alertMinutes, conference.timeZone]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const standup = await itemByRemoteId("standup");
    // Listed as 15:00 Prague time; stored as the 09:00 New York wall clock it was entered in.
    expect(standup.properties).toMatchObject({
      name: "Standup",
      date: "2026-11-18",
      timeFrom: "09:00",
      timeTo: "09:30",
      timeZone: "America/New_York",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE;COUNT=10",
      exceptionDates: ["2026-12-02T09:00", "2026-12-09T09:00"],
      alertMinutes: 10,
    });
    expect((await itemByRemoteId("standup_20261125T140000Z")).properties).toMatchObject({
      name: "Standup (late)",
      seriesId: standup.id,
      recurrenceId: "2026-11-25T09:00",
      timeFrom: "10:00",
      timeTo: "10:30",
      timeZone: "America/New_York",
      alertMinutes: 5,
    });
    expect((await itemByRemoteId("lateshow")).properties).toMatchObject({
      date: "2026-11-27",
      timeFrom: "22:00",
      timeTo: "24:00",
      timeZone: "Europe/Prague",
      url: "https://tickets.example.test/42",
      alertMinutes: 10,
    });
    expect(await baseSnapshot("standup")).toMatchObject({
      seriesRemoteId: null,
      organizer: { email: "boss@example.test", name: "Boss", role: null, status: null },
      attendees: [
        { email: "boss@example.test", name: "Boss", role: "required", status: "accepted" },
        { email: PRIMARY, name: null, role: "required", status: "needsAction" },
        { email: "guest@example.test", name: null, role: "optional", status: "tentative" },
      ],
    });

    expect(await syncTokens()).toEqual({
      [HOLIDAYS]: "CMDQwfiFx5EDEMDQwfiFx5EDGAEgwP7g",
      [PRIMARY]: "CPDAlvWFx5EDEPDAlvWFx5EDGAUggICA",
    });
    expect(await syncState(accountId)).toEqual({ status: "ok", last_error_code: null });

    const listings = google.eventRequests(PRIMARY);
    expect(listings).toHaveLength(2);
    for (const listing of listings) {
      expect(Object.fromEntries(listing.query)).toMatchObject({
        singleEvents: "false",
        showDeleted: "true",
        timeMin: "2025-11-19T00:00:00Z",
        timeMax: "2028-11-22T00:00:00Z",
      });
      expect(listing.headers.get("authorization")).toBe("Bearer access-1");
    }
    // One refresh for the pass, and the stored credential is still the refresh token: no access token is kept.
    expect(google.tokenRequests).toBe(1);
    const stored = await inTenant((client) =>
      getDecryptedCredential(client, { itemId: accountId, actorType: "sync_worker", purpose: "test" }),
    );
    expect(stored).toBe(REFRESH_TOKEN);
    expect(warn).toHaveBeenCalledWith(
      { accountItemId: accountId, tag: "googleUnsupportedRecurrenceLine", property: "RDATE" },
      expect.any(String),
    );
  });

  it("leaves out an event of a page that is no readable Google event and syncs the rest of the calendar", async () => {
    const warn = vi.spyOn(calendarLogger, "warn");
    const withMalformed = z
      .object({ items: z.array(z.unknown()) })
      .loose()
      .parse(fixture("primaryEventsPage1"));
    google
      .on("GET", "/users/me/calendarList", () => ({ status: 200, body: fixture("calendarList") }))
      .on("GET", `/calendars/${PRIMARY}/events`, (request) => {
        if (request.query.has("syncToken")) return undefined;
        if (request.query.has("pageToken")) return { status: 200, body: fixture("primaryEventsPage2") };
        const malformed = [
          {
            id: "fractional-reminder",
            reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 1.5 }] },
          },
          { id: "negative-sequence", sequence: -1, summary: "Broken" },
          { summary: "No id" },
        ];
        return { status: 200, body: { ...withMalformed, items: [...withMalformed.items, ...malformed] } };
      })
      .on("GET", `/calendars/${HOLIDAYS}/events`, (request) =>
        request.query.has("syncToken") ? undefined : { status: 200, body: fixture("holidaysEvents") },
      );
    const accountId = await createGoogleAccount(GRANT);

    const result = await runPass(accountId);

    expect(result?.kind === "applied" ? result.added.map((event) => event.remoteId).sort() : null).toEqual([
      "20270101_newyear",
      "conf2026",
      "lateshow",
      "standup",
      "standup_20261125T140000Z",
    ]);
    const skipped = warn.mock.calls.filter(([fields]) => JSON.stringify(fields).includes("unreadableEvent"));
    expect(skipped).toHaveLength(3);
    // The log names the account and the tag only, never what the item held.
    expect(JSON.stringify(skipped)).not.toMatch(/Broken|fractional|negative/);
  });

  it("an Event of a reader calendar is read-only in the app while one of an owned calendar is editable", async () => {
    firstPassRoutes(google);
    const accountId = await createGoogleAccount(GRANT);
    await runPass(accountId);

    const holiday = await itemByRemoteId("20270101_newyear");
    const refused = await renameEvent(holiday.id, "Day off").catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ForbiddenError);
    expect(refused).toMatchObject({ code: "calendar_read_only" });
    expect((await itemByRemoteId("20270101_newyear")).properties.name).toBe("New Year's Day");

    await renameEvent((await itemByRemoteId("conf2026")).id, "Conference (talk)");
    expect((await itemByRemoteId("conf2026")).properties.name).toBe("Conference (talk)");
  });

  it("a 410 on a sync token lists that calendar again in full and leaves the other calendar incremental", async () => {
    firstPassRoutes(google);
    const accountId = await createGoogleAccount(GRANT);
    await runPass(accountId);
    const holidayBefore = await itemByRemoteId("20270101_newyear");
    const lateShowId = (await itemByRemoteId("lateshow")).id;

    // The late show is gone from the new full listing, and Google no longer has it when asked for it.
    const secondPage = z
      .object({ items: z.array(z.object({ id: z.string() }).loose()) })
      .loose()
      .parse(fixture("primaryEventsPage2"));
    const withoutLateShow = { ...secondPage, items: secondPage.items.filter((item) => item.id !== "lateshow") };
    google
      .reset()
      .on("GET", "/users/me/calendarList", () => ({ status: 200, body: fixture("calendarList") }))
      .on("GET", `/calendars/${PRIMARY}/events`, (request) => {
        if (request.query.has("syncToken")) return { status: 410, body: fixture("syncTokenGone") };
        return { status: 200, body: request.query.has("pageToken") ? withoutLateShow : fixture("primaryEventsPage1") };
      })
      .on("GET", `/users/me/calendarList/${PRIMARY}`, () => ({ status: 200, body: { timeZone: "Europe/Prague" } }))
      .on("GET", `/calendars/${PRIMARY}/events/lateshow`, () => ({ status: 404 }))
      .on("GET", `/calendars/${HOLIDAYS}/events`, (request) =>
        request.query.get("syncToken") === "CMDQwfiFx5EDEMDQwfiFx5EDGAEgwP7g"
          ? { status: 200, body: fixture("holidaysIncrementalEmpty") }
          : undefined,
      );
    const before = google.requests.length;

    const result = await runPass(accountId);
    expect(result).toMatchObject({ kind: "applied", added: [], changed: [] });
    expect(result?.kind === "applied" ? result.cancelled.map((event) => event.remoteId) : null).toEqual(["lateshow"]);
    expect((await syncedItems()).find((item) => item.id === lateShowId)).toMatchObject({
      deleted: true,
      remote_id: null,
    });
    expect(await itemByRemoteId("20270101_newyear")).toEqual(holidayBefore);

    const primary = google.eventRequests(PRIMARY).filter((request) => google.requests.indexOf(request) >= before);
    expect(primary.map((request) => [request.query.has("syncToken"), request.query.has("timeMin")])).toEqual([
      [true, false],
      [false, true],
      [false, true],
    ]);
    const holidays = google.eventRequests(HOLIDAYS).filter((request) => google.requests.indexOf(request) >= before);
    expect(holidays.map((request) => request.query.has("timeMin"))).toEqual([false]);
    expect(await syncTokens()).toEqual({
      [HOLIDAYS]: "CMDQwfiFx5EDEMDQwfiFx5EDGAEgwP7h",
      [PRIMARY]: "CPDAlvWFx5EDEPDAlvWFx5EDGAUggICA",
    });
    expect(await syncState(accountId)).toEqual({ status: "ok", last_error_code: null });
  });

  it("an incremental cancellation of one instance adds its start to the master's exception dates", async () => {
    firstPassRoutes(google);
    const accountId = await createGoogleAccount(GRANT);
    await runPass(accountId);
    const before = await itemByRemoteId("standup");

    google
      .reset()
      .on("GET", "/users/me/calendarList", () => ({ status: 200, body: fixture("calendarList") }))
      .on("GET", `/calendars/${PRIMARY}/events`, () => ({
        status: 200,
        body: fixture("primaryIncrementalCancelledInstance"),
      }))
      .on("GET", `/calendars/${PRIMARY}/events/standup`, () => ({ status: 200, body: standupMaster() }))
      .on("GET", `/calendars/${PRIMARY}/events/standup/instances`, (request) =>
        request.query.get("showDeleted") === "true" ? { status: 200, body: fixture("standupInstances") } : undefined,
      )
      .on("GET", `/calendars/${HOLIDAYS}/events`, () => ({ status: 200, body: fixture("holidaysIncrementalEmpty") }));

    const result = await runPass(accountId);
    expect(result?.kind === "applied" ? result.changed.map((event) => event.remoteId) : null).toEqual(["standup"]);
    const after = await itemByRemoteId("standup");
    expect(after.id).toBe(before.id);
    expect(after.properties).toMatchObject({
      name: "Standup",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE;COUNT=10",
      exceptionDates: ["2026-12-02T09:00", "2026-12-09T09:00", "2026-12-16T09:00"],
    });
    expect((await itemByRemoteId("standup_20261125T140000Z")).deleted).toBe(false);
    expect((await syncTokens())[PRIMARY]).toBe("CPDAlvWFx5EDEPDAlvWFx5EDGAUggICB");
  });

  it.each([
    { what: "in", movedTo: "2026-11-25" },
    { what: "after", movedTo: "2029-01-10" },
  ])("a cancelled exception moved to a day $what the window cancels its day", async ({ movedTo }) => {
    firstPassRoutes(google);
    const accountId = await createGoogleAccount(GRANT);
    await runPass(accountId);
    const before = await itemByRemoteId("standup_20261125T140000Z");
    // Raw SQL: stands for an exception that was moved in an earlier pass.
    await inTenant((client) =>
      client.query(
        `UPDATE event_remote_state SET base_snapshot = jsonb_set(base_snapshot, '{fields,date}', to_jsonb($1::text))
          WHERE remote_id = 'standup_20261125T140000Z'`,
        [movedTo],
      ),
    );
    const cancelled = {
      kind: "calendar#event",
      id: "standup_20261125T140000Z",
      status: "cancelled",
      recurringEventId: "standup",
      originalStartTime: { dateTime: "2026-11-25T09:00:00-05:00", timeZone: "America/New_York" },
    };
    google
      .reset()
      .on("GET", "/users/me/calendarList", () => ({ status: 200, body: fixture("calendarList") }))
      .on("GET", `/calendars/${PRIMARY}/events`, () => ({
        status: 200,
        body: { timeZone: "Europe/Prague", nextSyncToken: "next", items: [cancelled] },
      }))
      .on("GET", `/calendars/${PRIMARY}/events/standup`, () => ({ status: 200, body: standupMaster() }))
      .on("GET", `/users/me/calendarList/${PRIMARY}`, () => ({
        status: 200,
        body: { id: PRIMARY, timeZone: "Europe/Prague" },
      }))
      // Google filters the instances by the time they are at, a cancelled one by its last.
      .on("GET", `/calendars/${PRIMARY}/events/standup/instances`, ({ query }) => {
        const isListed = (query.get("timeMin") ?? "") <= movedTo && movedTo < (query.get("timeMax") ?? "");
        return { status: 200, body: { timeZone: "Europe/Prague", items: isListed ? [cancelled] : [] } };
      })
      .on("GET", `/calendars/${HOLIDAYS}/events`, () => ({ status: 200, body: fixture("holidaysIncrementalEmpty") }));
    expect((await runPass(accountId))?.kind).toBe("applied");

    expect((await syncedItems()).find((item) => item.id === before.id)).toMatchObject({ deleted: true });
  });

  it.each(["an incremental", "a full"])(
    "an instance Google set back to its series has the series' content after %s fetch, on the same item",
    async (fetch) => {
      firstPassRoutes(google);
      const accountId = await createGoogleAccount(GRANT);
      await runPass(accountId);
      const instanceId = "standup_20261125T140000Z";
      const before = await itemByRemoteId(instanceId);
      expect(before.properties).toMatchObject({ name: "Standup (late)", timeFrom: "10:00" });

      // Google keeps the instance, at its original start and with the series' content.
      const instance = {
        ...z.record(z.string(), z.unknown()).parse(standupMaster()),
        id: instanceId,
        etag: '"3527071234590000"',
        recurrence: undefined,
        recurringEventId: "standup",
        originalStartTime: { dateTime: "2026-11-25T09:00:00-05:00", timeZone: "America/New_York" },
        start: { dateTime: "2026-11-25T09:00:00-05:00", timeZone: "America/New_York" },
        end: { dateTime: "2026-11-25T09:30:00-05:00", timeZone: "America/New_York" },
      };
      const isFull = fetch === "a full";
      if (isFull) await inTenant((client) => client.query("UPDATE calendar_remote_state SET sync_token = NULL"));
      google
        .reset()
        .on("GET", "/users/me/calendarList", () => ({ status: 200, body: fixture("calendarList") }))
        .on("GET", `/calendars/${PRIMARY}/events`, () => ({
          status: 200,
          body: {
            timeZone: "Europe/Prague",
            nextSyncToken: "next",
            items: isFull ? [standupMaster(), instance] : [instance],
          },
        }))
        .on("GET", `/calendars/${PRIMARY}/events/standup`, () => ({ status: 200, body: standupMaster() }))
        .on("GET", `/calendars/${PRIMARY}/events/dentist`, () => ({ status: 404 }))
        .on("GET", `/calendars/${PRIMARY}/events/standup/instances`, () => ({
          status: 200,
          body: fixture("standupInstances"),
        }))
        .on("GET", `/calendars/${HOLIDAYS}/events`, () => ({ status: 200, body: fixture("holidaysIncrementalEmpty") }));
      expect((await runPass(accountId))?.kind).toBe("applied");

      const after = await itemByRemoteId(instanceId);
      expect(after).toMatchObject({ id: before.id, deleted: false });
      expect(after.properties).toMatchObject({
        name: "Standup",
        date: "2026-11-25",
        timeFrom: "09:00",
        timeTo: "09:30",
        timeZone: "America/New_York",
      });
    },
  );

  it.each([
    {
      name: "a missing calendar scope",
      reply: { status: 403, body: fixture("insufficientScope") },
      expected: { status: "needsConsent", last_error_code: "consentRequired" },
    },
    {
      name: "a scope challenge without a body",
      reply: { status: 403, headers: { "WWW-Authenticate": 'Bearer error="insufficient_scope"' } },
      expected: { status: "needsConsent", last_error_code: "consentRequired" },
    },
    {
      name: "a rate limit answered with 403",
      reply: { status: 403, body: fixture("rateLimited") },
      expected: { status: "error", last_error_code: "rateLimited" },
    },
    {
      name: "a server failure",
      reply: { status: 503 },
      expected: { status: "error", last_error_code: "providerUnavailable" },
    },
  ])("$name on the calendar list records $expected.status and writes nothing", async ({ reply, expected }) => {
    google.on("GET", "/users/me/calendarList", () => reply);
    const accountId = await createGoogleAccount(GRANT);

    const pass = runPass(accountId);
    if (expected.status === "error") await expect(pass).rejects.toThrow();
    else expect(await pass).toBeNull();
    expect(await syncState(accountId)).toEqual(expected);
    expect(await syncedItems()).toEqual([]);
  });

  it("a 401 refreshes once and retries; a second 401 sets needsReauthorization", async () => {
    let refusals = 1;
    firstPassRoutes(google.on("GET", "/users/me/calendarList", () => (refusals-- > 0 ? { status: 401 } : undefined)));
    const recovered = await createGoogleAccount(GRANT);
    expect((await runPass(recovered))?.kind).toBe("applied");
    expect(google.tokenRequests).toBe(2);

    google.reset().on("GET", "/users/me/calendarList", () => ({ status: 401 }));
    const revoked = await createGoogleAccount(GRANT, foreign);
    expect(await runPass(revoked, foreign)).toBeNull();
    const state = await runInTenant(foreign, () =>
      withTransaction(runtime, async (client) => {
        const { rows } = await client.query<{ status: string }>(
          "SELECT status FROM calendar_account_sync_state WHERE account_item_id = $1",
          [revoked],
        );
        return rows[0]?.status;
      }),
    );
    expect(state).toBe("needsReauthorization");
  });

  it("a refused refresh token sets needsReauthorization without calling the Calendar API", async () => {
    google.tokenStatus = 400;
    const accountId = await createGoogleAccount(GRANT);
    expect(await runPass(accountId)).toBeNull();
    expect(await syncState(accountId)).toEqual({
      status: "needsReauthorization",
      last_error_code: "reauthorizationRequired",
    });
    expect(google.requests).toEqual([]);
  });

  describe("writes", () => {
    const calendar: RemoteCalendar = {
      remoteId: PRIMARY,
      url: null,
      name: PRIMARY,
      color: null,
      readOnly: false,
      ctag: null,
    };
    const fields: RemoteEventFields = {
      name: "Standup",
      date: "2026-11-18",
      endDate: null,
      timeFrom: "09:00",
      timeTo: "09:30",
      timeZone: "America/New_York",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      exceptionDates: ["2026-12-02T09:00"],
      recurrenceId: null,
      place: "Room 4",
      description: null,
      url: null,
      alertMinutes: 15,
    };
    const signal = () => AbortSignal.timeout(10_000);

    function adapterIn(accountId: string, tenantId = tenant) {
      const adapter = new GoogleCalendarAdapter(googleRuntime(), accountId);
      return <T>(fn: (adapter: GoogleCalendarAdapter) => Promise<T>) => runInTenant(tenantId, () => fn(adapter));
    }

    it("a new Event is inserted with its iCalendar UID and no guest notification", async () => {
      google.on("POST", `/calendars/${PRIMARY}/events`, () => ({
        status: 200,
        body: { kind: "calendar#event", id: "newid", etag: '"e-new"', status: "confirmed", iCalUID: "0f4c@alldots" },
      }));
      const run = adapterIn(await createGoogleAccount(GRANT));

      const ref = await run((adapter) =>
        adapter.putEvent(calendar, { ref: null, fields, icalUid: "0f4c@alldots" }, signal()),
      );
      expect(ref).toEqual({ remoteId: "newid", href: null, etag: '"e-new"', icalUid: "0f4c@alldots" });
      const [insert] = google.requests;
      expect(insert?.query.get("sendUpdates")).toBe("none");
      expect(insert?.headers.get("if-match")).toBeNull();
      expect(insert?.body).toEqual({
        iCalUID: "0f4c@alldots",
        summary: "Standup",
        location: "Room 4",
        description: null,
        start: { dateTime: "2026-11-18T09:00:00", timeZone: "America/New_York" },
        end: { dateTime: "2026-11-18T09:30:00", timeZone: "America/New_York" },
        recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE", "EXDATE;TZID=America/New_York:20261202T090000"],
        reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 15 }] },
        source: null,
      });
    });

    it.each([
      { what: "a UID of the longest stored length", iCalUID: "u".repeat(2048), icalUid: "u".repeat(2048) },
      { what: "no UID for a longer one", iCalUID: "u".repeat(2049), icalUid: null },
      { what: "no UID when Google names none", iCalUID: undefined, icalUid: null },
    ])("answers a create with $what", async ({ iCalUID, icalUid }) => {
      google.on("POST", `/calendars/${PRIMARY}/events`, () => ({
        status: 200,
        body: { id: "newid", etag: '"e-new"', status: "confirmed", iCalUID },
      }));
      const run = adapterIn(await createGoogleAccount(GRANT));

      expect(await run((adapter) => adapter.putEvent(calendar, { ref: null, fields }, signal()))).toEqual({
        remoteId: "newid",
        href: null,
        etag: '"e-new"',
        icalUid,
      });
    });

    it("a create for a local Event names the Google event after it, so a repeat writes onto the first one", async () => {
      const eventItemId = randomUUID();
      const first = googleEventIdOf(PRIMARY, eventItemId, 0);
      const second = googleEventIdOf(PRIMARY, eventItemId, 1);
      expect(first).toMatch(/^[0-9a-v]{32}$/);
      expect(googleEventIdOf(PRIMARY, randomUUID(), 0)).not.toBe(first);
      const live = new Set<string>();
      const cancelled = new Set<string>([first]);
      google.on("POST", `/calendars/${PRIMARY}/events`, (request) => {
        const id = z.object({ id: z.string() }).parse(request.body).id;
        if (live.has(id) || cancelled.has(id)) return { status: 409 };
        live.add(id);
        return { status: 200, body: { id, etag: '"e-1"', status: "confirmed", iCalUID: `${id}@google.com` } };
      });
      for (const id of [first, second]) {
        google.on("GET", `/calendars/${PRIMARY}/events/${id}`, () => ({
          status: 200,
          body: { id, etag: '"e-1"', status: cancelled.has(id) ? "cancelled" : "confirmed" },
        }));
        google.on("PATCH", `/calendars/${PRIMARY}/events/${id}`, (request) =>
          request.headers.get("if-match") === '"e-1"'
            ? { status: 200, body: { id, etag: '"e-2"', iCalUID: `${id}@google.com` } }
            : { status: 412 },
        );
      }
      const run = adapterIn(await createGoogleAccount(GRANT));
      const create = () =>
        run((adapter) => adapter.putEvent(calendar, { ref: null, fields, createKey: eventItemId }, signal()));

      // The first id names an event deleted in this calendar: the next generation's is used.
      const icalUid = `${second}@google.com`;
      expect(await create()).toEqual({ remoteId: second, href: null, etag: '"e-1"', icalUid });
      google.requests.length = 0;
      // A repeat (its answer lost) finds that event and writes the fields onto it, conditional on its etag.
      expect(await create()).toEqual({ remoteId: second, href: null, etag: '"e-2"', icalUid });
      expect(google.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
        `POST /calendars/${PRIMARY}/events`,
        `GET /calendars/${PRIMARY}/events/${first}`,
        `POST /calendars/${PRIMARY}/events`,
        `GET /calendars/${PRIMARY}/events/${second}`,
        `PATCH /calendars/${PRIMARY}/events/${second}`,
      ]);
      expect(google.requests.at(-1)?.body).toMatchObject({ summary: "Standup", location: "Room 4" });
      expect(live.size).toBe(1);
    });

    it("a create with both an iCalendar UID and a local key names only the UID, and restores its own deleted event", async () => {
      const icalUid = `${randomUUID()}@alldots`;
      const createKey = randomUUID();
      let taken: { status: "confirmed" | "cancelled"; createKey: string | undefined } | null = null;
      google.on("POST", `/calendars/${PRIMARY}/events`, (request) => {
        const sent = z
          .object({
            id: z.string().optional(),
            iCalUID: z.string().optional(),
            extendedProperties: z.object({ private: z.record(z.string(), z.string()) }).optional(),
          })
          .parse(request.body);
        // Google's rule: an insert naming both is refused; it derives the id from the iCalUID.
        if (sent.id !== undefined && sent.iCalUID !== undefined) return { status: 400 };
        if (taken !== null) return { status: 409 };
        taken = { status: "confirmed", createKey: sent.extendedProperties?.private.alldotsCreateKey };
        return { status: 200, body: { id: "uidid", etag: '"e-1"', status: "confirmed", iCalUID: icalUid } };
      });
      google.on("GET", `/calendars/${PRIMARY}/events`, (request) => ({
        status: 200,
        body: {
          items:
            taken !== null && request.query.get("iCalUID") === icalUid && request.query.get("showDeleted") === "true"
              ? [
                  {
                    id: "uidid",
                    etag: '"e-1"',
                    status: taken.status,
                    iCalUID: icalUid,
                    ...(taken.createKey
                      ? { extendedProperties: { private: { alldotsCreateKey: taken.createKey } } }
                      : {}),
                  },
                ]
              : [],
        },
      }));
      google.on("PATCH", `/calendars/${PRIMARY}/events/uidid`, (request) =>
        request.headers.get("if-match") === '"e-1"'
          ? { status: 200, body: { id: "uidid", etag: '"e-2"', iCalUID: icalUid } }
          : { status: 412 },
      );
      const run = adapterIn(await createGoogleAccount(GRANT));
      const create = (key: string) =>
        run((adapter) => adapter.putEvent(calendar, { ref: null, fields, icalUid, createKey: key }, signal()));

      expect(await create(createKey)).toEqual({ remoteId: "uidid", href: null, etag: '"e-1"', icalUid });
      expect(google.requests[0]?.body).toMatchObject({
        iCalUID: icalUid,
        summary: "Standup",
        extendedProperties: { private: { alldotsCreateKey: createKey } },
      });
      expect(google.requests[0]?.body).not.toHaveProperty("id");

      // Deleted at Google: a repeat for the same local Event restores it.
      taken = { status: "cancelled", createKey };
      google.requests.length = 0;
      expect(await create(createKey)).toEqual({ remoteId: "uidid", href: null, etag: '"e-2"', icalUid });
      expect(google.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
        `POST /calendars/${PRIMARY}/events`,
        `GET /calendars/${PRIMARY}/events`,
        `PATCH /calendars/${PRIMARY}/events/uidid`,
      ]);
      expect(google.requests.at(-1)?.body).toMatchObject({ summary: "Standup", status: "confirmed" });

      // The UID taken by an event this Event did not create (another client's, or another local Event's): refused.
      for (const other of [
        { status: "confirmed" as const, createKey: undefined },
        { status: "confirmed" as const, createKey: randomUUID() },
      ]) {
        taken = other;
        google.requests.length = 0;
        await expect(create(createKey)).rejects.toThrow("Google Calendar refused the request with status 409");
        expect(google.requests.map((request) => request.method)).toEqual(["POST", "GET"]);
      }
    });

    it("an all-day Event without a zone is written with an exclusive end day", async () => {
      google.on("POST", `/calendars/${PRIMARY}/events`, () => ({ status: 200, body: { id: "conf", etag: '"e1"' } }));
      const run = adapterIn(await createGoogleAccount(GRANT));
      await run((adapter) =>
        adapter.putEvent(
          calendar,
          {
            ref: null,
            fields: {
              ...fields,
              date: "2026-12-07",
              endDate: "2026-12-09",
              timeFrom: null,
              timeTo: null,
              timeZone: null,
              recurrenceRule: null,
              exceptionDates: null,
              alertMinutes: null,
            },
          },
          signal(),
        ),
      );
      expect(google.requests[0]?.body).toMatchObject({
        start: { date: "2026-12-07" },
        end: { date: "2026-12-10" },
        recurrence: [],
        reminders: { useDefault: false, overrides: [] },
      });
    });

    it("an update is a patch conditional on the etag; a 412 is reported as a conflict", async () => {
      let current = '"e-1"';
      google.on("PATCH", `/calendars/${PRIMARY}/events/standup`, (request) => {
        if (request.headers.get("if-match") !== current) return { status: 412 };
        current = '"e-2"';
        return { status: 200, body: { id: "standup", etag: current, iCalUID: "standup@google.com" } };
      });
      const run = adapterIn(await createGoogleAccount(GRANT));

      const ref = { remoteId: "standup", href: null, etag: '"e-1"' };

      const updated = await run((adapter) =>
        adapter.putEvent(calendar, { ref, fields, base: { ...fields, place: null } }, signal()),
      );
      expect(updated).toEqual({ remoteId: "standup", href: null, etag: '"e-2"', icalUid: "standup@google.com" });
      await expect(
        run((adapter) => adapter.putEvent(calendar, { ref, fields, base: { ...fields, place: null } }, signal())),
      ).rejects.toBeInstanceOf(CalendarSyncEventConflictError);
      expect(google.requests.map((request) => request.query.get("sendUpdates"))).toEqual(["none", "none"]);
    });

    describe("an update that names what Google has", () => {
      const ref = { remoteId: "standup", href: null, etag: '"e-1"' };
      const linked = { ...fields, description: "Bring numbers", url: "https://example.test/a" };
      const written = {
        summary: "Standup",
        location: "Room 4",
        description: "Bring numbers",
        start: { dateTime: "2026-11-18T09:00:00", timeZone: "America/New_York" },
        end: { dateTime: "2026-11-18T09:30:00", timeZone: "America/New_York" },
        recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE", "EXDATE;TZID=America/New_York:20261202T090000"],
        reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 15 }] },
        source: { title: "Standup", url: "https://example.test/a" },
      };
      const { start, end, recurrence } = written;
      const unlike: RemoteEventFields = {
        ...linked,
        name: null,
        place: null,
        description: null,
        url: null,
        alertMinutes: null,
      };

      it.each([
        { what: "the name", base: { ...linked, name: "Daily" }, sent: { summary: written.summary }, reads: 0 },
        { what: "the place", base: { ...linked, place: null }, sent: { location: written.location }, reads: 0 },
        {
          what: "the description",
          base: { ...linked, description: null },
          sent: { description: "Bring numbers" },
          reads: 0,
        },
        { what: "the end time", base: { ...linked, timeTo: "10:00" }, sent: { start, end, recurrence }, reads: 1 },
        {
          what: "an exception date",
          base: { ...linked, exceptionDates: null },
          sent: { start, end, recurrence },
          reads: 1,
        },
        {
          what: "the reminder",
          base: { ...linked, alertMinutes: null },
          sent: { reminders: written.reminders },
          reads: 0,
        },
        { what: "the link", base: { ...linked, url: null }, sent: { source: written.source }, reads: 0 },
        { what: "everything", base: { ...unlike, date: "2026-11-11" }, sent: written, reads: 1 },
      ])("sends only what changed, and reads the event before its schedule: $what", async ({ base, sent, reads }) => {
        google
          .on("GET", `/calendars/${PRIMARY}/events/standup`, () => ({
            status: 200,
            body: { id: "standup", etag: '"e-1"', start, end, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"] },
          }))
          .on("PATCH", `/calendars/${PRIMARY}/events/standup`, () => ({
            status: 200,
            body: { id: "standup", etag: '"e-2"' },
          }));
        const run = adapterIn(await createGoogleAccount(GRANT));

        await run((adapter) => adapter.putEvent(calendar, { ref, fields: linked, base }, signal()));

        expect(google.requests.map((request) => request.method)).toEqual([...Array(reads).fill("GET"), "PATCH"]);
        expect(google.requests.at(-1)?.body).toEqual(sent);
      });

      it("asks Google nothing when nothing changed, and answers the event as it was", async () => {
        const run = adapterIn(await createGoogleAccount(GRANT));

        expect(await run((adapter) => adapter.putEvent(calendar, { ref, fields, base: fields }, signal()))).toEqual(
          ref,
        );

        expect(google.requests).toEqual([]);
      });
    });

    describe("the lines of a series that the Events model cannot hold", () => {
      const RULE = "RRULE:FREQ=WEEKLY;BYDAY=WE";
      const EXCLUDED = "EXDATE;TZID=America/New_York:20261202T090000";
      const EXTRA = "RDATE;TZID=America/New_York:20261205T090000,20261212T090000";
      const EXTRA_EXCLUDED = "EXDATE;TZID=America/New_York:20261205T090000";
      const EXCLUDING_RULE = "EXRULE:FREQ=MONTHLY;BYMONTHDAY=25";
      const SECOND_RULE = "RRULE:FREQ=MONTHLY;BYDAY=1FR";
      const UNREADABLE = "EXDATE;TZID=America/New_York;X-NOTE=moved:20261299T090000";
      const zoned = (dateTime: string, timeZone = "America/New_York") => ({ dateTime, timeZone });
      const series = {
        id: "standup",
        etag: '"e-1"',
        status: "confirmed",
        start: zoned("2026-11-18T09:00:00-05:00"),
        end: zoned("2026-11-18T09:30:00-05:00"),
      };
      const ref = { remoteId: "standup", href: null, etag: '"e-1"' };
      const single = { ...fields, recurrenceRule: null, exceptionDates: null };
      const recurrenceSchema = z.object({ recurrence: z.array(z.string()) });

      /** The event `standup` as Google holds it: a write replaces what it names, under `If-Match` when it has one. */
      function holdSeries(recurrence: string[], given: Record<string, unknown> = {}) {
        let version = 1;
        let held: Record<string, unknown> = { ...series, recurrence, ...given };
        const change = (properties: Record<string, unknown>) => {
          version += 1;
          held = { ...held, ...properties, etag: `"e-${version}"` };
        };
        google
          .on("GET", `/calendars/${PRIMARY}/events/standup`, () => ({ status: 200, body: held }))
          .on("PATCH", `/calendars/${PRIMARY}/events/standup`, (request) => {
            const condition = request.headers.get("if-match");
            if (condition !== null && condition !== held.etag) return { status: 412 };
            change(z.record(z.string(), z.unknown()).parse(request.body));
            return { status: 200, body: held };
          });
        return { change, lines: () => recurrenceSchema.parse(held).recurrence };
      }

      async function put(event: PutRemoteEventInput) {
        const run = adapterIn(await createGoogleAccount(GRANT));
        return run((adapter) => adapter.putEvent(calendar, event, signal()));
      }

      describe.each([
        { row: "extra dates and an excluding rule", lines: [RULE, EXCLUDED, EXTRA, EXCLUDING_RULE] },
        { row: "a second rule", lines: [RULE, SECOND_RULE, EXCLUDED] },
        {
          row: "an excluded day that cannot be read",
          lines: [RULE, "EXDATE;TZID=America/New_York;X-NOTE=moved:20261202T090000,20261299T090000"],
          kept: [UNREADABLE],
        },
        { row: "a line of an unknown name", lines: [RULE, EXCLUDED, "X-PAUSED:20261216"] },
      ])("a series with $row", ({ lines, kept = lines.filter((line) => line !== RULE && line !== EXCLUDED) }) => {
        it.each([
          { what: "its time", change: { timeTo: "09:45" }, own: [RULE, EXCLUDED] },
          {
            what: "a cancelled day",
            change: { exceptionDates: ["2026-12-02T09:00", "2026-12-09T09:00"] },
            own: [RULE, "EXDATE;TZID=America/New_York:20261202T090000,20261209T090000"],
          },
          { what: "a day that is back", change: { exceptionDates: null }, own: [RULE] },
          {
            what: "its rule",
            change: { recurrenceRule: "FREQ=WEEKLY;BYDAY=WE,TH" },
            own: ["RRULE:FREQ=WEEKLY;BYDAY=WE,TH", EXCLUDED],
          },
        ])("keeps it when $what changes here", async ({ change, own }) => {
          const held = holdSeries(lines);

          await put({ ref, fields: { ...fields, ...change }, base: fields });

          expect(held.lines()).toEqual([...own, ...kept]);
        });
      });

      it("keeps the extra dates of an event without a rule, sending no recurrence and reading nothing", async () => {
        const held = holdSeries([EXTRA]);

        await put({ ref, fields: { ...single, timeTo: "09:45" }, base: single });

        expect(held.lines()).toEqual([EXTRA]);
        expect(google.requests.map((request) => request.method)).toEqual(["PATCH"]);
        expect(google.requests[0]?.body).toEqual({
          start: zoned("2026-11-18T09:00:00"),
          end: zoned("2026-11-18T09:45:00"),
        });
      });

      it("keeps the extra dates of an event that gets a rule here", async () => {
        const held = holdSeries([EXTRA]);

        await put({ ref, fields: { ...single, recurrenceRule: "FREQ=WEEKLY;BYDAY=WE" }, base: single });

        expect(held.lines()).toEqual([RULE, EXTRA]);
      });

      it("keeps only the extra dates and their exclusions when the rule is removed here", async () => {
        const held = holdSeries([
          RULE,
          "EXDATE;TZID=America/New_York:20261202T090000,20261205T090000,20261299T090000",
          EXTRA,
          EXCLUDING_RULE,
          SECOND_RULE,
          "X-PAUSED:20261216",
        ]);

        await put({
          ref,
          fields: single,
          base: { ...fields, exceptionDates: ["2026-12-02T09:00", "2026-12-05T09:00"] },
        });

        expect(held.lines()).toEqual([EXTRA_EXCLUDED, EXTRA]);
      });

      it.each([
        {
          what: "another start time",
          change: { timeFrom: "10:00", timeTo: "10:30", exceptionDates: ["2026-12-05T10:00"] },
          ends: [RULE, "EXDATE;TZID=America/New_York:20261205T100000", EXTRA_EXCLUDED, EXTRA],
        },
        {
          what: "the same time in another zone",
          change: { timeZone: "Europe/Prague" },
          ends: [RULE, "EXDATE;TZID=Europe/Prague:20261205T090000", EXTRA_EXCLUDED, EXTRA],
        },
        {
          what: "whole days",
          change: { timeFrom: null, timeTo: null, timeZone: null, exceptionDates: ["2026-12-05"] },
          ends: [RULE, "EXDATE;VALUE=DATE:20261205", EXTRA_EXCLUDED, EXTRA],
        },
        { what: "another length", change: { timeTo: "09:45" }, ends: [RULE, EXTRA_EXCLUDED, EXTRA] },
      ])("leaves an excluded extra date excluded, once, when the series gets $what", async ({ change, ends }) => {
        const held = holdSeries([RULE, EXTRA_EXCLUDED, EXTRA]);
        const base = { ...fields, exceptionDates: ["2026-12-05T09:00"] };

        await put({ ref, fields: { ...base, ...change }, base });

        expect(held.lines()).toEqual(ends);
      });

      it.each<{ what: string; lines: string[]; change: Partial<RemoteEventFields>; ends: string[] }>([
        {
          what: "keeps the exclusion of an extra date with a time when its length changes",
          lines: [EXTRA_EXCLUDED, EXTRA],
          change: { endDate: "2026-11-19" },
          ends: [RULE, EXTRA_EXCLUDED, EXTRA],
        },
        {
          what: "keeps the exclusion of an extra date in another zone's day when it gets a time",
          lines: ["EXDATE;TZID=America/New_York:20261205T200000", "RDATE:20261206T010000Z"],
          change: { timeFrom: "10:00", timeTo: "10:30", timeZone: "America/New_York" },
          ends: [RULE, "EXDATE;TZID=America/New_York:20261205T200000", "RDATE:20261206T010000Z"],
        },
        {
          what: "gives back an excluded day on which it has an extra date with a time",
          lines: ["EXDATE;VALUE=DATE:20261209", "RDATE:20261209T150000Z"],
          change: { recurrenceRule: "FREQ=WEEKLY;BYDAY=WE,TH" },
          ends: ["RRULE:FREQ=WEEKLY;BYDAY=WE,TH", "RDATE:20261209T150000Z"],
        },
      ])("an all-day series $what", async ({ lines, change, ends }) => {
        const held = holdSeries([RULE, ...lines], { start: { date: "2026-11-18" }, end: { date: "2026-11-19" } });
        const base = { ...fields, timeFrom: null, timeTo: null, timeZone: null, exceptionDates: null };

        await put({ ref, fields: { ...base, ...change }, base });

        expect(held.lines()).toEqual(ends);
      });

      it("finds the exclusion of an extra date in whichever way Google writes the two", async () => {
        const extra = "RDATE;VALUE=PERIOD:20261205T140000Z/PT30M";
        const held = holdSeries([RULE, EXTRA_EXCLUDED, extra]);
        const base = { ...fields, exceptionDates: ["2026-12-05T09:00"] };
        const moved = { ...base, timeFrom: "10:00", timeTo: "10:30", exceptionDates: ["2026-12-05T10:00"] };

        await put({ ref, fields: moved, base });

        expect(held.lines()).toEqual([RULE, "EXDATE;TZID=America/New_York:20261205T100000", EXTRA_EXCLUDED, extra]);
      });

      it("leaves an excluded extra day of an all-day series excluded when the series gets a time", async () => {
        const lines = [RULE, "EXDATE;VALUE=DATE:20261205", "RDATE;VALUE=DATE:20261205"];
        const held = holdSeries(lines, { start: { date: "2026-11-18" }, end: { date: "2026-11-19" } });
        const allDay = { ...fields, timeFrom: null, timeTo: null, timeZone: null, exceptionDates: ["2026-12-05"] };

        await put({ ref, fields: { ...fields, exceptionDates: ["2026-12-05T09:00"] }, base: allDay });

        expect(held.lines()).toEqual([RULE, EXTRA_EXCLUDED, ...lines.slice(1)]);
      });

      it.each([
        { what: "in its calendar's zone when it names none", timeZone: "America/New_York", kept: [] },
        { what: "not at all when that is unknown too, and keeps every excluded day", timeZone: "x", kept: [EXCLUDED] },
      ])("reads the excluded days $what", async ({ timeZone, kept }) => {
        google.on("GET", `/users/me/calendarList/${PRIMARY}`, () => ({ status: 200, body: { timeZone } }));
        const floating = "EXDATE:20261202T090000";
        const held = holdSeries([RULE, floating], {
          start: zoned("2026-11-18T09:00:00-05:00", "GMT-05:00"),
          end: zoned("2026-11-18T09:30:00-05:00", "GMT-05:00"),
        });

        await put({ ref, fields: { ...fields, exceptionDates: null }, base: fields });

        expect(held.lines()).toEqual([RULE, ...kept.map(() => floating)]);
      });

      it("is a conflict with an event changed since the last pass, and keeps the lines Google has by then", async () => {
        const held = holdSeries([RULE, EXCLUDED]);
        held.change({ recurrence: [RULE, EXCLUDED, EXTRA] });
        const moved = { ...fields, timeTo: "09:45" };

        await expect(put({ ref, fields: moved, base: fields })).rejects.toBeInstanceOf(CalendarSyncEventConflictError);
        expect(held.lines()).toEqual([RULE, EXCLUDED, EXTRA]);

        await put({ ref: { ...ref, etag: '"e-2"' }, fields: moved, base: fields });
        expect(held.lines()).toEqual([RULE, EXCLUDED, EXTRA]);
        expect(google.requests.at(-1)?.body).toMatchObject({ end: { dateTime: "2026-11-18T09:45:00" } });
      });

      it("writes nothing over a change made between its read and its write, also without a stored etag", async () => {
        const held = holdSeries([RULE, EXCLUDED]);
        const plainFetch = google.fetch;
        const racing: typeof fetch = async (input, init) => {
          const answer = await plainFetch(input, init);
          if (init?.method === "GET") held.change({ recurrence: [RULE, EXCLUDED, EXTRA] });
          return answer;
        };
        const accountId = await createGoogleAccount(GRANT);
        const adapter = new GoogleCalendarAdapter({ ...googleRuntime(), fetchImpl: racing }, accountId);
        const event = { ref: { ...ref, etag: null }, fields: { ...fields, timeTo: "09:45" }, base: fields };

        await expect(runInTenant(tenant, () => adapter.putEvent(calendar, event, signal()))).rejects.toBeInstanceOf(
          CalendarSyncEventConflictError,
        );

        expect(google.requests.at(-1)?.headers.get("if-match")).toBe('"e-1"');
        expect(held.lines()).toEqual([RULE, EXCLUDED, EXTRA]);
      });

      it.each<[string, Reply]>([
        ["gone", { status: 404 }],
        ["deleted", { status: 410 }],
        ["cancelled", { status: 200, body: { ...series, status: "cancelled" } }],
      ])("is a conflict with an event that Google answers as %s, and writes nothing", async (_case, answer) => {
        google.on("GET", `/calendars/${PRIMARY}/events/standup`, () => answer);

        await expect(put({ ref, fields: { ...fields, timeTo: "09:45" }, base: fields })).rejects.toBeInstanceOf(
          CalendarSyncEventConflictError,
        );

        expect(google.requests.map((request) => request.method)).toEqual(["GET"]);
      });

      it.each([
        { what: "its own id", icalUid: null },
        { what: "an iCalendar UID", icalUid: "0f4c@alldots" },
      ])("keeps them when a create under $what is repeated onto the event it made", async ({ icalUid }) => {
        const createKey = randomUUID();
        const id = icalUid === null ? googleEventIdOf(PRIMARY, createKey, 0) : "uidid";
        const existing = {
          ...series,
          id,
          recurrence: [RULE, EXCLUDED, EXTRA],
          ...(icalUid === null
            ? {}
            : { iCalUID: icalUid, extendedProperties: { private: { alldotsCreateKey: createKey } } }),
        };
        google
          .on("POST", `/calendars/${PRIMARY}/events`, () => ({ status: 409 }))
          .on("GET", `/calendars/${PRIMARY}/events`, () => ({ status: 200, body: { items: [existing] } }))
          .on("GET", `/calendars/${PRIMARY}/events/${id}`, () => ({ status: 200, body: existing }))
          .on("PATCH", `/calendars/${PRIMARY}/events/${id}`, () => ({ status: 200, body: { id, etag: '"e-2"' } }));

        await put({ ref: null, fields: { ...fields, timeTo: "09:45" }, createKey, icalUid });

        const write = google.requests.at(-1);
        expect([write?.method, write?.headers.get("if-match")]).toEqual(["PATCH", '"e-1"']);
        expect(recurrenceSchema.parse(write?.body).recurrence).toEqual([RULE, EXCLUDED, EXTRA]);
      });
    });

    it.each([404, 410])(
      "an update of an event Google no longer has (%i) is a conflict, and reading it back finds it gone",
      async (status) => {
        google
          .on("PATCH", `/calendars/${PRIMARY}/events/standup`, () => ({ status }))
          .on("GET", `/users/me/calendarList/${PRIMARY}`, () => ({ status: 200, body: { timeZone: "Europe/Prague" } }))
          .on("GET", `/calendars/${PRIMARY}/events/standup`, () => ({ status }));
        const run = adapterIn(await createGoogleAccount(GRANT));
        const ref = { remoteId: "standup", href: null, etag: '"e-1"' };

        await expect(
          run((adapter) => adapter.putEvent(calendar, { ref, fields, base: { ...fields, place: null } }, signal())),
        ).rejects.toBeInstanceOf(CalendarSyncEventConflictError);
        expect(
          await run((adapter) =>
            adapter.getEvent(calendar, ref, { window: { start: "2026-11-01", end: "2026-12-31" }, signal: signal() }),
          ),
        ).toBeNull();
      },
    );

    it("an override is patched without recurrence lines", async () => {
      const moved = { ...fields, recurrenceRule: null, exceptionDates: null, recurrenceId: "2026-11-25T09:00" };
      google.on("PATCH", `/calendars/${PRIMARY}/events/standup_20261125T140000Z`, () => ({
        status: 200,
        body: { id: "standup_20261125T140000Z", etag: '"o2"' },
      }));
      const run = adapterIn(await createGoogleAccount(GRANT));
      await run((adapter) =>
        adapter.putEvent(
          calendar,
          {
            ref: { remoteId: "standup_20261125T140000Z", href: null, etag: '"o1"' },
            fields: moved,
            base: { ...moved, timeFrom: "08:30" },
          },
          signal(),
        ),
      );
      expect(google.requests[0]?.body).toEqual({
        start: { dateTime: "2026-11-18T09:00:00", timeZone: "America/New_York" },
        end: { dateTime: "2026-11-18T09:30:00", timeZone: "America/New_York" },
      });
    });

    describe("a new override", () => {
      const INSTANCE = "standup_20261125T140000Z";
      const zoned = (dateTime: string) => ({ dateTime, timeZone: "America/New_York" });
      const content = { summary: "Standup", location: "Room A", description: "Round", reminders: { useDefault: true } };
      const instance = {
        ...content,
        id: INSTANCE,
        etag: '"o1"',
        status: "confirmed",
        recurringEventId: "standup",
        originalStartTime: zoned("2026-11-25T09:00:00-05:00"),
        start: zoned("2026-11-25T09:00:00-05:00"),
        end: zoned("2026-11-25T09:30:00-05:00"),
      };

      async function putOverrideOf(
        changed: Record<string, unknown>,
        master: Record<string, unknown> = {},
        day: Partial<RemoteEventFields> & { recurrenceId: string } = {
          date: "2026-11-25",
          recurrenceId: "2026-11-25T09:00",
        },
      ) {
        google
          .on("GET", `/calendars/${PRIMARY}/events/standup/instances`, () => ({
            status: 200,
            body: { items: [{ ...instance, ...changed }] },
          }))
          .on("GET", `/calendars/${PRIMARY}/events/standup`, () => ({
            status: 200,
            body: {
              ...content,
              id: "standup",
              etag: '"e-1"',
              status: "confirmed",
              recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
              start: zoned("2026-11-18T09:00:00-05:00"),
              end: zoned("2026-11-18T09:30:00-05:00"),
              ...master,
            },
          }))
          .on("PATCH", `/calendars/${PRIMARY}/events/${INSTANCE}`, () => ({
            status: 200,
            body: { id: INSTANCE, etag: '"o2"', iCalUID: "standup@google.com" },
          }));
        const run = adapterIn(await createGoogleAccount(GRANT));
        return run((adapter) =>
          adapter.putEvent(
            calendar,
            {
              ref: null,
              fields: {
                ...fields,
                name: "Standup, once",
                recurrenceRule: null,
                exceptionDates: null,
                ...day,
              },
              seriesRef: { remoteId: "standup", href: null, etag: '"e-1"' },
              base: fields,
            },
            signal(),
          ),
        );
      }

      it.each([
        ["given in the series' zone", {}],
        [
          "given in another zone",
          {
            start: { dateTime: "2026-11-25T14:00:00Z", timeZone: "UTC" },
            end: { dateTime: "2026-11-25T14:30:00Z", timeZone: "UTC" },
          },
        ],
      ])("patches the series' unchanged instance at its original start, %s", async (_case, given) => {
        expect(await putOverrideOf(given)).toEqual({
          remoteId: INSTANCE,
          href: null,
          etag: '"o2"',
          icalUid: "standup@google.com",
        });
        const patch = google.requests.find((request) => request.method === "PATCH");
        expect(patch?.headers.get("if-match")).toBe('"o1"');
        expect(patch?.body).toEqual({
          summary: "Standup, once",
          start: { dateTime: "2026-11-25T09:00:00", timeZone: "America/New_York" },
          end: { dateTime: "2026-11-25T09:30:00", timeZone: "America/New_York" },
        });
      });

      it.each([
        ["the end's wall clock", "2026-11-01T04:00:00-05:00"],
        ["the length", "2026-11-01T03:00:00-05:00"],
      ])("patches an unchanged instance on the night the clocks change, which kept %s", async (_case, end) => {
        const start = zoned("2026-10-31T23:00:00-04:00");
        await putOverrideOf(
          { originalStartTime: start, start, end: zoned(end) },
          { start: zoned("2026-10-24T23:00:00-04:00"), end: zoned("2026-10-25T04:00:00-04:00") },
          { date: "2026-10-31", timeFrom: "23:00", recurrenceId: "2026-10-31T23:00" },
        );
        expect(google.requests.some((request) => request.method === "PATCH")).toBe(true);
      });

      it("is a conflict with an instance of an all-day series that got a time at Google", async () => {
        const at = zoned("2026-11-25T09:00:00-05:00");
        const put = putOverrideOf(
          { originalStartTime: { date: "2026-11-25" }, start: at, end: at },
          { start: { date: "2026-11-18" }, end: { date: "2026-11-19" } },
          { date: "2026-11-25", timeFrom: null, timeTo: null, timeZone: null, recurrenceId: "2026-11-25" },
        );
        await expect(put).rejects.toBeInstanceOf(CalendarSyncEventConflictError);
      });

      it.each([
        ["renamed", { summary: "Standup, by phone" }],
        ["with another place", { location: "Room B" }],
        ["with another description", { description: "By phone" }],
        ["with a link", { source: { url: "https://meet.example.test/x" } }],
        ["with its own alert", { reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 5 }] } }],
        ["moved", { start: zoned("2026-11-25T11:00:00-05:00"), end: zoned("2026-11-25T11:30:00-05:00") }],
        ["longer", { end: zoned("2026-11-25T10:30:00-05:00") }],
        ["ending a day later", { end: zoned("2026-11-26T09:30:00-05:00") }],
      ])("is a conflict with an instance changed at Google: one %s", async (_case, changed) => {
        await expect(putOverrideOf(changed)).rejects.toBeInstanceOf(CalendarSyncEventConflictError);
        expect(google.requests.some((request) => request.method === "PATCH")).toBe(false);
      });
    });

    it("moves an event with Google's move, and reads one event back", async () => {
      google.on("POST", `/calendars/${PRIMARY}/events/lateshow/move`, () => ({
        status: 200,
        body: { id: "lateshow", etag: '"moved"' },
      }));
      google.on("GET", `/users/me/calendarList/${HOLIDAYS}`, () => ({
        status: 200,
        body: { timeZone: "Europe/Prague", defaultReminders: [{ method: "popup", minutes: 10 }] },
      }));
      google.on("GET", `/calendars/${HOLIDAYS}/events/lateshow`, () => ({
        status: 200,
        body: {
          id: "lateshow",
          etag: '"moved"',
          status: "confirmed",
          summary: "Late show",
          start: { dateTime: "2026-11-21T22:00:00+01:00", timeZone: "Europe/Prague" },
          end: { dateTime: "2026-11-22T00:00:00+01:00", timeZone: "Europe/Prague" },
        },
      }));
      google.on("GET", `/calendars/${HOLIDAYS}/events/gone`, () => ({ status: 404 }));
      const run = adapterIn(await createGoogleAccount(GRANT));
      const reader = { ...calendar, remoteId: HOLIDAYS };
      const moved = await run((adapter) =>
        adapter.moveEvent(calendar, reader, { remoteId: "lateshow", href: null, etag: '"e-late-1"' }, signal()),
      );
      expect(moved).toEqual({ remoteId: "lateshow", href: null, etag: '"moved"' });
      expect(google.requests[0]?.query.get("destination")).toBe(HOLIDAYS);
      const options = { window: { start: "2026-11-01", end: "2026-12-31" }, signal: signal() };
      expect(await run((adapter) => adapter.getEvent(reader, moved, options))).toMatchObject({
        remoteId: "lateshow",
        fields: { name: "Late show", timeFrom: "22:00", timeTo: "24:00", timeZone: "Europe/Prague", alertMinutes: 10 },
      });
      expect(
        await run((adapter) => adapter.getEvent(reader, { remoteId: "gone", href: null, etag: null }, options)),
      ).toBeNull();
    });

    describe("reading one event back", () => {
      /** Neither the event nor its calendar names a zone this server knows. */
      const unknownZone = { dateTime: "2026-11-25T10:00:00", timeZone: "Mars/Olympus" };
      const standup = { dateTime: "2026-11-25T09:00:00-05:00", timeZone: "America/New_York" };
      const single = { id: "read", etag: '"r1"', status: "confirmed", summary: "Read", start: standup };
      const override = { ...single, recurringEventId: "standup", originalStartTime: standup };

      /** Answers `event` for its read, and for a full listing of the calendar beside the `standup` master. */
      async function reading(event: Record<string, unknown>, calendarZone = "Mars/Olympus") {
        google
          .on("GET", `/users/me/calendarList/${PRIMARY}`, () => ({ status: 200, body: { timeZone: calendarZone } }))
          .on("GET", `/calendars/${PRIMARY}/events/read`, () => ({ status: 200, body: event }))
          .on("GET", `/calendars/${PRIMARY}/events/standup`, () => ({ status: 200, body: standupMaster() }))
          .on("GET", `/calendars/${PRIMARY}/events`, () => ({
            status: 200,
            body: { timeZone: calendarZone, nextSyncToken: "s", items: [standupMaster(), event] },
          }));
        const run = adapterIn(await createGoogleAccount(GRANT));
        const options = { window: { start: "2026-11-01", end: "2026-12-31" }, signal: signal() };
        return {
          get: () =>
            run((adapter) => adapter.getEvent(calendar, { remoteId: "read", href: null, etag: '"r1"' }, options)),
          fetch: () => run((adapter) => adapter.fetchChanges(calendar, null, options)),
        };
      }

      it.each<[string, Record<string, unknown>]>([
        ["a single event in a zone nobody knows", { ...single, start: unknownZone }],
        ["a single event without a start", { ...single, start: undefined }],
        ["an override in a zone nobody knows", { ...override, start: unknownZone }],
        ["an override without its original start", { ...override, originalStartTime: undefined }],
      ])("fails as invalidResponse for %s, which a fetch leaves out", async (_case, event) => {
        const { get, fetch } = await reading(event);

        await expect(get()).rejects.toMatchObject({ code: "invalidResponse" });

        expect((await fetch()).upserts.map(({ remoteId }) => remoteId)).toEqual(["standup"]);
      });

      it.each([
        ["in UTC", "EXDATE:20261202T140000Z", "2026-12-02T09:00"],
        ["in another zone", "EXDATE;TZID=Europe/Prague:20261202T150000", "2026-12-02T09:00"],
        ["in the series' zone", "EXDATE:20261202T090000", "2026-12-02T09:00"],
      ])("reads a day that Google excludes %s as the start it has in the series' zone", async (_case, line, start) => {
        google.on("GET", `/calendars/${PRIMARY}/events/read/instances`, () => ({ status: 200, body: { items: [] } }));
        const { get } = await reading({ ...single, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE", line] });

        expect((await get())?.fields.exceptionDates).toEqual([start]);
      });

      describe.each([
        {
          what: "with a time, of an all-day series",
          start: { date: "2026-11-25" },
          extra: "20261205T010000Z",
          original: { dateTime: "2026-12-05T01:00:00Z", timeZone: "America/New_York" },
          read: null,
        },
        {
          what: "without a time, of a series with one",
          start: standup,
          extra: "20261205",
          original: { date: "2026-12-05" },
          read: null,
        },
        {
          what: "at another time than the series",
          start: standup,
          extra: "20261205T190000Z",
          original: { dateTime: "2026-12-05T14:00:00-05:00" },
          read: null,
        },
        {
          what: "at the time of the series",
          start: standup,
          extra: "20261205T140000Z",
          original: { dateTime: "2026-12-05T09:00:00-05:00" },
          read: ["2026-12-05T09:00"],
        },
      ])("an extra date $what", ({ start, extra, original, read }) => {
        const instance = { id: "extra", status: "cancelled", recurringEventId: "read", originalStartTime: original };

        it.each([
          { by: "an EXDATE", lines: [`EXDATE:${extra}`], items: [] },
          { by: "a cancelled instance", lines: [], items: [instance] },
        ])(
          `is ${read === null ? "no excluded day" : "an excluded day"} when $by excludes it`,
          async ({ lines, items }) => {
            google.on("GET", `/calendars/${PRIMARY}/events/read/instances`, () => ({ status: 200, body: { items } }));
            const recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=WE", `RDATE:${extra}`, ...lines];
            const { get } = await reading({ ...single, start, recurrence });

            expect((await get())?.fields.exceptionDates).toEqual(read);
          },
        );
      });

      it("reads an event whose zone is an offset at the same instant in its calendar's zone", async () => {
        const start = { dateTime: "2026-11-25T09:00:00+02:00", timeZone: "+02:00" };
        const end = { dateTime: "2026-11-25T10:00:00+02:00", timeZone: "+02:00" };
        const { get, fetch } = await reading({ ...single, start, end }, "Europe/Prague");
        const fields = { date: "2026-11-25", timeFrom: "08:00", timeTo: "09:00", timeZone: "Europe/Prague" };

        expect(await get()).toMatchObject({ remoteId: "read", fields });
        expect((await fetch()).upserts.find(({ remoteId }) => remoteId === "read")).toMatchObject({ fields });
      });

      it.each<[string, Reply]>([
        ["is gone", { status: 404 }],
        ["is cancelled", { status: 200, body: { id: "standup", status: "cancelled" } }],
      ])("answers an override Google still has when its master %s", async (_case, master) => {
        google.on("GET", `/calendars/${PRIMARY}/events/standup`, () => master);

        expect(await (await reading(override)).get()).toMatchObject({
          remoteId: "read",
          seriesRemoteId: "standup",
          fields: { recurrenceId: "2026-11-25T09:00", timeZone: "America/New_York" },
        });
      });

      it.each<[string, Record<string, unknown>]>([
        ["single event", single],
        ["override", override],
      ])("answers a readable %s, and null for it once cancelled", async (_case, event) => {
        expect(await (await reading(event)).get()).toMatchObject({ remoteId: "read", fields: { timeFrom: "09:00" } });
        google.reset();
        // Google keeps no times of some cancelled events.
        expect(await (await reading({ ...event, status: "cancelled", start: undefined })).get()).toBeNull();
      });
    });

    describe("an event whose details the account's role hides", () => {
      const at = (day: string, hour: string) => ({ dateTime: `${day}T${hour}:00+01:00`, timeZone: "Europe/Prague" });
      const event = (visibility?: string) => ({
        id: "read",
        etag: '"r1"',
        status: "confirmed",
        visibility,
        start: at("2026-11-25", "09:00"),
        end: at("2026-11-25", "10:00"),
      });
      const series = { ...event("private"), id: "series", recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"] };
      const exception = {
        ...event("private"),
        id: "exception",
        recurringEventId: "series",
        originalStartTime: at("2026-12-02", "09:00"),
        start: at("2026-12-02", "11:00"),
        end: at("2026-12-02", "12:00"),
      };
      const options = () => ({ window: { start: "2026-11-01", end: "2026-12-31" }, signal: signal() });
      const refOf = (remoteId: string) => ({ remoteId, href: null, etag: null });

      /** Google answering `events` to an account with `role`, `undefined` being an answer that names no role. */
      function answering(role: string | undefined, events: readonly { id: string; status: string }[]) {
        google.reset().on("GET", `/users/me/calendarList/${PRIMARY}`, () => ({
          status: 200,
          body: { timeZone: "Europe/Prague", accessRole: role },
        }));
        google.on("GET", `/calendars/${PRIMARY}/events`, () => ({
          status: 200,
          body: { timeZone: "Europe/Prague", nextSyncToken: "s", accessRole: role, items: events },
        }));
        for (const listed of [...events, series, exception]) {
          google.on("GET", `/calendars/${PRIMARY}/events/${listed.id}`, () => ({ status: 200, body: listed }));
        }
        google.on("GET", `/calendars/${PRIMARY}/events/series/instances`, () => ({
          status: 200,
          body: { items: events.filter(({ status }) => status === "cancelled") },
        }));
      }

      it.each<[string | undefined, string | undefined, boolean]>([
        ["owner", "private", false],
        ["writer", "private", false],
        ["writer", "confidential", false],
        ["writerWithoutPrivateAccess", "private", true],
        ["writerWithoutPrivateAccess", "confidential", true],
        ["writerWithoutPrivateAccess", "default", false],
        ["reader", "private", true],
        ["reader", undefined, false],
        ["reader", "public", false],
        ["freeBusyReader", "private", true],
        ["freeBusyReader", undefined, true],
        ["freeBusyReader", "public", false],
        [undefined, "private", false],
      ])(
        "role %s, visibility %s: hidden %s, in both listings and in its own read",
        async (role, visibility, hidden) => {
          const run = adapterIn(await createGoogleAccount(GRANT));
          answering(role, [event(visibility)]);
          const marks = await run(async (adapter) => {
            const full = await adapter.fetchChanges(calendar, null, options());
            const incremental = await adapter.fetchChanges(calendar, { syncToken: "s", ctag: null }, options());
            expect([full.full, incremental.full]).toEqual([true, false]);
            const read = await adapter.getEvent(calendar, refOf("read"), options());
            return [...full.upserts, ...incremental.upserts, read].map((remote) => remote?.detailsHidden ?? false);
          });
          expect(marks).toEqual([hidden, hidden, hidden]);
        },
      );

      it("marks a series and its exception, also a series read because only its exception changed", async () => {
        const run = adapterIn(await createGoogleAccount(GRANT));
        const marksOf = (remotes: readonly { remoteId: string; detailsHidden?: true | undefined }[]) =>
          Object.fromEntries(remotes.map((remote) => [remote.remoteId, remote.detailsHidden]));
        const both = { series: true, exception: true };
        answering("reader", [series, exception]);
        const full = await run((adapter) => adapter.fetchChanges(calendar, null, options()));
        expect(marksOf(full.upserts)).toEqual(both);

        answering("reader", [exception]);
        const incremental = await run((adapter) =>
          adapter.fetchChanges(calendar, { syncToken: "s", ctag: null }, options()),
        );
        expect(marksOf(incremental.upserts)).toEqual(both);
        expect(await run((adapter) => adapter.getEvent(calendar, refOf("exception"), options()))).toMatchObject({
          detailsHidden: true,
        });
      });

      it.each([
        { hidesRule: true, recurrence: undefined, excluded: null },
        { hidesRule: false, recurrence: series.recurrence, excluded: ["2026-12-02T09:00"] },
      ])("names a hidden series' excluded days only with its rule, rule hidden: $hidesRule", async (given) => {
        const run = adapterIn(await createGoogleAccount(GRANT));
        const { recurringEventId, originalStartTime } = exception;
        const cancelled = { id: "cancelled", etag: '"c"', status: "cancelled", recurringEventId, originalStartTime };
        const master = { ...series, recurrence: given.recurrence };
        answering("reader", [master, cancelled]);
        const { upserts, read } = await run(async (adapter) => ({
          ...(await adapter.fetchChanges(calendar, null, options())),
          read: await adapter.getEvent(calendar, refOf("series"), options()),
        }));
        expect([upserts[0], read].map((remote) => remote?.fields.exceptionDates)).toEqual([
          given.excluded,
          given.excluded,
        ]);
      });

      it("reads the role before the event, in one request each", async () => {
        const run = adapterIn(await createGoogleAccount(GRANT));
        answering("reader", [event("private")]);
        await run((adapter) => adapter.getEvent(calendar, refOf("read"), options()));
        expect(google.requests.map(({ path }) => path)).toEqual([
          `/users/me/calendarList/${PRIMARY}`,
          `/calendars/${PRIMARY}/events/read`,
        ]);
      });

      it("answers an event that is gone as null and fails for a live one when the account lost the calendar", async () => {
        const run = adapterIn(await createGoogleAccount(GRANT));
        const read = () => run((adapter) => adapter.getEvent(calendar, refOf("read"), options()));
        const lost = () => google.reset().on("GET", `/users/me/calendarList/${PRIMARY}`, () => ({ status: 404 }));

        lost().on("GET", `/calendars/${PRIMARY}/events/read`, () => ({ status: 404 }));
        expect(await read()).toBeNull();
        lost().on("GET", `/calendars/${PRIMARY}/events/read`, () => ({ status: 200, body: event() }));
        await expect(read()).rejects.toThrow("status 404");
      });
    });

    it("a delete is conditional on the etag, an event already gone counts as deleted, and a 412 is a conflict", async () => {
      const replies = [{ status: 204 }, { status: 410 }, { status: 412 }];
      google.on("DELETE", `/calendars/${PRIMARY}/events/lateshow`, () => replies.shift());
      const run = adapterIn(await createGoogleAccount(GRANT));
      const ref = { remoteId: "lateshow", href: null, etag: '"e-late-1"' };

      await run((adapter) => adapter.deleteEvent(calendar, ref, signal()));
      await run((adapter) => adapter.deleteEvent(calendar, ref, signal()));
      await expect(run((adapter) => adapter.deleteEvent(calendar, ref, signal()))).rejects.toBeInstanceOf(
        CalendarSyncEventConflictError,
      );
      expect(google.requests.map((request) => request.headers.get("if-match"))).toEqual([
        '"e-late-1"',
        '"e-late-1"',
        '"e-late-1"',
      ]);
    });

    it("answers an invitation by patching only the account's attendee with guest notification", async () => {
      const meeting = {
        id: "review",
        etag: '"e-review-1"',
        iCalUID: "review@google.com",
        sequence: 2,
        status: "confirmed",
        summary: "Design review",
        start: { dateTime: "2026-11-27T10:00:00+01:00", timeZone: "Europe/Prague" },
        end: { dateTime: "2026-11-27T11:00:00+01:00", timeZone: "Europe/Prague" },
        organizer: { email: "olga@example.test", displayName: "Olga" },
        attendees: [
          { email: "olga@example.test", responseStatus: "accepted" },
          { email: "me.alias@example.test", self: true, responseStatus: "needsAction" },
        ],
      };
      google.on("GET", `/calendars/${PRIMARY}/events/review`, () => ({ status: 200, body: meeting }));
      google.on("PATCH", `/calendars/${PRIMARY}/events/review`, () => ({
        status: 200,
        body: { ...meeting, etag: '"e-review-2"' },
      }));
      google.on("GET", `/users/me/calendarList/${PRIMARY}`, () => ({
        status: 200,
        body: { timeZone: "Europe/Prague", defaultReminders: [] },
      }));
      google.on("GET", `/calendars/${PRIMARY}/events/gone`, () => ({ status: 404 }));
      const run = adapterIn(await createGoogleAccount(GRANT));
      const ref = { remoteId: "review", href: null, etag: '"e-review-1"' };
      const options = { window: { start: "2026-11-01", end: "2026-12-31" }, signal: signal() };

      expect(await run((adapter) => adapter.getEvent(calendar, ref, options))).toMatchObject({
        icalUid: "review@google.com",
        sequence: 2,
        selfStatus: "needsAction",
      });
      const answer = { response: "tentative", attendeeEmails: [PRIMARY] } as const;
      expect(await run((adapter) => adapter.respondToInvitation(calendar, ref, answer, signal()))).toBe("answered");
      const patch = google.requests.find((request) => request.method === "PATCH");
      expect(patch?.query.get("sendUpdates")).toBe("all");
      expect(patch?.body).toEqual({
        attendees: [{ email: "me.alias@example.test", responseStatus: "tentative" }],
        attendeesOmitted: true,
      });
      expect(
        await run((adapter) =>
          adapter.respondToInvitation(calendar, { remoteId: "gone", href: null, etag: null }, answer, signal()),
        ),
      ).toBe("gone");
    });

    it("answers one occurrence on the series' instance at its original start", async () => {
      const instance = {
        id: "standup_20261125T140000Z",
        etag: '"o1"',
        status: "confirmed",
        recurringEventId: "standup",
        originalStartTime: { dateTime: "2026-11-25T09:00:00-05:00", timeZone: "America/New_York" },
        start: { dateTime: "2026-11-25T09:00:00-05:00", timeZone: "America/New_York" },
        end: { dateTime: "2026-11-25T09:30:00-05:00", timeZone: "America/New_York" },
        organizer: { email: "olga@example.test" },
        attendees: [{ email: "me.alias@example.test", self: true, responseStatus: "accepted" }],
      };
      google.on("GET", `/calendars/${PRIMARY}/events/standup/instances`, () => ({
        status: 200,
        body: { items: [instance] },
      }));
      google.on("GET", `/calendars/${PRIMARY}/events/standup_20261125T140000Z`, () => ({
        status: 200,
        body: instance,
      }));
      google.on("PATCH", `/calendars/${PRIMARY}/events/standup_20261125T140000Z`, () => ({
        status: 200,
        body: { ...instance, etag: '"o2"' },
      }));
      google.on("GET", `/users/me/calendarList/${PRIMARY}`, () => ({
        status: 200,
        body: { timeZone: "America/New_York", defaultReminders: [] },
      }));
      const run = adapterIn(await createGoogleAccount(GRANT));
      const answer = {
        response: "declined",
        attendeeEmails: [PRIMARY],
        occurrence: { recurrenceId: "2026-11-25T09:00", timeZone: "America/New_York" },
      } as const;

      expect(
        await run((adapter) =>
          adapter.respondToInvitation(calendar, { remoteId: "standup", href: null, etag: '"e-1"' }, answer, signal()),
        ),
      ).toBe("answered");
      const patch = google.requests.find((request) => request.method === "PATCH");
      expect(patch?.path).toBe(`/calendars/${PRIMARY}/events/standup_20261125T140000Z`);
      expect(patch?.body).toEqual({
        attendees: [{ email: "me.alias@example.test", responseStatus: "declined" }],
        attendeesOmitted: true,
      });
    });

    it("refuses one occurrence the series does not have", async () => {
      google.on("GET", `/calendars/${PRIMARY}/events/standup/instances`, () => ({ status: 200, body: { items: [] } }));
      const run = adapterIn(await createGoogleAccount(GRANT));
      const answer = {
        response: "accepted",
        attendeeEmails: [PRIMARY],
        occurrence: { recurrenceId: "2026-11-26T09:00", timeZone: "America/New_York" },
      } as const;

      await expect(
        run((adapter) =>
          adapter.respondToInvitation(calendar, { remoteId: "standup", href: null, etag: '"e-1"' }, answer, signal()),
        ),
      ).rejects.toBeInstanceOf(CalendarSyncWriteUnsupportedError);
      expect(google.requests.some((request) => request.method === "PATCH")).toBe(false);
    });

    describe("changing the attendees", () => {
      const event = {
        id: "review",
        etag: '"e-review-1"',
        status: "confirmed",
        organizer: { email: PRIMARY },
        attendees: [
          { email: "petr@example.test", displayName: "Petr", responseStatus: "accepted" },
          { email: "jana@example.test", responseStatus: "needsAction" },
        ],
      };
      const ref = { remoteId: "review", href: null, etag: '"e-review-1"' };
      const change = (overrides: Partial<AttendeeChange> = {}): AttendeeChange => ({
        add: [],
        remove: [],
        ownAddresses: [PRIMARY],
        asGuest: false,
        ...overrides,
      });

      it("patches the whole list with notifications to everyone, keeping the attendees that stay as they are", async () => {
        google.on("GET", `/calendars/${PRIMARY}/events/review`, () => ({ status: 200, body: event }));
        google.on("PATCH", `/calendars/${PRIMARY}/events/review`, () => ({ status: 200, body: event }));
        const run = adapterIn(await createGoogleAccount(GRANT));

        const outcome = await run((adapter) =>
          adapter.changeAttendees(
            calendar,
            ref,
            change({ add: [{ email: "anna@example.test", name: "Anna" }], remove: ["JANA@example.test"] }),
            signal(),
          ),
        );

        expect(outcome).toBe("changed");
        const patch = google.requests.find((request) => request.method === "PATCH");
        expect(patch?.query.get("sendUpdates")).toBe("all");
        expect(patch?.headers.get("if-match")).toBe('"e-review-1"');
        expect(patch?.body).toEqual({
          attendees: [
            { email: "petr@example.test", displayName: "Petr", responseStatus: "accepted" },
            { email: "anna@example.test", displayName: "Anna" },
          ],
        });
      });

      it("sends nothing for an address already listed, and lets a guest add where the organizer allows it", async () => {
        const guestEvent = { ...event, organizer: { email: "olga@example.test" } };
        google.on("GET", `/calendars/${PRIMARY}/events/review`, () => ({ status: 200, body: guestEvent }));
        google.on("PATCH", `/calendars/${PRIMARY}/events/review`, () => ({ status: 200, body: guestEvent }));
        const run = adapterIn(await createGoogleAccount(GRANT));

        expect(
          await run((adapter) =>
            adapter.changeAttendees(
              calendar,
              ref,
              change({ add: [{ email: "petr@example.test", name: null }] }),
              signal(),
            ),
          ),
        ).toBe("changed");
        expect(google.requests.some((request) => request.method === "PATCH")).toBe(false);

        expect(
          await run((adapter) =>
            adapter.changeAttendees(
              calendar,
              ref,
              change({ add: [{ email: "anna@example.test", name: null }], asGuest: true }),
              signal(),
            ),
          ),
        ).toBe("changed");
        expect(google.requests.filter((request) => request.method === "PATCH")).toHaveLength(1);
      });

      it("refuses a guest's removal, and a guest's invitation the organizer turned off, without a write", async () => {
        google.on("GET", `/calendars/${PRIMARY}/events/review`, () => ({
          status: 200,
          body: { ...event, organizer: { email: "olga@example.test" }, guestsCanInviteOthers: false },
        }));
        const run = adapterIn(await createGoogleAccount(GRANT));

        await expect(
          run((adapter) =>
            adapter.changeAttendees(calendar, ref, change({ remove: ["petr@example.test"], asGuest: true }), signal()),
          ),
        ).rejects.toBeInstanceOf(CalendarSyncWriteUnsupportedError);
        await expect(
          run((adapter) =>
            adapter.changeAttendees(
              calendar,
              ref,
              change({ add: [{ email: "anna@example.test", name: null }], asGuest: true }),
              signal(),
            ),
          ),
        ).rejects.toBeInstanceOf(CalendarSyncWriteUnsupportedError);
        expect(google.requests.some((request) => request.method === "PATCH")).toBe(false);
      });

      it("reports an Event the provider no longer has as gone, and a changed one as a conflict", async () => {
        google.on("GET", `/calendars/${PRIMARY}/events/gone`, () => ({ status: 404 }));
        google.on("GET", `/calendars/${PRIMARY}/events/review`, () => ({ status: 200, body: event }));
        google.on("PATCH", `/calendars/${PRIMARY}/events/review`, () => ({ status: 412 }));
        const run = adapterIn(await createGoogleAccount(GRANT));
        const add = change({ add: [{ email: "anna@example.test", name: null }] });

        expect(
          await run((adapter) =>
            adapter.changeAttendees(calendar, { remoteId: "gone", href: null, etag: null }, add, signal()),
          ),
        ).toBe("gone");
        await expect(run((adapter) => adapter.changeAttendees(calendar, ref, add, signal()))).rejects.toBeInstanceOf(
          CalendarSyncEventConflictError,
        );
      });

      it("changes one occurrence on the series' instance", async () => {
        const instance = {
          ...event,
          id: "standup_20261125T140000Z",
          recurringEventId: "standup",
          originalStartTime: { dateTime: "2026-11-25T09:00:00-05:00", timeZone: "America/New_York" },
          start: { dateTime: "2026-11-25T09:00:00-05:00", timeZone: "America/New_York" },
          end: { dateTime: "2026-11-25T09:30:00-05:00", timeZone: "America/New_York" },
        };
        google.on("GET", `/calendars/${PRIMARY}/events/standup/instances`, () => ({
          status: 200,
          body: { items: [instance] },
        }));
        google.on("GET", `/calendars/${PRIMARY}/events/standup_20261125T140000Z`, () => ({
          status: 200,
          body: instance,
        }));
        google.on("PATCH", `/calendars/${PRIMARY}/events/standup_20261125T140000Z`, () => ({
          status: 200,
          body: instance,
        }));
        const run = adapterIn(await createGoogleAccount(GRANT));

        expect(
          await run((adapter) =>
            adapter.changeAttendees(
              calendar,
              { remoteId: "standup", href: null, etag: '"e-1"' },
              change({
                add: [{ email: "anna@example.test", name: null }],
                occurrence: { recurrenceId: "2026-11-25T09:00", timeZone: "America/New_York" },
              }),
              signal(),
            ),
          ),
        ).toBe("changed");
        const patch = google.requests.find((request) => request.method === "PATCH");
        expect(patch?.path).toBe(`/calendars/${PRIMARY}/events/standup_20261125T140000Z`);
      });
    });

    it("an adapter running in another tenant cannot use the account's credential", async () => {
      const run = adapterIn(await createGoogleAccount(GRANT), foreign);
      await expect(run((adapter) => adapter.listCalendars(signal()))).rejects.toThrow(/No OAuth credential/);
      expect(google.tokenRequests).toBe(0);
      expect(google.requests).toEqual([]);
    });
  });
});
