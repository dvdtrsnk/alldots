// Microsoft Graph and Google Calendar as stateful HTTP stand-ins behind the real adapters, each with one calendar and
// one event a push can change, for tests of what a push leaves of the event at the provider; Google may list others. A
// PATCH does what the providers document: a property in the body replaces the stored one, `null` clears it at Google,
// and an absent one is kept. A private event is answered without its details to an account that may not see them.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { setGoogleCalendarSyncRuntime } from "../calendar/sync/adapters/google/googleCalendarAdapter.js";
import { setGraphCalendarSyncRuntime } from "../calendar/sync/adapters/graph/graphCalendarAdapter.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { storeCredential } from "../credentials/externalCredentialsStore.js";
import { withTransaction } from "../db/pool.js";
import { ensureMailAccountSyncState, recordGrantedOauthScopes } from "../mail/mailAccountSyncStateStore.js";
import { writeMailboxAddresses } from "../mail/mailboxAddresses.js";

const jsonObject = z.record(z.string(), z.unknown());
type JsonObject = z.infer<typeof jsonObject>;

export type HttpCalendarProviderName = "graph" | "google";

export const GRAPH_HTML_BODY =
  '<html><body><p><b>Salary</b> talk, see <a href="https://example.test/doc">the doc</a></p></body></html>';
/** What Graph answers for `GRAPH_HTML_BODY` when asked for bodies as text. */
const GRAPH_TEXT_BODY = "Salary talk, see the doc<https://example.test/doc>";

export const GOOGLE_REMINDERS = {
  useDefault: false,
  overrides: [
    { method: "popup", minutes: 10 },
    { method: "email", minutes: 60 },
    { method: "popup", minutes: 1440 },
  ],
};

/** What Google leaves of an event whose details the account may not see. */
const GOOGLE_VISIBLE_KEYS = new Set([
  "id",
  "etag",
  "status",
  "visibility",
  "start",
  "end",
  "iCalUID",
  "sequence",
  "recurringEventId",
  "originalStartTime",
]);
const GOOGLE_EVENTS_PATH = "/calendar/v3/calendars/mine/events";

export class CalendarHttpProviders {
  /** Every PATCH an adapter sent, refused ones included, in order. */
  readonly patches: { provider: HttpCalendarProviderName; status: number; body: JsonObject }[] = [];
  /** How Google answered each listing of the calendar's events, in order. */
  readonly googleListings: ("full" | "incremental" | "expired")[] = [];
  /** The account's role on the Google calendar; Google names none while it is undefined. */
  googleRole: string | undefined = "owner";
  /** Whether the Graph calendar shows the account private events; Graph does not say while it is undefined. */
  canViewPrivateItems: boolean | undefined;
  private version = 1;
  private googleTokenExpired = false;

  /** The `Review` of the Graph account, id `graph-review`. */
  graphEvent: JsonObject = {
    id: "graph-review",
    "@odata.etag": 'W/"1"',
    type: "singleInstance",
    subject: "Review",
    body: { contentType: "html", content: GRAPH_HTML_BODY },
    isAllDay: false,
    isCancelled: false,
    isOrganizer: true,
    isReminderOn: true,
    reminderMinutesBeforeStart: 15,
    originalStartTimeZone: "Central Europe Standard Time",
    start: { dateTime: "2026-11-24T13:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-11-24T14:30:00.0000000", timeZone: "UTC" },
    location: { displayName: "Room 4", address: { city: "Prague" } },
    attendees: [],
  };

  /** The instances of the Graph event when a test makes it a series. */
  graphInstances: JsonObject[] = [];

  /** The `Dentist` of the Google account, id `google-dentist`. */
  googleEvent: JsonObject = {
    id: "google-dentist",
    etag: '"1"',
    status: "confirmed",
    summary: "Dentist",
    description: "<b>Bring</b> the card",
    location: "Clinic",
    start: { dateTime: "2026-11-25T10:00:00+01:00", timeZone: "Europe/Prague" },
    end: { dateTime: "2026-11-25T11:00:00+01:00", timeZone: "Europe/Prague" },
    iCalUID: `${randomUUID()}@google.com`,
    source: { title: "Card", url: "https://example.test/card" },
    reminders: GOOGLE_REMINDERS,
  };

  /** The other events of the Google calendar, as Google keeps them for an account that sees everything. */
  googleOthers: JsonObject[] = [];

  /** A change made at the provider: its next conditional write from here is refused. */
  changeAtProvider(provider: HttpCalendarProviderName, change: JsonObject): void {
    if (provider === "graph") this.graphEvent = { ...this.graphEvent, ...change, "@odata.etag": this.nextEtag("W/") };
    else this.googleEvent = { ...this.googleEvent, ...change, etag: this.nextEtag("") };
  }

  /** The Google account gets another role, for which Google refuses the sync tokens it gave before. */
  changeGoogleRole(role: string): void {
    this.googleRole = role;
    this.googleTokenExpired = true;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname.endsWith("/token")) {
      return Response.json({ access_token: "access", expires_in: 3600, token_type: "Bearer" });
    }
    const path = decodeURIComponent(url.pathname);
    const headers = new Headers(init?.headers);
    const request = `${init?.method ?? "GET"} ${path}`;
    const patch = typeof init?.body === "string" ? jsonObject.parse(JSON.parse(init.body)) : {};
    switch (`${url.host} ${request}`) {
      case "graph.microsoft.com GET /v1.0/me/calendars":
        return Response.json({
          value: [{ id: "work", name: "Calendar", canEdit: true, canViewPrivateItems: this.canViewPrivateItems }],
        });
      case "graph.microsoft.com GET /v1.0/me/calendars/work":
        return Response.json({ id: "work", canViewPrivateItems: this.canViewPrivateItems });
      case "graph.microsoft.com GET /v1.0/me/calendars/work/calendarView/delta":
        return Response.json({
          value: [this.graphAnswer(headers)],
          "@odata.deltaLink": `${url.origin}${url.pathname}?$deltatoken=t`,
        });
      case "graph.microsoft.com GET /v1.0/me/events/graph-review":
        return Response.json(this.graphAnswer(headers));
      case "graph.microsoft.com GET /v1.0/me/events/graph-review/instances":
        return Response.json({ value: this.graphInstances });
      case "graph.microsoft.com PATCH /v1.0/me/events/graph-review": {
        const status = this.answerToPatch("graph", headers, this.graphEvent["@odata.etag"], patch);
        if (status !== 200) return Response.json({}, { status });
        this.graphEvent = { ...this.graphEvent, ...patch, "@odata.etag": this.nextEtag("W/") };
        return Response.json(this.graphAnswer(headers));
      }
      case "www.googleapis.com GET /calendar/v3/users/me/calendarList":
        return Response.json({ items: [{ id: "mine", summary: "Mine", accessRole: this.googleRole }] });
      case "www.googleapis.com GET /calendar/v3/users/me/calendarList/mine":
        return Response.json({ timeZone: "Europe/Prague", defaultReminders: [], accessRole: this.googleRole });
      case `www.googleapis.com GET ${GOOGLE_EVENTS_PATH}`:
        return this.googleListing(url.searchParams.has("syncToken"));
      case `www.googleapis.com PATCH ${GOOGLE_EVENTS_PATH}/google-dentist`: {
        const status = this.answerToPatch("google", headers, this.googleEvent.etag, patch);
        if (status !== 200) return Response.json({}, { status });
        const merged = { ...this.googleEvent, ...patch, etag: this.nextEtag("") };
        this.googleEvent = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null));
        return Response.json(this.googleEvent);
      }
      default: {
        const answer = init?.method === undefined || init.method === "GET" ? this.googleRead(path) : null;
        if (answer !== null) return answer;
        throw new Error(`The calendar stand-in has no answer to ${request} at ${url.host}`);
      }
    }
  };

  private googleListing(incremental: boolean): Response {
    if (incremental && this.googleTokenExpired) {
      this.googleListings.push("expired");
      return Response.json({}, { status: 410 });
    }
    this.googleTokenExpired = false;
    this.googleListings.push(incremental ? "incremental" : "full");
    return Response.json({
      timeZone: "Europe/Prague",
      accessRole: this.googleRole,
      nextSyncToken: "s",
      items: this.googleEvents().map((event) => this.googleAnswer(event)),
    });
  }

  /** One event of the Google calendar, or the instances of a series among them; `null` for any other path. */
  private googleRead(path: string): Response | null {
    const [, id, instances] = /^\/calendar\/v3\/calendars\/mine\/events\/([^/]+)(\/instances)?$/.exec(path) ?? [];
    const event = this.googleEvents().find((candidate) => candidate.id === id);
    if (event === undefined) return null;
    if (instances === undefined) return Response.json(this.googleAnswer(event));
    const items = this.googleEvents().filter(({ recurringEventId }) => recurringEventId === id);
    return Response.json({ timeZone: "Europe/Prague", items: items.map((item) => this.googleAnswer(item)) });
  }

  private googleEvents(): JsonObject[] {
    return [this.googleEvent, ...this.googleOthers];
  }

  private hidesAtGoogle({ visibility }: JsonObject): boolean {
    return visibility === "private" && !["owner", "writer", undefined].includes(this.googleRole);
  }

  private googleAnswer(event: JsonObject): JsonObject {
    if (!this.hidesAtGoogle(event)) return event;
    return Object.fromEntries(Object.entries(event).filter(([key]) => GOOGLE_VISIBLE_KEYS.has(key)));
  }

  /** 412 for a version that is not the stored one, 403 for an event whose details the account may not see, else 200. */
  private answerToPatch(provider: HttpCalendarProviderName, headers: Headers, etag: unknown, body: JsonObject): number {
    const hidden = provider === "graph" ? this.hidesAtGraph() : this.hidesAtGoogle(this.googleEvent);
    const status = headers.get("if-match") !== etag ? 412 : hidden ? 403 : 200;
    this.patches.push({ provider, status, body });
    return status;
  }

  private nextEtag(prefix: string): string {
    this.version += 1;
    return `${prefix}"${this.version}"`;
  }

  private hidesAtGraph(): boolean {
    return this.canViewPrivateItems === false && this.graphEvent.sensitivity === "private";
  }

  /** Graph renders an HTML body as text when the `Prefer` header asks for it; what it stores is unchanged. */
  private graphAnswer(headers: Headers): JsonObject {
    if (this.hidesAtGraph()) {
      const empty = { subject: "", body: { contentType: "text", content: "" }, location: { displayName: "" } };
      return { ...this.graphEvent, ...empty, recurrence: undefined };
    }
    const body = z.object({ contentType: z.string() }).parse(this.graphEvent.body);
    const asText = headers.get("prefer")?.includes('outlook.body-content-type="text"') === true;
    return body.contentType === "html" && asText
      ? { ...this.graphEvent, body: { contentType: "text", content: GRAPH_TEXT_BODY } }
      : this.graphEvent;
  }
}

/** Sends the production adapters of this process to `providers`, or, with `null`, takes their runtime away again. */
export function useCalendarHttpProviders(pool: Pool, providers: Pick<CalendarHttpProviders, "fetch"> | null): void {
  const runtime =
    providers === null ? null : { pool, clientId: "client", clientSecret: "secret", fetchImpl: providers.fetch };
  setGraphCalendarSyncRuntime(runtime);
  setGoogleCalendarSyncRuntime(runtime);
}

/** Creates a Microsoft or Google account with Calendars on in the tenant, runs its first pass and answers its item id. */
export async function syncHttpCalendarAccount(
  pool: Pool,
  tenantId: string,
  provider: HttpCalendarProviderName,
): Promise<string> {
  const inTenant = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(tenantId, () => withTransaction(pool, fn));
  const mailboxes = await inTenant((client) => getDatabaseByModuleId(client, "mailboxes"));
  if (mailboxes === null) throw new Error("The tenant has no Mailboxes database");
  const accountItemId = await inTenant(async (client) => {
    const mailbox = await createChokePoint(pool).createItem({
      databaseId: mailboxes.id,
      properties: {
        name: provider,
        provider: provider === "graph" ? "outlook" : "gmail",
        mailEnabled: true,
        calendarsEnabled: true,
      },
    });
    await writeMailboxAddresses(client, {
      mailboxesDatabaseId: mailboxes.id,
      mailboxItemId: mailbox.id,
      address: `me-${provider}@example.test`,
    });
    await storeCredential(client, { itemId: mailbox.id, credentialType: "oauth2_refresh_token", plaintext: "refresh" });
    await ensureMailAccountSyncState(client, {
      itemId: mailbox.id,
      syncMode: provider === "graph" ? "graph_api" : "gmail_api",
    });
    await recordGrantedOauthScopes(
      client,
      mailbox.id,
      provider === "graph"
        ? ["Mail.ReadWrite", "Calendars.ReadWrite", "offline_access"]
        : ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/calendar"],
    );
    return mailbox.id;
  });
  const result = await runInTenant(tenantId, () => handleCalendarAccountSyncTask(pool, { accountItemId }));
  if (result?.kind !== "applied") throw new Error(`The sync pass did not apply: ${result?.kind ?? "no result"}`);
  return accountItemId;
}
