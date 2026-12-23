// Microsoft Graph and Google Calendar as stateful HTTP stand-ins behind the real adapters, each with one calendar and
// one event, for tests of what a push leaves of the event at the provider. A PATCH does what the providers document: a
// property in the body replaces the stored one, `null` clears it at Google, and an absent one is kept.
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

export class CalendarHttpProviders {
  /** Every PATCH an adapter sent, refused ones included, in order. */
  readonly patches: { provider: HttpCalendarProviderName; status: number; body: JsonObject }[] = [];
  private version = 1;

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

  /** A change made at the provider: its next conditional write from here is refused. */
  changeAtProvider(provider: HttpCalendarProviderName, change: JsonObject): void {
    if (provider === "graph") this.graphEvent = { ...this.graphEvent, ...change, "@odata.etag": this.nextEtag("W/") };
    else this.googleEvent = { ...this.googleEvent, ...change, etag: this.nextEtag("") };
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
        return Response.json({ value: [{ id: "work", name: "Calendar", canEdit: true }] });
      case "graph.microsoft.com GET /v1.0/me/calendars/work/calendarView/delta":
        return Response.json({
          value: [this.graphAnswer(headers)],
          "@odata.deltaLink": `${url.origin}${url.pathname}?$deltatoken=t`,
        });
      case "graph.microsoft.com GET /v1.0/me/events/graph-review":
        return Response.json(this.graphAnswer(headers));
      case "graph.microsoft.com PATCH /v1.0/me/events/graph-review": {
        if (!this.accepts("graph", headers, this.graphEvent["@odata.etag"], patch)) {
          return Response.json({}, { status: 412 });
        }
        this.graphEvent = { ...this.graphEvent, ...patch, "@odata.etag": this.nextEtag("W/") };
        return Response.json(this.graphAnswer(headers));
      }
      case "www.googleapis.com GET /calendar/v3/users/me/calendarList":
        return Response.json({ items: [{ id: "mine", summary: "Mine", accessRole: "owner" }] });
      case "www.googleapis.com GET /calendar/v3/users/me/calendarList/mine":
        return Response.json({ timeZone: "Europe/Prague", defaultReminders: [] });
      case "www.googleapis.com GET /calendar/v3/calendars/mine/events":
        return Response.json({ timeZone: "Europe/Prague", nextSyncToken: "s", items: [this.googleEvent] });
      case "www.googleapis.com GET /calendar/v3/calendars/mine/events/google-dentist":
        return Response.json(this.googleEvent);
      case "www.googleapis.com PATCH /calendar/v3/calendars/mine/events/google-dentist": {
        if (!this.accepts("google", headers, this.googleEvent.etag, patch)) {
          return Response.json({}, { status: 412 });
        }
        const merged = { ...this.googleEvent, ...patch, etag: this.nextEtag("") };
        this.googleEvent = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null));
        return Response.json(this.googleEvent);
      }
      default:
        throw new Error(`The calendar stand-in has no answer to ${request} at ${url.host}`);
    }
  };

  private accepts(provider: HttpCalendarProviderName, headers: Headers, etag: unknown, body: JsonObject): boolean {
    const accepted = headers.get("if-match") === etag;
    this.patches.push({ provider, status: accepted ? 200 : 412, body });
    return accepted;
  }

  private nextEtag(prefix: string): string {
    this.version += 1;
    return `${prefix}"${this.version}"`;
  }

  /** Graph renders an HTML body as text when the `Prefer` header asks for it; what it stores is unchanged. */
  private graphAnswer(headers: Headers): JsonObject {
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
