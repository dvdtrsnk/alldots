import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  FakeCalendarProvider,
  remoteEvent,
  syncAccountCalendars,
} from "@alldots/data/testSupport/accountCalendarFixture";
import {
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  type PasswordResetMailer,
  type SpaceInvitationMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { ROUTE_MATRIX } from "../routeMatrix.js";
import { EXAMPLE_ID } from "../routeMatrix/exampleId.js";
import { bindSyncedEvent } from "@alldots/data/testSupport/boundEventAttach";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// Reading the bindings of a bound space Event and the switch that writes members' changes through, over the real
// dispatcher on a runtime role pool.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const spaceMailer: SpaceInvitationMailer = { async sendSpaceInvitationEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const errorBody = z.object({
  error: z.object({ code: z.string(), details: z.record(z.string(), z.unknown()).nullish() }),
});
const binding = z.object({
  bindings: z.array(z.object({ id: z.string(), role: z.string(), state: z.string(), userId: z.string().nullable() })),
  privateDetails: z.boolean(),
  writeThrough: z.boolean(),
});
const writeThrough = z.object({ writeThrough: z.boolean() });
const idList = z.object({ id: z.string() });
const offers = z.object({ invitations: z.array(z.object({ id: z.string(), role: z.string() })) });
const databases = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });

interface Caller {
  userId: string;
  tenantId: string;
  email: string;
  headers: Record<string, string>;
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

describe("calendar binding routes", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let server: Server;
  let baseUrl: string;
  let member: Caller;
  let viewer: Caller;
  let spaceId: string;
  const events = new Map<string, string>();

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      spaceInvitationMailer: spaceMailer,
      appBaseUrl: "https://alldots.example.test",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;

    [member, viewer] = [await newCaller(), await newCaller()];
    ({ spaceId } = await createSeededSpace(runtimePool, { ownerUserId: member.userId, name: "Family", project: true }));
    await joinAsViewer(viewer);

    const fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
    for (const remoteId of ["lunch", "listed", "locked"]) {
      fake.putEvent(
        "work",
        remoteEvent(remoteId, { name: remoteId, date: "2026-11-26", timeFrom: "12:00", timeTo: "13:00" }),
      );
    }
    fake.putEvent(
      "work",
      remoteEvent("weekly", {
        name: "Weekly",
        date: "2026-12-02",
        timeFrom: "09:00",
        timeTo: "09:30",
        timeZone: "Europe/Prague",
        recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      }),
    );
    await syncAccountCalendars(runtimePool, member.tenantId, member.userId, fake);
    for (const remoteId of ["lunch", "listed", "locked", "weekly"]) {
      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
        [member.tenantId, remoteId],
      );
      events.set(remoteId, idList.parse(rows[0]).id);
    }
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  async function newCaller(): Promise<Caller> {
    const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
    const email = `${randomUUID()}@example.test`;
    const user = await createUser(adminPool, {
      tenantId,
      email,
      passwordHash: await hashPassword(PASSWORD),
      locale: "en",
    });
    await provisionTenant(runtimePool, tenantId);
    const { token } = await runInTenant(tenantId, () =>
      login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
    );
    return {
      userId: user.id,
      tenantId,
      email,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    };
  }

  const call = (caller: Caller, method: Method, path: string, body?: unknown): Promise<Response> =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: caller.headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  async function joinAsViewer(invitee: Caller): Promise<void> {
    expect(
      (await call(member, "POST", `/api/spaces/${spaceId}/invitations`, { email: invitee.email, role: "viewer" }))
        .status,
    ).toBe(202);
    const offer = offers.parse(await (await call(invitee, "GET", "/api/space-invitations")).json()).invitations[0];
    if (!offer) throw new Error("The invitation was not offered");
    expect((await call(invitee, "POST", `/api/space-invitations/${offer.id}/accept`)).status).toBe(200);
  }

  async function databaseOf(caller: Caller, space: string | null, key: string): Promise<string> {
    const path = space === null ? "/api/databases" : `/api/spaces/${space}/api/databases`;
    const list = databases.parse(await (await call(caller, "GET", path)).json()).databases;
    const found = list.find((database) => database.key === key);
    if (!found) throw new Error(`no ${key} database`);
    return found.id;
  }

  /** Binds the member's synced Event to the space; answers the space Event's id. */
  async function bind(name: string, privateDetails = false): Promise<{ eventId: string }> {
    return bindSyncedEvent(runtimePool, {
      userId: member.userId,
      eventId: events.get(name)!,
      spaceId,
      projectId: null,
      privateDetails,
    });
  }

  async function refusal(response: Response): Promise<[number, string, unknown]> {
    const { error } = errorBody.parse(await response.json());
    return [response.status, error.code, error.details?.reason];
  }

  it("answers the binding of a bound Event to every member", async () => {
    const { eventId } = await bind("lunch");

    for (const reader of [member, viewer]) {
      const read = await call(reader, "GET", `/api/spaces/${spaceId}/api/events/${eventId}/bindings`);
      expect(read.status).toBe(200);
      expect(binding.parse(await read.json())).toEqual({
        bindings: [{ id: expect.any(String), role: "sourceOfTruth", state: "active", userId: member.userId }],
        privateDetails: false,
        writeThrough: false,
      });
    }
  });

  it("answers the reader's calendarLock beside an Event on every read of it", async () => {
    const { eventId } = await bind("locked");
    await adminPool.query(
      "INSERT INTO event_calendar_facts (tenant_id, event_id, lock) VALUES ($1, $2, 'guestsInvited')",
      [spaceId, eventId],
    );
    const eventsDatabase = await databaseOf(member, spaceId, "events");
    const { rows: views } = await adminPool.query<{ id: string }>(
      "SELECT id FROM views WHERE tenant_id = $1 AND database_id = $2 AND type = 'table' LIMIT 1",
      [spaceId, eventsDatabase],
    );
    const locked = z.object({ calendarLock: z.string().nullable() });
    const listed = z.object({ items: z.array(z.object({ id: z.string(), calendarLock: z.string().nullable() })) });
    const space = `/api/spaces/${spaceId}/api`;
    const read = async (response: Promise<Response>): Promise<unknown> => (await response).json();
    const inList = async (response: Promise<Response>) =>
      listed.parse(await read(response)).items.find((item) => item.id === eventId)?.calendarLock;

    // The source of the Event may change it; a viewer may change nothing.
    for (const [reader, lock] of [
      [member, null],
      [viewer, "guestsInvited"],
    ] as const) {
      expect(locked.parse(await read(call(reader, "GET", `${space}/items/${eventId}`))).calendarLock).toBe(lock);
      const answered = locked.extend({ path: z.array(z.object({ calendarLock: z.string().nullable().optional() })) });
      const detail = answered.parse(await read(call(reader, "GET", `${space}/items/${eventId}?include=path`)));
      expect([detail.calendarLock, detail.path.at(-1)?.calendarLock]).toEqual([lock, lock]);
      expect(await inList(call(reader, "POST", `${space}/databases/${eventsDatabase}/query`, {}))).toBe(lock);
      expect(await inList(call(reader, "POST", `${space}/views/${views[0]!.id}/query`, {}))).toBe(lock);
      const timeline = `${space}/calendar/timeline?from=2026-11-26&to=2026-11-26&shape=compact`;
      expect(await inList(call(reader, "GET", timeline))).toBe(lock);
      const agenda = `${space}/calendar/agenda?from=2026-11-26&direction=forward`;
      expect(await inList(call(reader, "GET", agenda))).toBe(lock);
    }

    expect((await call(member, "DELETE", `${space}/items/${eventId}`)).status).toBeLessThan(300);
    const trash = z.object({
      items: z.array(z.object({ item: z.object({ id: z.string(), calendarLock: z.string().nullable().optional() }) })),
    });
    for (const [reader, lock] of [
      [member, null],
      [viewer, "guestsInvited"],
    ] as const) {
      const listedTrash = trash.parse(await read(call(reader, "GET", `${space}/trash/items`)));
      expect(listedTrash.items.find((entry) => entry.item.id === eventId)?.item.calendarLock).toBe(lock);
    }
  });

  it("names every read of a space as one that carries calendarLock or one that answers no Event item", () => {
    // Each of these is asked above.
    const carriesLock = [
      "GET /api/items/:id",
      "POST /api/databases/:id/query",
      "POST /api/views/:id/query",
      "GET /api/trash/items",
      "GET /api/calendar/timeline",
      "GET /api/calendar/agenda",
    ];
    const exempt = {
      definitionsAndSettings: [
        "GET /api/schema",
        "GET /api/databases",
        "GET /api/databases/:id",
        "GET /api/databases/:id/properties",
        "GET /api/properties",
        "GET /api/properties/:id",
        "GET /api/views",
        "GET /api/views/:id",
        "GET /api/trash/databases",
        "GET /api/calendar/feed-link",
        "GET /api/calendar/write-through",
        "GET /api/projects/:id/database-grants",
        "GET /api/projects/:id/mcp-grants",
        "GET /api/projects/:id/heartbeats",
        "GET /api/projects/:id/agent-guidance",
        "GET /api/projects/:id/agent-guidance/drift",
        "GET /api/mcp-servers",
      ],
      // Hits, edges, counts and pointers a client opens with one of the reads above.
      referencesToItems: [
        "GET /api/search",
        "GET /api/items/:id/relations",
        "GET /api/items/:id/related",
        "GET /api/items/:id/delete-impact",
        "POST /api/databases/:id/facets",
        "GET /api/sync/changes",
        "GET /api/calendar/reminders",
        "GET /api/calendar/calendars/:id/cancellation-impact",
      ],
      contentOfOneItem: [
        "GET /api/items/:id/page",
        "GET /api/items/:id/page.md",
        "GET /api/items/:id/page/changes",
        "GET /api/blobs/:id",
        "GET /api/calendar/events/:id/attendance",
        "GET /api/events/:id/bindings",
      ],
      otherRecords: [
        "GET /api/habits",
        "GET /api/habits/:id",
        "GET /api/events/:id/tasks",
        "GET /api/events/:id/transcript-action-items",
        "GET /api/transcripts",
        "GET /api/transcripts/:id",
        "GET /api/transcripts/:id/speakers",
        "GET /api/transcripts/:id/speaker-candidates",
        "GET /api/transcript-summaries",
        "GET /api/mail/threads",
        "GET /api/mail/threads/:id",
        "GET /api/mail/messages/:id/content",
        "GET /api/approval-requests",
        "GET /api/approval-requests/:id",
        "GET /api/approval-requests/count",
        "GET /api/agent-runs",
        "GET /api/agent-runs/:id",
        "GET /api/agent-runs/:id/steps",
        "GET /api/account/exports",
        "GET /api/account/exports/:id/download",
      ],
    };
    const reads = ROUTE_MATRIX.filter(
      (route) => route.space !== undefined && (route.method === "GET" || /\/(query|facets)$/.test(route.path)),
    ).map((route) => `${route.method} ${route.path.split("?")[0]!.replaceAll(EXAMPLE_ID, ":id")}`);

    expect([...carriesLock, ...Object.values(exempt).flat()].sort()).toEqual(reads.sort());
  });

  it("lists every binding of the Event and answers the source of truth's details and switch", async () => {
    const result = await bind("listed", true);
    // The observer a member's sync pairs is made by the sync, which this suite does not run for a second member.
    await adminPool.query(
      `INSERT INTO space_event_bindings (tenant_id, event_id, user_id, role, calendar_item_id, writable, private_details, merged, state)
       VALUES ($1, $2, $3, 'observer', $4, true, true, false, 'active')`,
      [spaceId, result.eventId, viewer.userId, randomUUID()],
    );

    const read = await call(viewer, "GET", `/api/spaces/${spaceId}/api/events/${result.eventId}/bindings`);

    expect(read.status).toBe(200);
    expect(binding.parse(await read.json())).toEqual({
      bindings: [
        { id: expect.any(String), role: "sourceOfTruth", state: "active", userId: member.userId },
        { id: expect.any(String), role: "observer", state: "active", userId: viewer.userId },
      ],
      privateDetails: true,
      writeThrough: false,
    });
  });

  it("answers an empty list for an Event without bindings to every member, and 404 for an unknown Event and the personal form", async () => {
    const eventsDatabaseId = await databaseOf(member, spaceId, "events");
    const created = idList.parse(
      await (
        await call(member, "POST", `/api/spaces/${spaceId}/api/databases/${eventsDatabaseId}/items`, {
          properties: { name: "Plain", date: "2026-11-27" },
        })
      ).json(),
    );

    for (const reader of [member, viewer]) {
      const read = await call(reader, "GET", `/api/spaces/${spaceId}/api/events/${created.id}/bindings`);
      expect(read.status).toBe(200);
      expect(binding.parse(await read.json())).toEqual({ bindings: [], privateDetails: false, writeThrough: false });
    }
    const unknown = await call(member, "GET", `/api/spaces/${spaceId}/api/events/${randomUUID()}/bindings`);
    const personal = await call(member, "GET", `/api/events/${randomUUID()}/bindings`);

    expect(await refusal(unknown)).toEqual([404, "not_found", undefined]);
    expect(personal.status).toBe(404);
  });

  it("answers the bindings of a series for its occurrence", async () => {
    const result = await bind("weekly");

    for (const id of [`${result.eventId}@2026-12-09`, result.eventId]) {
      const read = await call(member, "GET", `/api/spaces/${spaceId}/api/events/${id}/bindings`);
      expect(read.status).toBe(200);
      expect(binding.parse(await read.json()).bindings).toMatchObject([{ role: "sourceOfTruth", state: "active" }]);
    }
  });

  describe("the switch that writes members' changes to the member's calendar", () => {
    const switchPath = (space: string | null) =>
      space === null ? "/api/calendar/write-through" : `/api/spaces/${space}/api/calendar/write-through`;

    async function boundEventId(): Promise<string> {
      const { rows } = await adminPool.query<{ event_id: string }>(
        "SELECT event_id FROM space_event_bindings WHERE tenant_id = $1 AND user_id = $2 ORDER BY created_at LIMIT 1",
        [spaceId, member.userId],
      );
      return z.object({ event_id: z.string() }).parse(rows[0]).event_id;
    }

    async function bindingOf(reader: Caller, eventId: string) {
      return binding.parse(
        await (await call(reader, "GET", `/api/spaces/${spaceId}/api/events/${eventId}/bindings`)).json(),
      );
    }

    it("starts off, is set by its member and shows in the binding to every member", async () => {
      const eventId = await boundEventId();
      const read = async (caller: Caller) =>
        writeThrough.parse(await (await call(caller, "GET", switchPath(spaceId))).json());

      expect(await read(member)).toEqual({ writeThrough: false });
      expect((await bindingOf(viewer, eventId)).writeThrough).toBe(false);

      const set = await call(member, "PUT", switchPath(spaceId), { writeThrough: true });
      expect(set.status).toBe(200);
      expect(writeThrough.parse(await set.json())).toEqual({ writeThrough: true });
      expect(await read(member)).toEqual({ writeThrough: true });
      expect((await bindingOf(member, eventId)).writeThrough).toBe(true);
      expect((await bindingOf(viewer, eventId)).writeThrough).toBe(true);
      expect(await read(viewer)).toEqual({ writeThrough: false });

      expect((await call(member, "PUT", switchPath(spaceId), { writeThrough: false })).status).toBe(200);
      expect((await bindingOf(viewer, eventId)).writeThrough).toBe(false);
    });

    it("refuses a viewer's change of the switch and writes nothing", async () => {
      const response = await call(viewer, "PUT", switchPath(spaceId), { writeThrough: true });

      expect(await refusal(response)).toEqual([403, "space_read_only", undefined]);
      const { rows } = await adminPool.query(
        "SELECT calendar_write_through FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2",
        [spaceId, viewer.userId],
      );
      expect(rows).toEqual([{ calendar_write_through: false }]);
    });

    it.each([
      ["a body without the switch", {}],
      ["a switch that is no boolean", { writeThrough: "yes" }],
      ["a body with another key", { writeThrough: true, other: 1 }],
    ])("answers 400 for %s", async (_name, body) => {
      const response = await call(member, "PUT", switchPath(spaceId), body);

      expect(await refusal(response)).toEqual([400, "validation_failed", undefined]);
    });

    it.each([
      ["GET", undefined],
      ["PUT", { writeThrough: true }],
    ] as const)("answers 404 to %s in the personal form", async (method, body) => {
      const response = await call(member, method, switchPath(null), body);

      expect(response.status).toBe(404);
    });
  });
});
