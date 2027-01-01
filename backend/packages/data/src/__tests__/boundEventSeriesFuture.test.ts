import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { endMemberSourceBindings } from "../calendar/calendarBindingStore.js";
import { createEventInCalendar } from "../calendar/defaultCalendarCreateHook.js";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import {
  createEndEventSeriesRouteHandler,
  createSplitEventSeriesRouteHandler,
} from "../calendar/eventSeriesRouteHandlers.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { activateMembership, setCalendarWriteThrough } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import {
  FakeCalendarProvider,
  runAccountSyncPass,
  syncAccountCalendars,
} from "../testSupport/accountCalendarFixture.js";
import { holdTransaction, outcomeOf } from "../testSupport/heldTransaction.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";
import { bindSyncedEvent } from "../testSupport/boundEventAttach.js";

// "This and all future events" of a space series: refused while the series follows a member's calendar, whoever asks,
// and served when it never did or no longer does. Every request runs through the production route handlers on the
// runtime role pool.

const USER = { writerKind: "user" } as const;

/** Every Wednesday from 2 December 2026, 9:00-9:30. */
const WEDNESDAYS = {
  date: "2026-12-02",
  timeFrom: "09:00",
  timeTo: "09:30",
  recurrence: { kind: "weekdays", days: ["wed"] },
};

interface Member {
  userId: string;
  tenantId: string;
}

let admin: Pool;
let pool: Pool;
/** The editor whose account calendar the series are bound to. */
let member: Member;
/** Another editor. */
let other: Member;
/** A viewer, whose requests below run in the scope of an editor: the role changed after the edge read it. */
let demoted: Member;
let space: string;
let spaceEventsDatabaseId: string;
let provider: FakeCalendarProvider;
let accountId: string;
/** The member's account calendar, an item of their personal tenant. */
let accountCalendarId: string;

async function newUser(): Promise<Member> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
    locale: "en",
  });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

const inTenant = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInTenant(tenantId, () => withTransaction(pool, fn));

const asEditor = <T>(who: Member, fn: () => Promise<T>): Promise<T> =>
  runInSpace(space, { userId: who.userId, role: "editor" }, fn);

const identityOf = (who: Member) => ({ user: { id: who.userId, locale: "en" } });

const split = (who: Member, seriesId: string, body: { from: string; to?: string }) =>
  asEditor(who, () =>
    createSplitEventSeriesRouteHandler(pool)({ params: { seriesId }, body, identity: identityOf(who) }),
  );

const end = (who: Member, seriesId: string, from: string) =>
  asEditor(who, () =>
    createEndEventSeriesRouteHandler(pool)({ params: { seriesId }, body: { from }, identity: identityOf(who) }),
  );

const setSwitch = (on: boolean) =>
  runAsSystem("test", () =>
    withTransaction(pool, (client) => setCalendarWriteThrough(client, space, member.userId, on)),
  );

const syncPass = () => runAccountSyncPass(pool, member.tenantId, accountId, provider);

/** The space's series of a series the member made in the app in their account calendar and shared into the space. */
async function boundSeries(name: string): Promise<string> {
  const created = await inTenant(member.tenantId, (client) =>
    createEventInCalendar(client, { properties: { name, ...WEDNESDAYS } }, accountCalendarId, {
      writer: USER,
      actingUserId: member.userId,
    }),
  );
  const sent = await runInTenant(member.tenantId, () =>
    handleCalendarEventPushTask(pool, { eventItemId: created.id }, { adapters: provider.registry() }),
  );
  expect(sent).toEqual({ kind: "sent", operation: "create" });
  await syncPass();
  const attached = await bindSyncedEvent(pool, {
    userId: member.userId,
    eventId: created.id,
    spaceId: space,
    projectId: null,
    privateDetails: false,
  });
  return attached.eventId;
}

async function ownSeries(name: string): Promise<string> {
  const item = await asEditor(member, () =>
    createChokePoint(pool).createItem({ databaseId: spaceEventsDatabaseId, properties: { name, ...WEDNESDAYS } }),
  );
  return item.id;
}

const materialize = (seriesId: string, date: string) =>
  asEditor(member, () =>
    createMaterializeEventOccurrenceRouteHandler(pool)({ params: { seriesId, date }, identity: identityOf(member) }),
  );

const itemRow = z.object({
  id: z.uuid(),
  version: z.string(),
  deleted: z.boolean(),
  properties: z.record(z.string(), z.unknown()),
});
const bindingRow = z.object({ event_id: z.uuid(), state: z.string() });
const pushRow = z.object({ event_item_id: z.uuid(), operation: z.string() });

async function bindingStates(seriesId: string): Promise<string[]> {
  const { rows } = await admin.query("SELECT event_id, state FROM space_event_bindings WHERE event_id = $1", [
    seriesId,
  ]);
  return z
    .array(bindingRow)
    .parse(rows)
    .map((row) => row.state);
}

/** Everything the two routes could change: the space's Events, the recorded pushes, the binding and the provider. */
async function stateOf(seriesId: string) {
  const items = await admin.query(
    `SELECT id, version::text AS version, deleted_at IS NOT NULL AS deleted, properties FROM items
      WHERE tenant_id = $1 AND database_id = $2 ORDER BY id`,
    [space, spaceEventsDatabaseId],
  );
  const pushes = await admin.query(
    "SELECT event_item_id, operation FROM bound_event_push_state WHERE tenant_id = $1 AND status <> 'none' ORDER BY event_item_id",
    [space],
  );
  return {
    items: z.array(itemRow).parse(items.rows),
    pushes: z.array(pushRow).parse(pushes.rows),
    bindings: await bindingStates(seriesId),
    remote: structuredClone(provider.events("work")),
  };
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  const owner = await newUser();
  member = await newUser();
  other = await newUser();
  demoted = await newUser();
  space = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Family" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, space, member.userId, "editor");
      await activateMembership(client, space, other.userId, "editor");
      await activateMembership(client, space, demoted.userId, "viewer");
    }),
  );
  const events = await inTenant(space, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
  if (!events) throw new Error("The space has no Events database");
  spaceEventsDatabaseId = events.id;
  provider = new FakeCalendarProvider();
  provider.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  accountId = await syncAccountCalendars(pool, member.tenantId, member.userId, provider);
  const { rows } = await admin.query(
    "SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = 'work'",
    [member.tenantId],
  );
  accountCalendarId = z.object({ id: z.uuid() }).parse(rows[0]).id;
}, 180_000);

afterAll(async () => {
  await pool?.end();
});

describe("a series that follows a member's calendar", () => {
  const CALLERS = [
    { who: "the member", caller: () => member },
    { who: "another editor", caller: () => other },
  ];

  it.each(
    CALLERS.flatMap((entry) => [
      { ...entry, writeThrough: false },
      { ...entry, writeThrough: true },
    ]),
  )(
    "refuses $who both routes with 409 and changes nothing, the switch being $writeThrough",
    async ({ caller, writeThrough }) => {
      const seriesId = await boundSeries(`Yoga ${randomUUID()}`);
      await materialize(seriesId, "2026-12-16");
      await setSwitch(writeThrough);
      const before = await stateOf(seriesId);
      expect(before.items.find((item) => item.id === seriesId)?.properties.recurrence).toEqual(WEDNESDAYS.recurrence);
      expect(before.bindings).toEqual(["active"]);

      const requests = {
        "split of the first day to another": () => split(caller(), seriesId, { from: "2026-12-02", to: "2026-12-03" }),
        "split of the first day": () => split(caller(), seriesId, { from: "2026-12-02" }),
        "split of a later day": () => split(caller(), seriesId, { from: "2026-12-09" }),
        "split of a later day to another": () => split(caller(), seriesId, { from: "2026-12-09", to: "2026-12-10" }),
        "end from the first day": () => end(caller(), seriesId, "2026-12-02"),
        "end from a later day": () => end(caller(), seriesId, "2026-12-09"),
      };
      for (const [title, request] of Object.entries(requests)) {
        await expect(request(), title).rejects.toMatchObject({ status: 409, code: "conflict" });
        expect(await stateOf(seriesId), title).toEqual(before);
      }

      await syncPass();
      expect(await stateOf(seriesId)).toEqual(before);
    },
  );

  it("is refused without waiting for a transaction that holds the binding", async () => {
    const seriesId = await boundSeries("Choir");
    const held = await holdTransaction(
      (fn) => runInTenant(space, fn),
      pool,
      (client) => client.query("SELECT 1 FROM space_event_bindings WHERE event_id = $1 FOR UPDATE", [seriesId]),
    );
    const refusal = outcomeOf(end(other, seriesId, "2026-12-09"));
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("still waiting for the binding"), 5_000);
    });
    try {
      expect(await Promise.race([refusal, waited])).toMatchObject({ status: 409, code: "conflict" });
    } finally {
      clearTimeout(timer);
      held.release();
      await held.done;
      await refusal;
    }
  });
});

describe("a series that follows no calendar", () => {
  it.each([
    { title: "was never bound", arrange: () => ownSeries("Chess") },
    {
      title: "whose binding ended",
      arrange: async () => {
        const seriesId = await boundSeries("Pottery");
        await runAsSystem("test", () =>
          withTransaction(pool, (client) => endMemberSourceBindings(client, space, member.userId)),
        );
        expect(await bindingStates(seriesId)).toEqual(["ended"]);
        return seriesId;
      },
    },
  ])("and $title is split with 201 and ended with 200", async ({ arrange }) => {
    const seriesId = await arrange();

    const moved = await split(other, seriesId, { from: "2026-12-16", to: "2026-12-17" });

    expect(moved.status).toBe(201);
    expect(moved.item.id).not.toBe(seriesId);
    expect(moved.item.properties).toMatchObject({
      date: "2026-12-17",
      recurrence: { kind: "weekdays", days: ["thu"] },
    });
    expect(await end(other, seriesId, "2026-12-09")).toEqual({ status: 200, body: { ended: true } });
    const { items } = await stateOf(seriesId);
    expect(items.find((item) => item.id === seriesId)?.properties.recurrenceEnd).toBe("2026-12-08");
  });
});

describe("a request that would change nothing, of a member who has become a viewer", () => {
  const storedAnswers = async (who: Member): Promise<number> => {
    const { rows } = await admin.query("SELECT count(*)::int AS n FROM idempotent_responses WHERE user_id = $1", [
      who.userId,
    ]);
    return z.object({ n: z.number() }).parse(rows[0]).n;
  };

  const splitNothingOff = (who: Member, seriesId: string) =>
    asEditor(who, () =>
      createSplitEventSeriesRouteHandler(pool)({
        params: { seriesId },
        body: { from: "2026-12-02" },
        identity: identityOf(who),
        req: { headers: { "idempotency-key": randomUUID() } },
      }),
    );

  it("is refused the split with 403 and stores no answer, and an editor's answers the series with 200", async () => {
    const seriesId = await ownSeries("Drawing");

    await expect(splitNothingOff(demoted, seriesId)).rejects.toMatchObject({ status: 403, code: "space_read_only" });
    expect(await storedAnswers(demoted)).toBe(0);

    expect(await splitNothingOff(other, seriesId)).toMatchObject({ status: 200, item: { id: seriesId } });
    expect(await storedAnswers(other)).toBe(1);
  });

  it("is refused the end of a series that already ended there with 403, and an editor's repeat answers 200", async () => {
    const seriesId = await ownSeries("Painting");
    await end(other, seriesId, "2026-12-09");

    await expect(end(demoted, seriesId, "2026-12-09")).rejects.toMatchObject({ status: 403, code: "space_read_only" });
    expect(await end(other, seriesId, "2026-12-09")).toEqual({ status: 200, body: { ended: true } });
  });
});
