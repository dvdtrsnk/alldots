import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RemoteEvent } from "../calendar/sync/adapter.js";
import { hiddenEvent, remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A calendar that holds more than one remote event with the UID of a space Event: which of them the member's binding
// follows, and what the deletion of each does.

pinServerDay("2026-12-01");

const DAY = "2026-12-09";
/** A Wednesday after the sync window. */
const LATE_DAY = "2029-12-05";
const FROM = "2026-12-01";
const TO = "2026-12-31";
const LUNCH_UID = "lunch@provider.example";
const WEEKLY_UID = "weekly@provider.example";

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

const lunch = (remoteId: string, timeFrom: string): RemoteEvent =>
  remoteEvent(
    remoteId,
    { name: "Lunch", date: DAY, timeFrom, timeTo: "15:00", timeZone: "Europe/Prague" },
    { icalUid: LUNCH_UID, etag: `"${remoteId}-${timeFrom}"` },
  );

interface Bound {
  world: BoundWorld;
  eventId: string;
  /** The member whose binding the test is about. */
  self: Person;
}

/** The space Event of `event`, which `a` attaches; `observer`: its copy in `b`'s calendar is the bound one. */
async function bind(role: "sourceOfTruth" | "observer", remoteId: string, others: RemoteEvent[] = []): Promise<Bound> {
  const isLunch = remoteId === "lunch";
  const event = (id: string) => (isLunch ? lunch(id, "12:00") : weekly(id, {}, { icalUid: WEEKLY_UID }));
  const world = await worlds.newWorld();
  const eventId = await worlds.attachRemote(world, world.a, event(role === "observer" ? "original" : remoteId), {
    others: role === "observer" ? [] : others,
  });
  if (role === "sourceOfTruth") return { world, eventId, self: world.a };
  await worlds.writeThrough(world, world.a, true);
  for (const listed of [event(remoteId), ...others]) world.b.fake.putEvent("work", listed);
  await worlds.pass(world.b);
  return { world, eventId, self: world.b };
}

const bindingOf = async ({ world, eventId, self }: Bound) =>
  (await worlds.bindings(world, eventId)).find((binding) => binding.who === (self === world.a ? "a" : "b"));

const boundIds = async ({ self }: Bound): Promise<string[]> =>
  (await worlds.boundStates(self)).map((state) => state.remoteId);

/** What the space's calendar shows, as `<date> <start>`, with the status of a cancelled entry. */
const shown = async (world: BoundWorld): Promise<string[]> =>
  (await worlds.timeline(world, world.owner, FROM, TO)).map(
    (entry) => `${entry.date} ${entry.timeFrom ?? "-"}${entry.status === "cancelled" ? " cancelled" : ""}`,
  );

describe.each(["sourceOfTruth", "observer"] as const)("a second remote event with the UID of a %s binding", (role) => {
  it("stays a personal Event, whose deletion leaves the space Event alone", async () => {
    const bound = await bind(role, "lunch");
    const { world, eventId, self } = bound;
    self.fake.putEvent("work", lunch("second", "14:00"));
    await worlds.pass(self);
    expect(await boundIds(bound)).toEqual(["lunch"]);
    expect(await worlds.personalDays(self, DAY, DAY)).toEqual([`${DAY} 14:00`]);
    expect(await shown(world)).toEqual([`${DAY} 12:00`]);

    self.fake.deleteEvent("work", "second");
    await worlds.pass(self);
    expect(await worlds.personalDays(self, DAY, DAY)).toEqual([]);
    expect(await shown(world)).toEqual([`${DAY} 12:00`]);
    expect(await bindingOf(bound)).toMatchObject({ role, state: "active" });

    self.fake.deleteEvent("work", "lunch");
    await worlds.passUntilDecided(self);
    expect((await worlds.stored(eventId)).properties.cancelled ?? null).toBe(role === "sourceOfTruth" ? true : null);
    expect(await bindingOf(bound)).toMatchObject({ role, state: "ended" });
  });

  it("stays a personal Event when the bound one is deleted, whose Event stands", async () => {
    const bound = await bind(role, "lunch");
    const { eventId, self } = bound;
    self.fake.putEvent("work", lunch("second", "14:00"));
    await worlds.pass(self);

    self.fake.deleteEvent("work", "lunch");
    await worlds.passUntilDecided(self);
    expect((await worlds.stored(eventId)).properties.cancelled ?? null).toBeNull();
    expect(await bindingOf(bound)).toMatchObject({ role, state: "ended" });
    expect(await boundIds(bound)).toEqual([]);
    expect(await worlds.personalDays(self, DAY, DAY)).toEqual([`${DAY} 14:00`]);
  });

  it("takes over the binding when the pass that brings it deletes the bound event", async () => {
    const bound = await bind(role, "lunch");
    const { world, eventId, self } = bound;
    self.fake.deleteEvent("work", "lunch");
    self.fake.putEvent("work", lunch("second", "13:00"));
    await worlds.pass(self);
    expect(await shown(world)).toEqual([`${DAY} 13:00`]);
    expect(await boundIds(bound)).toEqual(["second"]);
    expect(await bindingOf(bound)).toMatchObject({ role, state: "active" });
    expect(await worlds.personalDays(self, DAY, DAY)).toEqual([]);

    self.fake.putEvent("work", lunch("second", "14:00"));
    await worlds.pass(self);
    expect((await worlds.stored(eventId)).properties).toMatchObject({ timeFrom: "14:00" });
  });

  it("is one of two when the pass that deletes the bound event brings both", async () => {
    const bound = await bind(role, "lunch");
    const { world, self } = bound;
    self.fake.deleteEvent("work", "lunch");
    self.fake.putEvent("work", lunch("second", "13:00"));
    self.fake.putEvent("work", lunch("third", "14:00"));
    await worlds.pass(self);

    const [taken] = await boundIds(bound);
    const isSecond = taken === "second";
    expect(await boundIds(bound)).toHaveLength(1);
    expect(await shown(world)).toEqual([`${DAY} ${isSecond ? "13:00" : "14:00"}`]);
    expect(await worlds.personalDays(self, DAY, DAY)).toEqual([`${DAY} ${isSecond ? "14:00" : "13:00"}`]);

    self.fake.deleteEvent("work", isSecond ? "third" : "second");
    await worlds.pass(self);
    expect(await shown(world)).toEqual([`${DAY} ${isSecond ? "13:00" : "14:00"}`]);
    expect(await bindingOf(bound)).toMatchObject({ state: "active" });
  });

  it("brings a series with its exceptions, on the occurrence items the series has", async () => {
    const bound = await bind(role, "weekly", [
      exceptionOf("weekly", DAY, {}, { icalUid: WEEKLY_UID }),
      exceptionOf("weekly", "2026-12-16", {}, { icalUid: WEEKLY_UID }),
    ]);
    const { world, eventId, self } = bound;
    const itemOf = async (day: string) =>
      (await worlds.occurrencesOf(eventId)).find(
        (item) => item.properties.recurrenceId === `${day}T09:00` || item.properties.occurrenceDate === day,
      );
    const before = [await itemOf(DAY), await itemOf("2026-12-16")];
    expect(await shown(world)).toEqual([
      "2026-12-02 09:00",
      "2026-12-09 10:00",
      "2026-12-16 10:00",
      "2026-12-23 09:00",
      "2026-12-30 09:00",
    ]);

    for (const remoteId of ["weekly", `weekly-${DAY}`, "weekly-2026-12-16"]) self.fake.deleteEvent("work", remoteId);
    const extra = { icalUid: WEEKLY_UID };
    self.fake.putEvent("work", weekly("second", {}, extra));
    self.fake.putEvent("work", exceptionOf("second", DAY, { timeFrom: "11:00", timeTo: "11:30" }, extra));
    self.fake.putEvent("work", exceptionOf("second", "2026-12-23", { timeFrom: "12:00", timeTo: "12:30" }, extra));
    await worlds.pass(self);

    // Only the source's deletion of an exception reaches the space: an observer's one lacks it alone.
    const dropped = role === "sourceOfTruth" ? "09:00" : "10:00";
    expect(await shown(world)).toEqual([
      "2026-12-02 09:00",
      "2026-12-09 11:00",
      `2026-12-16 ${dropped}`,
      "2026-12-23 12:00",
      "2026-12-30 09:00",
    ]);
    expect([await itemOf(DAY), await itemOf("2026-12-16")].map((item) => item?.id)).toEqual(
      before.map((item) => item?.id),
    );
    expect(await boundIds(bound)).toEqual(["second", `second-${DAY}`, "second-2026-12-23"]);
    expect(await worlds.personalDays(self, FROM, TO)).toEqual(["2026-12-20 -"]);

    self.fake.putEvent("work", exceptionOf("second", DAY, { timeFrom: "08:00", timeTo: "08:30" }, extra));
    await worlds.pass(self);
    expect(await shown(world)).toContain(`${DAY} 08:00`);
  });

  it("cancels an exception's day that the series taking over excludes", async () => {
    const bound = await bind(role, "weekly", [exceptionOf("weekly", DAY, {}, { icalUid: WEEKLY_UID })]);
    const { world, self } = bound;
    self.fake.deleteEvent("work", "weekly");
    self.fake.deleteEvent("work", `weekly-${DAY}`);
    self.fake.putEvent("work", weekly("second", { exceptionDates: [`${DAY}T09:00`] }, { icalUid: WEEKLY_UID }));
    await worlds.pass(self);

    const days = await shown(world);
    expect(days.filter((entry) => entry.startsWith(DAY))).toEqual([
      role === "sourceOfTruth" ? `${DAY} 10:00 cancelled` : `${DAY} 10:00`,
    ]);
    expect(days).toContain("2026-12-16 09:00");
    expect(await bindingOf(bound)).toMatchObject({ role, state: "active" });
  });

  it("empties nothing when the series taking over has its details hidden", async () => {
    const extra = { icalUid: WEEKLY_UID };
    const LEFT_DAY = "2026-12-23";
    const bound = await bind(role, "weekly", [
      exceptionOf("weekly", DAY, { name: "Day", place: "Roof" }, extra),
      exceptionOf("weekly", LEFT_DAY, {}, extra),
    ]);
    const { eventId, self } = bound;
    const series = (await worlds.stored(eventId)).properties;
    const days = await worlds.occurrencesOf(eventId);
    const day = days.find(({ properties }) => properties.date === DAY);
    const left = days.find(({ properties }) => properties.date === LEFT_DAY);
    if (day === undefined || left === undefined) throw new Error("The series lacks an exception");
    expect(day.properties).toMatchObject({ name: "Day", place: "Roof" });

    for (const { remoteId } of self.fake.events("work").filter(({ icalUid }) => icalUid === WEEKLY_UID)) {
      self.fake.deleteEvent("work", remoteId);
    }
    const later = { timeFrom: "11:00", timeTo: "11:30" };
    for (const event of [
      weekly("second", {}, extra),
      exceptionOf("second", DAY, later, extra),
      exceptionOf("second", "2026-12-16", later, extra),
    ]) {
      self.fake.putEvent("work", hiddenEvent(event));
    }
    await worlds.pass(self);

    expect((await worlds.stored(eventId)).properties).toMatchObject({
      name: "Weekly",
      place: "Room A",
      recurrenceRule: series.recurrenceRule,
    });
    expect((await worlds.stored(day.id)).properties).toMatchObject({ name: "Day", place: "Roof", ...later });
    // Its rule, which the answer does not name, still has the day it has no exception of: a source's sets the day back.
    const { cancelled = null, timeFrom } = (await worlds.stored(left.id)).properties;
    expect({ cancelled, timeFrom }).toEqual({
      cancelled: null,
      timeFrom: role === "sourceOfTruth" ? "09:00" : "10:00",
    });
    const added = (await worlds.occurrencesOf(eventId)).filter(({ id }) => id !== day.id && id !== left.id);
    expect(added.map(({ properties }) => properties)).toMatchObject([{ name: "Weekly", place: "Room A", ...later }]);
    expect(await boundIds(bound)).toEqual(["second", `second-${DAY}`, "second-2026-12-16"]);
    expect(await bindingOf(bound)).toMatchObject({ role, state: "active" });

    // Its details, once they are seen, are compared with those of the series it replaced.
    self.fake.putEvent("work", weekly("second", { name: "Renamed" }, extra));
    self.fake.putEvent("work", exceptionOf("second", "2026-12-16", { ...later, name: "Their day" }, extra));
    await worlds.pass(self);
    expect((await worlds.stored(eventId)).properties).toMatchObject({ name: "Renamed", place: "Room A" });
    const [addedDay] = added;
    if (addedDay === undefined) throw new Error("The series has no new exception");
    expect((await worlds.stored(addedDay.id)).properties).toMatchObject({ name: "Their day", place: "Room A" });
  });
});

it.each([
  { what: "excludes", exceptionDates: [`${LATE_DAY}T09:00`], cancelled: true },
  { what: "has", exceptionDates: null, cancelled: false },
  // The space Event keeps its UID when the provider gives its copy another one.
  { what: "excludes", exceptionDates: [`${LATE_DAY}T09:00`], cancelled: true, reissued: "other@provider.example" },
])("a series that takes over and $what an exception's day outside the window decides it", async (given) => {
  const bound = await bind("sourceOfTruth", "weekly", [exceptionOf("weekly", LATE_DAY, {}, { icalUid: WEEKLY_UID })]);
  const { eventId, self } = bound;
  const [occurrence] = await worlds.occurrencesOf(eventId);
  if (occurrence === undefined) throw new Error("The series has no exception");
  if (given.reissued !== undefined) {
    self.fake.putEvent("work", weekly("weekly", {}, { icalUid: given.reissued, etag: '"reissued"' }));
    await worlds.pass(self);
    const { rows } = await admin.query<{ uid: string | null }>(
      `SELECT base_snapshot->>'icalUid' AS uid FROM bound_event_remote_state WHERE tenant_id = $1 AND remote_id = $2`,
      [self.tenantId, "weekly"],
    );
    expect(rows).toEqual([{ uid: given.reissued }]);
  }
  self.fake.deleteEvent("work", "weekly");
  self.fake.deleteEvent("work", `weekly-${LATE_DAY}`);
  self.fake.putEvent("work", weekly("second", { exceptionDates: given.exceptionDates }, { icalUid: WEEKLY_UID }));
  // A fetch names the excluded days of the window only; a read of the series around the day names that one.
  const adapter = self.fake.adapter();
  self.fake.registry = () => ({
    imap: () => ({
      ...adapter,
      fetchChanges: async (...args) => {
        const changes = await adapter.fetchChanges(...args);
        const upserts = changes.upserts.map((event) => ({
          ...event,
          fields: { ...event.fields, exceptionDates: null },
        }));
        return { ...changes, upserts };
      },
    }),
  });
  await worlds.pass(self);

  const { properties } = await worlds.stored(occurrence.id);
  expect(properties.cancelled ?? null).toBe(given.cancelled ? true : null);
  expect(properties.timeFrom).toBe(given.cancelled ? "10:00" : "09:00");
  expect(await boundIds(bound)).toEqual(["second"]);
});

describe("a member's change that waits while another remote event takes over the binding", () => {
  async function replacedWithChange() {
    const bound = await bind("sourceOfTruth", "lunch");
    const { world, eventId, self } = bound;
    await worlds.edit(world, self, eventId, { place: "Terrace" });
    self.fake.deleteEvent("work", "lunch");
    self.fake.putEvent("work", lunch("second", "13:00"));
    return bound;
  }

  const expectMerged = async (bound: Bound) => {
    const { world, eventId, self } = bound;
    expect(await worlds.push(world, self, eventId)).toMatchObject({ kind: "merged", overwritten: [] });
    const merged = { timeFrom: "13:00", place: "Terrace" };
    expect(self.fake.event("work", "second").fields).toMatchObject(merged);
    expect((await worlds.stored(eventId)).properties).toMatchObject(merged);
    expect(await boundIds(bound)).toEqual(["second"]);
  };

  it("reaches the new one", async () => {
    const bound = await replacedWithChange();
    await worlds.pass(bound.self);
    await expectMerged(bound);
  });

  it("reaches one whose details are hidden, with the title it had", async () => {
    const bound = await replacedWithChange();
    bound.self.fake.putEvent("work", hiddenEvent(lunch("second", "13:00")));
    await worlds.pass(bound.self);
    await expectMerged(bound);
    expect((await worlds.stored(bound.eventId)).properties.name).toBe("Lunch");
    expect(bound.self.fake.event("work", "second").fields.name).toBe("Lunch");
  });

  /** Runs the push of `itemId`, with a whole pass between its first read of the provider and the answer. */
  async function pushAroundPass({ world, self }: Bound, itemId: string) {
    const adapter = self.fake.adapter();
    const registry = self.fake.registry.bind(self.fake);
    let passes = 0;
    self.fake.registry = () => {
      self.fake.registry = registry;
      return {
        imap: () => ({
          ...adapter,
          getEvent: async (...args) => {
            const remote = await adapter.getEvent(...args);
            passes += 1;
            if (passes === 1) await worlds.pass(self);
            return remote;
          },
        }),
      };
    };
    const result = await worlds.push(world, self, itemId);
    expect(passes).toBeGreaterThan(0);
    return result;
  }

  it("reaches the new one also when its push read the old one before the pass", async () => {
    const bound = await replacedWithChange();
    expect(await pushAroundPass(bound, bound.eventId)).toEqual({ kind: "superseded" });
    expect((await worlds.stored(bound.eventId)).properties.cancelled ?? null).toBeNull();
    await expectMerged(bound);
  });

  it("is lost with the exception it was made on, whose day the new series has", async () => {
    const bound = await bind("sourceOfTruth", "weekly", [exceptionOf("weekly", DAY, {}, { icalUid: WEEKLY_UID })]);
    const { world, eventId, self } = bound;
    const [occurrence] = await worlds.occurrencesOf(eventId);
    if (occurrence === undefined) throw new Error("The series has no exception");
    await worlds.edit(world, self, occurrence.id, { place: "Terrace" });
    self.fake.deleteEvent("work", "weekly");
    self.fake.deleteEvent("work", `weekly-${DAY}`);
    self.fake.putEvent("work", weekly("second", {}, { icalUid: WEEKLY_UID }));

    // The pass left the exception to the push that now holds its change.
    expect(await pushAroundPass(bound, occurrence.id)).toEqual({ kind: "superseded" });
    expect(await worlds.push(world, self, occurrence.id)).toEqual({ kind: "merged", overwritten: ["place"] });

    expect(await shown(world)).toContain(`${DAY} 09:00`);
    expect(await worlds.stored(occurrence.id)).toMatchObject({
      deleted: false,
      properties: { occurrenceDate: DAY, place: "Room A" },
    });
    expect(await boundIds(bound)).toEqual(["second"]);
  });
});

it("two copies of a space Event new in one pass make one binding, and the other copy a personal Event", async () => {
  const world = await worlds.newWorld();
  await worlds.attachRemote(world, world.a, lunch("lunch", "12:00"));
  world.b.fake.putEvent("work", lunch("first", "12:00"));
  world.b.fake.putEvent("work", lunch("second", "12:00"));
  await worlds.pass(world.b);

  const states = await worlds.boundStates(world.b);
  expect(states).toHaveLength(1);
  expect(await worlds.personalDays(world.b, DAY, DAY)).toEqual([`${DAY} 12:00`]);

  world.b.fake.deleteEvent("work", states[0]?.remoteId === "first" ? "second" : "first");
  await worlds.pass(world.b);
  expect(await worlds.personalDays(world.b, DAY, DAY)).toEqual([]);
  expect(await worlds.boundStates(world.b)).toEqual(states);
});
