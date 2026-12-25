import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CalendarSyncWriteUnsupportedError } from "../calendar/sync/adapter.js";
import type { BoundChange } from "../calendar/sync/boundEventSync.js";
import { changeSpaceMemberRole, leaveSpace } from "../tenancy/spaceMembers.js";
import { remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A day or Event that comes back from the space's trash has what its member did to it meanwhile.

interface Hooks {
  /** Between the space transaction of a new exception, or of another version, and the member's. */
  afterCreate: (() => Promise<unknown>) | null;
  afterUpdate: (() => Promise<unknown>) | null;
}
const HOOKS = vi.hoisted((): Hooks => ({ afterCreate: null, afterUpdate: null }));
// As boundEventHeldDays.test.ts does it.
vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  return {
    ...original,
    applyBoundChangeInSpace: async (...args: Parameters<typeof original.applyBoundChangeInSpace>) => {
      const change: BoundChange = args[1];
      const outcome = await original.applyBoundChangeInSpace(...args);
      const hook = change.kind === "create" ? "afterCreate" : change.kind === "update" ? "afterUpdate" : null;
      const after = hook === null ? null : HOOKS[hook];
      if (hook !== null && after !== null) {
        HOOKS[hook] = null;
        await after();
      }
      return outcome;
    },
  };
});

pinServerDay("2026-12-01");
const DAY = "2026-12-09";
const OWN = { icalUid: "weekly@provider.example" };
const AT_THREE = { timeFrom: "15:00", timeTo: "15:30" };
type Fields = NonNullable<Parameters<typeof exceptionOf>[2]>;

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;
beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});
afterEach(() => {
  Object.assign(HOOKS, { afterCreate: null, afterUpdate: null });
});
afterAll(async () => {
  await pool.end();
});

async function toldOf(people: Person[]): Promise<number> {
  const { rows } = await admin.query(
    "SELECT count(*)::int AS n FROM notifications WHERE tenant_id = ANY($1) AND kind = 'calendar_change_overwritten'",
    [people.map(({ tenantId }) => tenantId)],
  );
  return z.object({ n: z.number() }).parse(rows[0]).n;
}

/**
 * `a` shares the series; `holder` has a copy with its UID that follows. `viewer`: `b`'s copy in the calendar `work`, which
 * takes over when `a` leaves and `b` is made an editor. `second`: `a`'s own copy in a second account, which takes over
 * when the first calendar goes away.
 */
async function copyOf(kind: "viewer" | "second") {
  const world = await worlds.newWorld(kind === "viewer" ? { bRole: "viewer" } : {});
  const { a, b, owner, space } = world;
  await worlds.writeThrough(world, a, true);
  const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, OWN));
  const holder = kind === "viewer" ? b : await worlds.secondAccount(a, "second");
  const calendar = kind === "viewer" ? "work" : "second";
  const open = async () => (await worlds.openOccurrence(world, owner, seriesId, DAY)).item.id;
  if (kind === "second") await open();
  holder.fake.putEvent(calendar, weekly("copy", {}, OWN));
  await worlds.pass(holder);
  const pass = () => worlds.pass(holder);
  const push = (id: string) => worlds.push(world, holder, id);
  const put = (fields: Fields) => holder.fake.putEvent(calendar, exceptionOf("copy", DAY, fields, OWN));
  return {
    world,
    seriesId,
    holder,
    open,
    pass,
    push,
    put,
    /** The member changes the day in their copy, and a pass reads it. */
    move: async (fields: Fields) => {
      put(fields);
      await pass();
    },
    setBack: () => holder.fake.deleteEvent(calendar, `copy-${DAY}`),
    /** The provider gives the day alone a new id. */
    renewDayId: (fields: Fields) => {
      holder.fake.deleteEvent(calendar, `copy-${DAY}`);
      holder.fake.putEvent(calendar, { ...exceptionOf("copy", DAY, fields, OWN), remoteId: `copy-again-${DAY}` });
    },
    /** The provider gives the whole series new ids, with the day as `fields`. */
    renewIds: (fields: Fields) => {
      holder.fake.deleteEvent(calendar, `copy-${DAY}`);
      holder.fake.deleteEvent(calendar, "copy");
      holder.fake.putEvent(calendar, weekly("again", {}, OWN));
      holder.fake.putEvent(calendar, exceptionOf("again", DAY, fields, OWN));
    },
    takeOver: async () => {
      if (kind === "second") {
        a.fake.removeCalendar("work");
        await worlds.pass(a);
        return;
      }
      await runAsSystem("test", () => leaveSpace(pool, space, a.userId));
      await runAsSystem("test", () =>
        changeSpaceMemberRole(pool, {
          spaceId: space,
          actorUserId: owner.userId,
          memberUserId: b.userId,
          role: "editor",
        }),
      );
      await worlds.writeThrough(world, b, true);
    },
    edit: (id: string, properties: Record<string, unknown>) => worlds.edit(world, owner, id, properties),
    trash: (id: string) => worlds.trash(world, owner, id),
    restore: (id: string) => worlds.restore(world, owner, id),
    /** Sends a change of the space to the first source's calendar. */
    pushFirst: async (id: string) => (await worlds.push(world, a, id)).kind,
    settle: async (id: string): Promise<string | undefined> => {
      const kinds: string[] = [];
      while (kinds.length < 8) {
        const { kind } = await push(id);
        kinds.push(kind);
        if (kind !== "waiting" && kind !== "superseded") break;
        await pass();
      }
      return kinds.at(-1);
    },
    states: () => worlds.exceptionStates(holder),
    atProvider: () => {
      const found = holder.fake.events(calendar).find(({ fields }) => fields.recurrenceId?.startsWith(DAY) === true);
      return found === undefined ? null : `${found.fields.timeFrom} ${found.fields.name} ${found.fields.place}`;
    },
    shown: async () =>
      (await worlds.timeline(world, owner, DAY, DAY)).map(
        ({ title, timeFrom }) => `${timeFrom ?? "-"} ${title ?? "-"}`,
      ),
    told: () => toldOf([owner, a, b]),
  };
}
type Copy = Awaited<ReturnType<typeof copyOf>>;

/** Five attempts of the push of `id` that the provider answers with an error. */
async function failForGood(t: Copy, id: string): Promise<void> {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    t.holder.fake.failNextWrite = new Error("500");
    if (attempt < 5) await expect(t.push(id)).rejects.toThrow("500");
    else expect((await t.push(id)).kind).toBe("failed");
  }
}

describe("the member's day after the space trashed and restored it", () => {
  it.each([
    { kind: "viewer", what: "a held day, restored before the trash was sent", sent: false },
    { kind: "viewer", what: "a held day, restored after it", sent: true },
    { kind: "second", what: "a marked day, restored before the trash was sent", sent: false },
    { kind: "second", what: "a marked day, restored after it", sent: true },
  ] as const)("$what", async ({ kind, sent }) => {
    const t = await copyOf(kind);
    const id = await t.open();
    await t.move({ ...AT_THREE, name: "Dentist", place: "Clinic" });
    await t.takeOver();
    await t.trash(id);
    expect(await t.push(id)).toEqual({ kind: "waiting", code: "seriesChanged" });
    await t.pass();
    if (sent) {
      expect(await t.push(id)).toEqual({ kind: "sent", operation: "delete" });
      expect(t.atProvider()).toBeNull();
    }
    await t.restore(id);
    await t.settle(id);
    await t.pass();
    expect({ at: t.atProvider(), shown: await t.shown() }).toEqual({
      at: "15:00 Dentist Clinic",
      shown: ["15:00 Dentist"],
    });
  });
});

describe("the member's day after its deletion failed for good and it was restored", () => {
  it.each([
    { what: "no pass read it again", again: false, at: "15:00" },
    { what: "a pass read the member's next change", again: true, at: "16:00" },
  ])("a held day, $what", async ({ again, at }) => {
    const t = await copyOf("viewer");
    const id = await t.open();
    await t.move(AT_THREE);
    await t.takeOver();
    await t.trash(id);
    await t.pass();
    await failForGood(t, id);
    if (again) await t.move({ timeFrom: "16:00", timeTo: "16:30" });
    await t.restore(id);
    await t.settle(id);
    await t.pass();
    expect({ at: t.atProvider(), shown: await t.shown(), told: await t.told() }).toEqual({
      at: `${at} Weekly Room A`,
      shown: [`${at} Weekly`],
      told: 0,
    });
  });

  it.each([
    { what: "the deletion waits, no pass read it", fails: false, read: false },
    { what: "the deletion waits, a pass read it", fails: false, read: true },
    { what: "the deletion failed, a pass read it", fails: true, read: true },
  ])("an ordinary day of the source that they changed while it was in the trash, $what", async ({ fails, read }) => {
    const t = await copyOf("viewer");
    await t.takeOver();
    await t.pass();
    await t.move(AT_THREE);
    const id = await t.open();
    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    await t.trash(id);
    if (fails) await failForGood(t, id);
    t.put({ timeFrom: "16:00", timeTo: "16:30" });
    if (read) await t.pass();
    await t.restore(id);
    await t.settle(id);
    await t.pass();
    expect({ at: t.atProvider(), told: await t.told() }).toEqual({ at: "16:00 Weekly Room A", told: 0 });
  });
});

describe("a change of the space whose push the provider refused for good, which the member then takes away", () => {
  const SERIES_UID = { icalUid: "weekly@provider.example" };
  it.each(
    (["the day leaves the series", "the day is set back", "the series is deleted"] as const).flatMap((act) => [
      { what: "the push still waits", act, ended: false },
      { what: "the push ended failed", act, ended: true },
    ]),
  )("is told once when $act, $what", async ({ act, ended }) => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const isPlain = act === "the day leaves the series";
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SERIES_UID), {
      others: isPlain ? [] : [exceptionOf("weekly", DAY, AT_THREE, SERIES_UID)],
    });
    const { item } = await worlds.openOccurrence(world, owner, seriesId, DAY);
    await worlds.edit(world, owner, item.id, { place: "Roof" });
    if (ended) {
      let kind = "waiting";
      for (let round = 0; round < 4 && kind === "waiting"; round += 1) {
        a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("refused");
        ({ kind } = await worlds.push(world, a, item.id));
        if (kind === "waiting") await worlds.pass(a);
      }
      a.fake.failNextWrite = null;
      expect(kind).toBe("failed");
    }
    if (isPlain) a.fake.putEvent("work", weekly("weekly", { exceptionDates: [`${DAY}T09:00`] }, SERIES_UID));
    else a.fake.deleteEvent("work", `weekly-${DAY}`);
    if (act === "the series is deleted") a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);
    for (let round = 0; round < 3; round += 1) {
      await worlds.push(world, a, item.id);
      await worlds.pass(a);
    }
    const { properties } = await worlds.stored(item.id);
    expect(properties.cancelled === true || properties.place !== "Roof").toBe(true);
    expect(await toldOf([owner, a])).toBe(1);
  });
});

describe("a time the member gives a day after the last pass and before its trash is sent", () => {
  it.each([
    { what: "restored before the trash was sent", sent: false },
    { what: "restored after it", sent: true },
  ])("is there when the day is restored, $what", async ({ sent }) => {
    const t = await copyOf("viewer");
    await t.takeOver();
    await t.pass();
    await t.move(AT_THREE);
    const id = await t.open();
    await t.trash(id);
    t.put({ timeFrom: "16:00", timeTo: "16:30" });
    if (sent) expect(await t.push(id)).toEqual({ kind: "sent", operation: "delete" });
    await t.restore(id);
    await t.settle(id);
    await t.pass();
    expect({ at: t.atProvider(), told: await t.told() }).toEqual({ at: "16:00 Weekly Room A", told: 0 });
  });
});

describe("an Event that its member changes while its trash waits in the space, and that is restored before", () => {
  it.each(
    (["series", "single Event"] as const).flatMap((shape) => [
      { what: "no pass read the change", shape, read: false },
      { what: "a pass read the change", shape, read: true },
    ]),
  )("has the member's place, $shape, $what", async ({ shape, read }) => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const versionWith = (fields: Fields) =>
      shape === "series"
        ? weekly("event", fields, OWN)
        : remoteEvent(
            "event",
            { name: "Lunch", date: DAY, timeFrom: "12:00", timeTo: "13:00", timeZone: "Europe/Prague", ...fields },
            { icalUid: "lunch@provider.example", etag: `"${Math.random()}"` },
          );
    const eventId = await worlds.attachRemote(world, a, versionWith({ place: "Room A" }));
    await worlds.trash(world, owner, eventId);
    a.fake.putEvent("work", versionWith({ place: "Clinic" }));
    if (read) await worlds.pass(a);
    await worlds.restore(world, owner, eventId);
    await worlds.edit(world, owner, eventId, { name: "Renamed" });
    for (let round = 0; round < 3; round += 1) {
      await worlds.push(world, a, eventId);
      await worlds.pass(a);
    }
    const { name, place } = a.fake.event("work", "event").fields;
    expect({ name, place, told: await toldOf([owner, a]) }).toEqual({ name: "Renamed", place: "Clinic", told: 0 });
  });
});
