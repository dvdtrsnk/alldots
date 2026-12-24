import "../domainWriteHooks.js";
import type { Pool, PoolClient } from "pg";
import { runAsSystem } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { withTransaction } from "../db/pool.js";
import { remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld } from "../testSupport/boundEventWorld.js";
import { actWhileParked } from "../testSupport/lockWaitFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The source member's event leaves the calendar it is bound to: into another of their calendars, where the binding
// goes with it, or away, which cancels the space Event.

pinServerDay("2026-12-01");

const UID = "lunch@provider.example";

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

const lunch = (remoteId: string, fields: Partial<Parameters<typeof remoteEvent>[1]> = {}, etag = remoteId) =>
  remoteEvent(
    remoteId,
    {
      name: "Lunch",
      date: "2026-12-10",
      timeFrom: "12:00",
      timeTo: "13:00",
      timeZone: "Europe/Prague",
      ...fields,
    },
    { icalUid: UID, etag: `"${etag}"` },
  );

/**
 * `a`, who lets others write through their calendar, attached the event of their calendar `work`; `b`'s writable copy is
 * an observer made before any copy of `a`.
 */
async function attachedLunch(options: { privateDetails?: boolean } = {}) {
  const world = await worlds.newWorld();
  const eventId = await worlds.attachRemote(world, world.a, lunch("lunch"), options);
  await worlds.writeThrough(world, world.a, true);
  world.b.fake.putEvent("work", lunch("lunch-b"));
  await worlds.pass(world.b);
  return { world, eventId };
}

const bindingsBrief = async (world: BoundWorld, eventId: string) =>
  (await worlds.bindings(world, eventId)).map(
    ({ who, calendar, role, state }) => `${who} ${calendar} ${role} ${state}`,
  );

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

describe("the source member moves the event to another writable calendar of the account", () => {
  it.each([
    { title: "seen in one pass", pairedEarlier: false, privateDetails: false },
    { title: "with the new copy paired in an earlier pass", pairedEarlier: true, privateDetails: true },
  ])("keeps the Event and its other bindings, $title", async ({ pairedEarlier, privateDetails }) => {
    const { world, eventId } = await attachedLunch({ privateDetails });
    const before = await worlds.stored(eventId);
    world.a.fake.putEvent("other", lunch("moved"));
    if (pairedEarlier) await worlds.pass(world.a);
    world.a.fake.deleteEvent("work", "lunch");
    await worlds.pass(world.a);

    expect(await worlds.stored(eventId)).toEqual(before);
    expect(await worlds.bindings(world, eventId)).toEqual([
      { who: "a", calendar: "work", role: "sourceOfTruth", state: "ended", writable: true, privateDetails },
      { who: "b", calendar: "work", role: "observer", state: "active", writable: true, privateDetails: true },
      { who: "a", calendar: "other", role: "sourceOfTruth", state: "active", writable: true, privateDetails },
    ]);
    expect(await worlds.boundStates(world.a)).toEqual([
      { calendar: "other", remoteId: "moved", spaceEventId: eventId },
    ]);

    world.a.fake.putEvent("other", lunch("moved", { timeFrom: "12:30", timeTo: "13:30" }, "moved-2"));
    await worlds.pass(world.a);
    expect((await worlds.stored(eventId)).properties).toMatchObject({ timeFrom: "12:30", timeTo: "13:30" });
    await worlds.edit(world, world.a, eventId, { place: "Roof" });
    expect(await worlds.push(world, world.a, eventId)).toEqual({ kind: "sent", operation: "update" });
    expect(world.a.fake.event("other", "moved").fields).toMatchObject({ place: "Roof", timeFrom: "12:30" });
    expect(await worlds.personalEventCount(world.a, "Lunch")).toBe(0);
  });

  it.each([{ privateDetails: false }, { privateDetails: true }])(
    "applies a change of the new copy that comes in the same pass by the member's choice: $privateDetails",
    async ({ privateDetails }) => {
      const { world, eventId } = await attachedLunch({ privateDetails });
      world.a.fake.putEvent("other", lunch("moved"));
      await worlds.pass(world.a);
      const own = { description: "Agenda", url: "https://agenda.example" };

      // The pass reads the copy as an observer, and the deletion makes it the source before its change is applied.
      world.a.fake.deleteEvent("work", "lunch");
      world.a.fake.putEvent("other", lunch("moved", { ...own, place: "Roof" }, "moved-2"));
      await worlds.pass(world.a);

      const { place, description = null, url = null } = (await worlds.stored(eventId)).properties;
      expect({ place, description, url }).toEqual({
        place: "Roof",
        ...(privateDetails ? { description: null, url: null } : own),
      });
    },
  );

  it("cancels no exception of a series", async () => {
    const world = await worlds.newWorld();
    const icalUid = "weekly@provider.example";
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    const before = await worlds.occurrencesOf(seriesId);
    expect(before).toHaveLength(1);

    world.a.fake.deleteEvent("work", "weekly-2026-12-09");
    world.a.fake.deleteEvent("work", "weekly");
    world.a.fake.putEvent("other", weekly("moved", {}, { icalUid }));
    world.a.fake.putEvent("other", exceptionOf("moved", "2026-12-09", {}, { icalUid }));
    world.a.fake.putEvent("other", exceptionOf("moved", "2026-12-16", {}, { icalUid }));
    await worlds.pass(world.a);

    expect((await worlds.stored(seriesId)).properties.cancelled ?? null).toBeNull();
    const after = await worlds.occurrencesOf(seriesId);
    expect(after).toHaveLength(2);
    expect(after.filter((item) => item.id === before[0]?.id)).toEqual(before);
    expect(after.map((item) => item.properties.cancelled ?? null)).toEqual([null, null]);
    expect((await worlds.boundStates(world.a)).map((state) => `${state.calendar} ${state.remoteId}`)).toEqual([
      "other moved",
      "other moved-2026-12-09",
      "other moved-2026-12-16",
    ]);
    expect(await worlds.personalEventCount(world.a, "Weekly")).toBe(0);
  });

  it("makes the oldest of the member's writable copies the source, a merged one with another UID included", async () => {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(world, world.a, lunch("lunch"));
    world.a.fake.putEvent("other", { ...lunch("merged"), icalUid: "merged@provider.example" });
    await worlds.pass(world.a);
    await worlds.acceptMerge(world.a, eventId);
    world.a.fake.putEvent("spare", lunch("copy"));
    await worlds.pass(world.a);

    world.a.fake.deleteEvent("work", "lunch");
    await worlds.pass(world.a);

    expect(await worlds.bindings(world, eventId)).toMatchObject([
      { calendar: "work", role: "sourceOfTruth", state: "ended" },
      { calendar: "other", role: "sourceOfTruth", state: "active", privateDetails: false },
      { calendar: "spare", role: "observer", state: "active", privateDetails: true },
    ]);
    expect((await worlds.stored(eventId)).properties.cancelled ?? null).toBeNull();
  });

  it("leaves the copy in a read-only calendar an observer and cancels", async () => {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(world, world.a, lunch("lunch"));
    world.a.fake.putEvent("feed", lunch("subscribed"));
    world.a.fake.deleteEvent("work", "lunch");
    await worlds.pass(world.a);
    expect((await worlds.stored(eventId)).properties.cancelled).toBe(true);
    expect(await bindingsBrief(world, eventId)).toEqual(["a work sourceOfTruth ended", "a feed observer ended"]);
  });
});

describe("the source member deletes the event", () => {
  /** `b` holds the oldest writable observer; `a` a second copy in `other` unless it is the only one. */
  it.each([
    { title: "the only copy", second: false, passes: [["work"]] },
    { title: "every copy in one pass", second: true, passes: [["work", "other"]] },
    { title: "the bound copy first", second: true, passes: [["work"], ["other"]] },
    { title: "the other copy first", second: true, passes: [["other"], ["work"]] },
  ] as const)("cancels it and ends every binding: $title", async ({ second, passes }) => {
    const { world, eventId } = await attachedLunch();
    if (second) {
      world.a.fake.putEvent("other", lunch("lunch"));
      await worlds.pass(world.a);
    }
    for (const calendars of passes) {
      expect((await worlds.stored(eventId)).properties.cancelled ?? null).toBeNull();
      for (const calendar of calendars) world.a.fake.deleteEvent(calendar, "lunch");
      await worlds.pass(world.a);
    }

    expect((await worlds.stored(eventId)).properties.cancelled).toBe(true);
    expect((await worlds.bindings(world, eventId)).map((binding) => binding.state)).toEqual(
      second ? ["ended", "ended", "ended"] : ["ended", "ended"],
    );
    expect(await worlds.boundStates(world.a)).toEqual([]);
  });

  it("deletes the states of a series' exceptions with it, also when the binding had ended", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    world.a.fake.deleteEvent("work", "weekly-2026-12-09");
    world.a.fake.deleteEvent("work", "weekly");
    // The binding ends between the pass's own read of it and its step in the space, which waits for the membership. Raw
    // SQL: every production ending changes the membership, which is held here, or the account's calendars.
    const parked = await actWhileParked(
      admin,
      (fn) => runAsSystem("test", () => withTransaction(pool, fn)),
      (client) => holdMembership(client, world),
      () => worlds.pass(world.a),
      () =>
        admin.query(
          "UPDATE space_event_bindings SET state = 'ended', ended_at = now() WHERE event_id = $1 AND state = 'active'",
          [seriesId],
        ),
    );
    expect(parked).toMatchObject({ parkedSeen: true, parked: { status: "fulfilled" } });

    expect((await worlds.stored(seriesId)).properties.cancelled ?? null).toBeNull();
    expect((await worlds.occurrencesOf(seriesId)).map((item) => item.properties.cancelled ?? null)).toEqual([null]);
    expect(await worlds.boundStates(world.a)).toEqual([]);
  });

  const holdMembership = (client: PoolClient, world: BoundWorld) =>
    client.query("SELECT 1 FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE", [
      world.space,
      world.a.userId,
    ]);

  it("waits for another member's pass that is about to write the Event, and then cancels", async () => {
    const { world, eventId } = await attachedLunch();
    world.a.fake.deleteEvent("work", "lunch");
    world.b.fake.putEvent("work", lunch("lunch-b", { place: "Roof" }, "lunch-b-2"));

    const { parkedSeen, waited, parked, outcome } = await actWhileParked(
      admin,
      (fn) => worlds.inTenant(world.space, fn),
      (client) => client.query("SELECT 1 FROM items WHERE id = $1 FOR UPDATE", [eventId]),
      () => worlds.pass(world.b),
      () => worlds.pass(world.a),
    );

    expect({ parkedSeen, waited, parked: parked.status, outcome: outcome?.status }).toEqual({
      parkedSeen: true,
      waited: true,
      parked: "fulfilled",
      outcome: "fulfilled",
    });
    expect((await worlds.stored(eventId)).properties).toMatchObject({ cancelled: true, place: "Roof" });
    expect((await worlds.bindings(world, eventId)).map((binding) => binding.state)).toEqual(["ended", "ended"]);
  });

  it("does not deadlock with another member's pass that takes its binding before it writes the Event", async () => {
    const { world, eventId } = await attachedLunch();
    world.a.fake.deleteEvent("work", "lunch");
    world.b.fake.putEvent("work", lunch("lunch-b", { place: "Roof" }, "lunch-b-2"));
    const { rows } = await admin.query("SELECT id FROM space_event_bindings WHERE event_id = $1 AND user_id = $2", [
      eventId,
      world.b.userId,
    ]);
    const { id: bindingOfB } = z.object({ id: z.uuid() }).parse(rows[0]);

    // `b`'s pass waits for its own binding while `a`'s cancellation wants the source's and then `b`'s.
    const { parkedSeen, waited, parked, outcome } = await actWhileParked(
      admin,
      (fn) => runAsSystem("test", () => withTransaction(pool, fn)),
      (client) => client.query("SELECT 1 FROM space_event_bindings WHERE id = $1 FOR UPDATE", [bindingOfB]),
      () => worlds.pass(world.b),
      () => worlds.pass(world.a),
    );

    expect({ parkedSeen, waited, parked: parked.status, outcome: outcome?.status }).toEqual({
      parkedSeen: true,
      waited: true,
      parked: "fulfilled",
      outcome: "fulfilled",
    });
    expect((await worlds.stored(eventId)).properties.cancelled).toBe(true);
  });
});
