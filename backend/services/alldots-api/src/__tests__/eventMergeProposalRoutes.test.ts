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
  runAccountSyncPass,
  runQueuedMergeProposalJobs,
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
import { bindSyncedEvent } from "@alldots/data/testSupport/boundEventAttach";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// Listing, accepting and dismissing the proposals to merge a personal Event into a space Event, through the real
// dispatcher on a runtime role pool.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const spaceMailer: SpaceInvitationMailer = { async sendSpaceInvitationEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const proposals = z.array(
  z.object({
    id: z.string(),
    spaceId: z.string(),
    spaceName: z.string(),
    spaceEventId: z.string(),
    spaceEventName: z.string(),
  }),
);
const attached = z.object({ spaceId: z.string(), eventId: z.string() });
const errorBody = z.object({
  error: z.object({ code: z.string(), details: z.record(z.string(), z.unknown()).nullish() }),
});
const openedDay = z.object({ id: z.string(), version: z.string() });
const idRow = z.object({ id: z.string() });
const offers = z.object({ invitations: z.array(z.object({ id: z.string() })) });

interface Caller {
  userId: string;
  tenantId: string;
  email: string;
  headers: Record<string, string>;
}

type Method = "GET" | "POST" | "PATCH";

describe("event merge proposal routes", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let server: Server;
  let baseUrl: string;
  let owner: Caller;
  let member: Caller;
  let outsider: Caller;
  let spaceId: string;
  const spaceEvents = new Map<string, string>();
  const personalEvents = new Map<string, string>();
  const proposalIds = new Map<string, string>();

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

    [owner, member, outsider] = [await newCaller(), await newCaller(), await newCaller()];
    ({ spaceId } = await createSeededSpace(runtimePool, { ownerUserId: owner.userId, name: "Family", project: true }));
    expect(
      (await call(owner, "POST", `/api/spaces/${spaceId}/invitations`, { email: member.email, role: "editor" })).status,
    ).toBe(202);
    const offer = offers.parse(await (await call(member, "GET", "/api/space-invitations")).json()).invitations[0];
    if (!offer) throw new Error("The invitation was not offered");
    expect((await call(member, "POST", `/api/space-invitations/${offer.id}/accept`)).status).toBe(200);

    const names = ["lunch", "dinner", "weekly"];
    const fieldsOf = (name: string) => ({
      date: "2026-12-10",
      timeFrom: "12:00",
      timeTo: "13:00",
      ...(name === "weekly" ? { timeZone: "Europe/Prague", recurrenceRule: "FREQ=WEEKLY;BYDAY=TH" } : {}),
    });
    const [ownerFake, memberFake] = [new FakeCalendarProvider(), new FakeCalendarProvider()];
    for (const fake of [ownerFake, memberFake]) {
      fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
    }
    for (const name of names) {
      ownerFake.putEvent("work", remoteEvent(name, { name, ...fieldsOf(name) }));
    }
    const ownerAccount = await syncAccountCalendars(runtimePool, owner.tenantId, owner.userId, ownerFake);
    expect(ownerAccount).toEqual(expect.any(String));
    for (const name of names) {
      const { rows } = await adminPool.query(
        "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
        [owner.tenantId, name],
      );
      const result = await bindSyncedEvent(runtimePool, {
        userId: owner.userId,
        eventId: idRow.parse(rows[0]).id,
        spaceId,
        projectId: null,
        privateDetails: false,
      });
      spaceEvents.set(name, result.eventId);
    }

    const memberAccount = await syncAccountCalendars(runtimePool, member.tenantId, member.userId, memberFake);
    for (const name of names) {
      memberFake.putEvent("work", remoteEvent(`${name}-b`, { name: name.toUpperCase(), ...fieldsOf(name) }));
    }
    await runAccountSyncPass(runtimePool, member.tenantId, memberAccount, memberFake);
    await runQueuedMergeProposalJobs(adminPool, runtimePool, member.tenantId);
    for (const name of names) {
      const { rows } = await adminPool.query(
        "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
        [member.tenantId, `${name}-b`],
      );
      personalEvents.set(name, idRow.parse(rows[0]).id);
      const { rows: found } = await adminPool.query(
        "SELECT id FROM event_merge_proposals WHERE tenant_id = $1 AND event_item_id = $2",
        [member.tenantId, personalEvents.get(name)],
      );
      proposalIds.set(name, idRow.parse(found[0]).id);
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

  const personalEvent = (name: string): string => personalEvents.get(name) ?? "";
  const proposal = (name: string): string => proposalIds.get(name) ?? "";
  const listPath = (name: string): string => `/api/events/${personalEvent(name)}/merge-proposals`;

  async function stateOf(name: string): Promise<string | null> {
    const { rows } = await adminPool.query("SELECT state FROM event_merge_proposals WHERE id = $1", [proposal(name)]);
    return rows[0]?.state ?? null;
  }

  async function refusal(response: Response): Promise<[number, string]> {
    return [response.status, errorBody.parse(await response.json()).error.code];
  }

  it("lists the open proposals of the member's event with the names of the space and its event", async () => {
    const response = await call(member, "GET", listPath("lunch"));

    expect(response.status).toBe(200);
    expect(proposals.parse(await response.json())).toEqual([
      {
        id: proposal("lunch"),
        spaceId,
        spaceName: "Family",
        spaceEventId: spaceEvents.get("lunch"),
        spaceEventName: "lunch",
      },
    ]);
  });

  it("lists nothing to anyone but the member, and answers 404 in the space form", async () => {
    for (const other of [owner, outsider]) {
      const response = await call(other, "GET", listPath("lunch"));
      expect([response.status, await response.json()]).toEqual([200, []]);
    }
    for (const [method, path] of [
      ["GET", listPath("lunch")],
      ["POST", `/api/calendar/merge-proposals/${proposal("lunch")}/accept`],
      ["POST", `/api/calendar/merge-proposals/${proposal("lunch")}/dismiss`],
    ] as const) {
      for (const caller of [owner, member, outsider]) {
        expect((await call(caller, method, `/api/spaces/${spaceId}${path}`)).status).toBe(404);
      }
    }
    expect(await stateOf("lunch")).toBe("open");
  });

  it("answers 404 for another user's proposal and a malformed id, and changes nothing", async () => {
    for (const action of ["accept", "dismiss"]) {
      for (const caller of [owner, outsider]) {
        const response = await call(caller, "POST", `/api/calendar/merge-proposals/${proposal("lunch")}/${action}`);
        expect(await refusal(response)).toEqual([404, "not_found"]);
      }
      const unknown = await call(member, "POST", `/api/calendar/merge-proposals/${randomUUID()}/${action}`);
      expect(await refusal(unknown)).toEqual([404, "not_found"]);
      const malformed = await call(member, "POST", `/api/calendar/merge-proposals/not-an-id/${action}`);
      expect(malformed.status).toBe(400);
    }
    expect(await stateOf("lunch")).toBe("open");
  });

  it("dismisses a proposal, then lists and decides it no more", async () => {
    const response = await call(member, "POST", `/api/calendar/merge-proposals/${proposal("dinner")}/dismiss`);

    expect([response.status, await response.json()]).toEqual([200, { id: proposal("dinner"), state: "dismissed" }]);
    expect(await stateOf("dinner")).toBe("dismissed");
    expect(await (await call(member, "GET", listPath("dinner"))).json()).toEqual([]);
    for (const action of ["accept", "dismiss"]) {
      const again = await call(member, "POST", `/api/calendar/merge-proposals/${proposal("dinner")}/${action}`);
      expect(await refusal(again)).toEqual([404, "not_found"]);
    }
  });

  it("accepts a series one of whose days was opened, and refuses it while that day has a travel time of its own", async () => {
    const seriesId = personalEvent("weekly");
    const opened = await call(member, "POST", `/api/events/series/${seriesId}/occurrences/2026-12-17`);
    expect(opened.status).toBe(201);
    let day = openedDay.parse(await opened.json());
    const dayId = day.id;
    const setTravel = async (travelMinutes: number | null) => {
      const patched = await call(member, "PATCH", `/api/items/${dayId}`, {
        properties: { travelMinutes },
        ifVersion: day.version,
      });
      expect(patched.status).toBe(200);
      day = openedDay.parse(await patched.json());
    };
    const accept = () => call(member, "POST", `/api/calendar/merge-proposals/${proposal("weekly")}/accept`);

    await setTravel(20);
    const refused = await accept();
    expect(refused.status).toBe(409);
    expect(errorBody.parse(await refused.json()).error).toMatchObject({
      code: "event_not_mergeable",
      details: { reason: "notPairable" },
    });
    expect(await stateOf("weekly")).toBe("open");

    await setTravel(null);
    const accepted = await accept();
    expect([accepted.status, await accepted.json()]).toEqual([200, { spaceId, eventId: spaceEvents.get("weekly") }]);
    for (const id of [seriesId, dayId]) expect((await call(member, "GET", `/api/items/${id}`)).status).toBe(404);
  });

  it("accepts a proposal: the personal event is paired into the space event and gone", async () => {
    const response = await call(member, "POST", `/api/calendar/merge-proposals/${proposal("lunch")}/accept`);

    expect(response.status).toBe(200);
    expect(attached.parse(await response.json())).toEqual({ spaceId, eventId: spaceEvents.get("lunch") });
    expect((await call(member, "GET", `/api/items/${personalEvent("lunch")}`)).status).toBe(404);
    const bindings = await adminPool.query(
      "SELECT role FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2 AND user_id = $3 AND state = 'active'",
      [spaceId, spaceEvents.get("lunch"), member.userId],
    );
    expect(bindings.rows).toEqual([{ role: "observer" }]);
    expect(await stateOf("lunch")).toBeNull();
    const again = await call(member, "POST", `/api/calendar/merge-proposals/${proposal("lunch")}/accept`);
    expect(await refusal(again)).toEqual([404, "not_found"]);
  });
});
