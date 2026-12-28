import "../domainWriteHooks.js";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import { createSplitEventSeriesRouteHandler } from "../calendar/eventSeriesRouteHandlers.js";
import { materializeEventOccurrence } from "../calendar/materializeEventOccurrence.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { lockSpaceMemberships } from "../tenancy/membershipsStore.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { actWhileHeld, actWhileParked } from "../testSupport/lockWaitFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// Every member's own values of an Event series on the items made from it: a stored date, an exception the sync
// creates and the new series of a split, and a member's later change of their own alert or travel time.

pinServerDay("2026-12-01");

const STANDUP = {
  name: "Standup",
  date: "2026-12-07",
  timeFrom: "09:00",
  timeTo: "09:30",
  recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] },
};
const OWN_A = { alertMinutes: 15, travelMinutes: 20, response: "accepted", privateNote: "A's note" };
const OWN_B = { alertMinutes: 45, travelMinutes: 60, response: "declined", privateNote: "B's note" };
const PERSONAL_KEYS = [...Object.keys(OWN_A), "timelineVisibility"];

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

const storeDate = async (world: BoundWorld, person: Person, seriesId: string, date: string): Promise<string> =>
  (await worlds.openOccurrence(world, person, seriesId, date)).item.id;

/** The shared row of an item holds no member's value. */
async function expectNoSharedPersonalKey(itemId: string): Promise<void> {
  const { properties } = await worlds.stored(itemId);
  for (const key of PERSONAL_KEYS) expect(properties[key] ?? null, key).toBeNull();
}

async function expectOwnValues(world: BoundWorld, itemId: string): Promise<void> {
  expect(await worlds.readAs(world, world.a, itemId)).toMatchObject(OWN_A);
  expect(await worlds.readAs(world, world.b, itemId)).toMatchObject(OWN_B);
  await expectNoSharedPersonalKey(itemId);
}

/** A series in a new space on which `a` and `b` (a viewer) have set their own values. */
async function seriesWithOwnValues(properties: Record<string, unknown> = STANDUP) {
  const world = await worlds.newWorld({ bRole: "viewer" });
  const seriesId = await worlds.create(world, world.owner, properties);
  await worlds.setOwn(world, world.a, seriesId, OWN_A);
  await worlds.setOwn(world, world.b, seriesId, OWN_B);
  return { world, seriesId };
}

const daysOf = async (world: BoundWorld, person: Person): Promise<string[]> =>
  (await worlds.timeline(world, person, "2026-12-07", "2026-12-18"))
    .filter((entry) => entry.title === "Standup")
    .map((entry) => entry.date);

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

describe("each member's own values of a series", () => {
  it("are theirs on a date another member stores, which storing it again does not change", async () => {
    const { world, seriesId } = await seriesWithOwnValues();
    const itemId = await storeDate(world, world.owner, seriesId, "2026-12-09");
    await expectOwnValues(world, itemId);

    await worlds.setOwn(world, world.a, itemId, { alertMinutes: 5, response: null });
    await worlds.setOwn(world, world.b, itemId, { privateNote: null });
    const read = async () => [await worlds.readAs(world, world.a, itemId), await worlds.readAs(world, world.b, itemId)];
    const changed = await read();
    expect(changed[0]).toMatchObject({ alertMinutes: 5 });
    expect(await storeDate(world, world.owner, seriesId, "2026-12-09")).toBe(itemId);
    expect(await read()).toEqual(changed);
  });

  it("are theirs on an exception the sync creates", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"));
    await worlds.setOwn(world, world.a, seriesId, OWN_A);
    await worlds.setOwn(world, world.b, seriesId, { ...OWN_B, timelineVisibility: "hidden" });

    world.a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09"));
    await worlds.pass(world.a);

    const [exception] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined) throw new Error("The sync created no exception");
    await expectOwnValues(world, exception.id);
    expect(await worlds.timeline(world, world.b, "2026-12-07", "2026-12-18")).toEqual([]);
    await worlds.setOwn(world, world.b, seriesId, { timelineVisibility: null });
    expect(await worlds.timeline(world, world.b, "2026-12-07", "2026-12-18")).toHaveLength(2);
  });

  it.each([
    { title: "that starts later", body: { from: "2026-12-16" } },
    { title: "that starts later and moves the days", body: { from: "2026-12-16", to: "2026-12-17" } },
    { title: "that replaces the whole series", body: { from: "2026-12-07", to: "2026-12-08" } },
  ])("are theirs on the new series of a split $title", async ({ body }) => {
    const { world, seriesId } = await seriesWithOwnValues();
    const { item, status } = await worlds.split(world, world.owner, seriesId, body);
    expect(status).toBe(201);
    expect(item.id).not.toBe(seriesId);
    await expectOwnValues(world, item.id);
  });
});

describe("a series a member has hidden", () => {
  it("stays hidden when another member stores a date or splits it", async () => {
    const world = await worlds.newWorld({ bRole: "viewer" });
    const seriesId = await worlds.create(world, world.owner, STANDUP);
    await worlds.setOwn(world, world.b, seriesId, { timelineVisibility: "hidden" });
    expect(await daysOf(world, world.b)).toEqual([]);

    await storeDate(world, world.owner, seriesId, "2026-12-09");
    expect(await daysOf(world, world.b)).toEqual([]);
    const { item } = await worlds.split(world, world.owner, seriesId, { from: "2026-12-16" });

    expect(await daysOf(world, world.b)).toEqual([]);
    expect(await daysOf(world, world.owner)).toHaveLength(10);
    // A stored date was not pinned to the hidden choice: it follows the series when the member shows it again.
    await worlds.setOwn(world, world.b, seriesId, { timelineVisibility: null });
    await worlds.setOwn(world, world.b, item.id, { timelineVisibility: null });
    expect(await daysOf(world, world.b)).toHaveLength(10);
  });
});

describe("a member's change of their own alert or travel time on a series", () => {
  it.each([
    { title: "another value", value: 30 },
    { title: "none", value: null },
  ])("to $title reaches the stored dates that still had the old one, and only theirs", async ({ value }) => {
    const { world, seriesId } = await seriesWithOwnValues();
    await worlds.setOwn(world, world.b, seriesId, { alertMinutes: 15 });
    const following = await storeDate(world, world.owner, seriesId, "2026-12-08");
    const own = await storeDate(world, world.owner, seriesId, "2026-12-09");
    const cleared = await storeDate(world, world.owner, seriesId, "2026-12-10");
    await worlds.setOwn(world, world.a, own, { alertMinutes: 5 });
    await worlds.setOwn(world, world.a, cleared, { alertMinutes: null });

    await worlds.setOwn(world, world.a, seriesId, { alertMinutes: value, response: "tentative", privateNote: "New" });

    const alertOf = async (person: Person, itemId: string) =>
      (await worlds.readAs(world, person, itemId)).alertMinutes ?? null;
    expect(await alertOf(world.a, following)).toBe(value);
    expect(await alertOf(world.a, own)).toBe(5);
    expect(await alertOf(world.a, cleared)).toBeNull();
    for (const itemId of [following, own, cleared]) expect(await alertOf(world.b, itemId)).toBe(15);
    // The other values are the day's own from the moment it is stored.
    expect(await worlds.readAs(world, world.a, following)).toMatchObject({
      travelMinutes: 20,
      response: "accepted",
      privateNote: "A's note",
    });

    await worlds.setOwn(world, world.a, seriesId, { travelMinutes: 25 });
    expect(await worlds.readAs(world, world.a, following)).toMatchObject({ travelMinutes: 25 });
    expect(await worlds.readAs(world, world.b, following)).toMatchObject({ travelMinutes: 60 });
  });

  it("reaches an exception the provider holds", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"));
    await worlds.setOwn(world, world.b, seriesId, { alertMinutes: 15 });
    world.a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09"));
    await worlds.pass(world.a);
    const [exception] = await worlds.occurrencesOf(seriesId);

    await worlds.setOwn(world, world.b, seriesId, { alertMinutes: 30 });

    expect(await worlds.readAs(world, world.b, exception?.id ?? "")).toMatchObject({ alertMinutes: 30 });
  });

  it("reaches a date that another member is storing", async () => {
    const { world, seriesId } = await seriesWithOwnValues();
    const user = { writer: { writerKind: "user" }, actingUserId: world.owner.userId } as const;
    let itemId = "";
    const { waited, outcome } = await actWhileHeld(
      admin,
      (fn) => worlds.as(world, world.owner, () => withTransaction(pool, fn)),
      async (client) => {
        const { item } = await materializeEventOccurrence(client, {
          seriesId,
          occurrenceDate: "2026-12-09",
          options: user,
        });
        itemId = item.id;
      },
      () => worlds.setOwn(world, world.a, seriesId, { alertMinutes: 30 }),
    );
    expect(waited).toBe(true);
    expect(outcome.status).toBe("fulfilled");
    expect(await worlds.readAs(world, world.a, itemId)).toMatchObject({ alertMinutes: 30 });
  });

  it("leaves a date on which the member is setting their own at that moment", async () => {
    const { world, seriesId } = await seriesWithOwnValues();
    const itemId = await storeDate(world, world.owner, seriesId, "2026-12-09");
    const user = { writer: { writerKind: "user" }, actingUserId: world.a.userId } as const;
    const { waited, outcome } = await actWhileHeld(
      admin,
      (fn) => worlds.as(world, world.a, () => withTransaction(pool, fn)),
      (client) => setPersonalValuesWithClient(client, { itemId, values: { alertMinutes: 5 } }, user),
      () => worlds.setOwn(world, world.a, seriesId, { alertMinutes: 30 }),
    );
    expect({ waited, outcome: outcome.status }).toEqual({ waited: true, outcome: "fulfilled" });
    expect(await worlds.readAs(world, world.a, itemId)).toMatchObject({ alertMinutes: 5 });
  });
});

describe("copying the members' values while a membership changes", () => {
  /** Waits behind a change of `b`'s membership, then `lock` must find its rows free, as that change takes them next. */
  async function whileMembershipOfBChanges(world: BoundWorld, copy: () => Promise<unknown>, lock: string, id: string) {
    const system = <R>(fn: (client: PoolClient) => Promise<R>) => runAsSystem("test", () => withTransaction(pool, fn));
    const { parkedSeen, parked, outcome } = await actWhileParked(
      admin,
      system,
      (client) => lockSpaceMemberships(client, world.space, [world.b.userId]),
      copy,
      () => worlds.inTenant(world.space, (client) => client.query(lock, [id])),
    );
    expect({ parkedSeen, parked: parked.status, outcome: outcome?.status }).toEqual({
      parkedSeen: true,
      parked: "fulfilled",
      outcome: "fulfilled",
    });
  }

  it("holds no binding while the sync that creates an exception waits for the member", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"));
    await worlds.setOwn(world, world.b, seriesId, OWN_B);
    world.a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09"));
    await whileMembershipOfBChanges(
      world,
      () => worlds.pass(world.a),
      "SELECT 1 FROM space_event_bindings WHERE event_id = $1 FOR UPDATE NOWAIT",
      seriesId,
    );
    const [exception] = await worlds.occurrencesOf(seriesId);
    expect(await worlds.readAs(world, world.b, exception?.id ?? "")).toMatchObject(OWN_B);
  });

  it.each([
    {
      title: "stores a date",
      act: (world: BoundWorld, seriesId: string) => worlds.openOccurrence(world, world.owner, seriesId, "2026-12-09"),
    },
    {
      title: "splits the series",
      act: (world: BoundWorld, seriesId: string) => worlds.split(world, world.owner, seriesId, { from: "2026-12-09" }),
    },
  ])("holds no series while a member who $title waits for the other", async ({ act }) => {
    const { world, seriesId } = await seriesWithOwnValues();
    await whileMembershipOfBChanges(
      world,
      () => act(world, seriesId),
      "SELECT 1 FROM items WHERE id = $1 FOR NO KEY UPDATE NOWAIT",
      seriesId,
    );
  });
});

describe("a series in a personal tenant", () => {
  it("keeps its values on a stored date and on a split, and its stored dates follow its alert", async () => {
    const { tenantId, userId } = (await worlds.newWorld()).a;
    const chokePoint = createChokePoint(pool);
    const events = await worlds.inTenant(tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
    if (!events) throw new Error("The tenant has no Events database");
    const identity = { user: { id: userId } };
    await runInTenant(tenantId, async () => {
      const { id: seriesId } = await chokePoint.createItem({
        databaseId: events.id,
        properties: { ...STANDUP, alertMinutes: 15, travelMinutes: 20 },
      });
      const { item: date } = await createMaterializeEventOccurrenceRouteHandler(pool)({
        params: { seriesId, date: "2026-12-09" },
        identity,
      });
      expect(date.properties).toMatchObject({ alertMinutes: 15, travelMinutes: 20 });
      await chokePoint.setPersonalValues({ itemId: seriesId, values: { alertMinutes: 30 } }, userId, userId, {
        writerKind: "user",
      });
      expect((await worlds.stored(date.id)).properties).toMatchObject({ alertMinutes: 30, travelMinutes: 20 });
      const { item: later } = await createSplitEventSeriesRouteHandler(pool)({
        params: { seriesId },
        body: { from: "2026-12-16" },
        identity,
      });
      expect(later.properties).toMatchObject({ alertMinutes: 30, travelMinutes: 20 });
    });
  });
});
