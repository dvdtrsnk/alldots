import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { CalendarSyncWriteUnsupportedError } from "../calendar/sync/adapter.js";
import { remoteEvent, runQueuedPairingJobs } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A member whose change goes over a value their calendar never had is told that value.

pinServerDay("2026-12-01");
const DAY = "2026-12-09";
const SHAPES = ["single Event", "changed day", "series"] as const;
type Shape = (typeof SHAPES)[number];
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
afterAll(async () => {
  await pool.end();
});

const OWN = { icalUid: "weekly@provider.example" };
const lunch = (remoteId: string, fields: Fields) =>
  remoteEvent(
    remoteId,
    {
      name: "Weekly",
      place: "Room A",
      date: DAY,
      timeFrom: "10:00",
      timeTo: "10:30",
      timeZone: "Europe/Prague",
      ...fields,
    },
    { icalUid: "lunch@provider.example", etag: `"${Math.random()}"` },
  );

/** `a` is the source; `b`, an editor, has a separate copy with the Event's UID in their own calendar. */
async function sharedWithCopy(shape: Shape, paired: Fields = {}) {
  const world = await worlds.newWorld();
  const { a, b, owner } = world;
  await worlds.writeThrough(world, a, true);
  await worlds.writeThrough(world, b, true);
  const versionOf = (copy: string, fields: Fields = {}) => {
    if (shape === "single Event") return lunch(copy, fields);
    return shape === "series" ? weekly(copy, fields, OWN) : exceptionOf(copy, DAY, fields, OWN);
  };
  const attached = shape === "single Event" ? versionOf("source") : weekly("source", {}, OWN);
  const masterId = await worlds.attachRemote(world, a, attached, {
    others: shape === "changed day" ? [versionOf("source")] : [],
  });
  let itemId = masterId;
  if (shape === "changed day") {
    const [day] = await worlds.occurrencesOf(masterId);
    if (day === undefined) throw new Error("The series has no day");
    itemId = day.id;
    b.fake.putEvent("work", weekly("copy", {}, OWN));
  }
  /** Further changes of `b`'s copy are made on this version. */
  let own = paired;
  b.fake.putEvent("work", versionOf("copy", own));
  await worlds.pass(b);
  return {
    world,
    itemId,
    masterId,
    /** `b` changes their copy, and their next pass reads it. */
    change: async (fields: Fields) => {
      own = { ...own, ...fields };
      b.fake.putEvent("work", versionOf("copy", own));
      await worlds.pass(b);
    },
    edit: (properties: Record<string, unknown>) => worlds.edit(world, owner, itemId, properties),
    push: (person = a) => worlds.push(world, person, itemId),
    /** `a`'s calendar goes, and `b`'s copy becomes the source without a comparison. */
    takeOver: async () => {
      a.fake.removeCalendar("work");
      await worlds.pass(a);
      await runQueuedPairingJobs(admin, pool, world.space);
      await worlds.pass(b);
      const [source] = (await worlds.bindings(world, masterId)).filter(
        ({ role, state }) => role === "sourceOfTruth" && state === "active",
      );
      expect(source?.who).toBe("b");
    },
    /** Every push and pass that can still tell something, a full listing of `b`'s calendar included. */
    settle: async () => {
      for (let round = 0; round < 2; round += 1) {
        for (const person of [a, b]) {
          await worlds.push(world, person, itemId);
          await worlds.pass(person);
        }
      }
      await worlds.forgetCursors(b);
      await worlds.pass(b);
    },
    fields: async () => {
      const { name, place } = (await worlds.stored(itemId)).properties;
      return { name, place };
    },
    /** Who was told, and whether the text names `value`. */
    told: async (value: string) => {
      const { rows } = await admin.query(
        "SELECT tenant_id, body FROM notifications WHERE tenant_id = ANY($1) AND kind = 'calendar_change_overwritten'",
        [[owner.tenantId, a.tenantId, b.tenantId]],
      );
      const nameOf = (tenantId: string) => (tenantId === a.tenantId ? "a" : tenantId === b.tenantId ? "b" : "owner");
      return z
        .array(z.object({ tenant_id: z.string(), body: z.string() }))
        .parse(rows)
        .map(({ tenant_id: tenantId, body }) => `${nameOf(tenantId)}${body.includes(value) ? `: ${value}` : ""}`);
    },
  };
}
const REPLACED = { fields: { name: "Retro", place: "Room A" }, told: ["b: Planning"] };
const NOT_TOLD = { fields: { name: "Retro", place: "Room A" }, told: [] };

describe("another member's copy became the source, and that member retitles it", () => {
  it.each(
    SHAPES.flatMap((shape) =>
      ["sent to the former calendar", "waiting when the source moved", "refused by the former calendar"].map(
        (title) => ({
          shape,
          title,
        }),
      ),
    ),
  )("$shape, the space's title was $title", async ({ shape, title }) => {
    const t = await sharedWithCopy(shape);
    const { a } = t.world;
    await t.edit({ name: "Planning" });
    if (title.startsWith("sent")) expect((await t.push()).kind).toBe("sent");
    if (title.startsWith("refused")) {
      a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("refused");
      expect((await t.push()).kind).toBe("failed");
    }
    await t.takeOver();
    expect(await t.fields()).toEqual({ name: "Planning", place: "Room A" });
    await t.change({ name: "Retro" });
    await t.settle();
    expect({ fields: await t.fields(), told: await t.told("Planning") }).toEqual(REPLACED);
  });

  it.each(SHAPES.map((shape) => ({ shape })))(
    "$shape, the space's title was sent to the new source's calendar",
    async ({ shape }) => {
      const t = await sharedWithCopy(shape);
      const { b } = t.world;
      await t.takeOver();
      await t.edit({ name: "Planning" });
      expect((await t.push(b)).kind).toBe("sent");
      await worlds.pass(b);
      await t.change({ name: "Retro" });
      await t.settle();
      expect({ fields: await t.fields(), told: await t.told("Planning") }).toEqual(NOT_TOLD);
    },
  );
});

describe("an editor retitles their own copy, which follows", () => {
  it.each(SHAPES.map((shape) => ({ shape })))("$shape, the copy is behind the space's title", async ({ shape }) => {
    const t = await sharedWithCopy(shape);
    await t.edit({ name: "Planning" });
    expect((await t.push()).kind).toBe("sent");
    await t.change({ name: "Retro" });
    await t.settle();
    expect({ fields: await t.fields(), told: await t.told("Planning") }).toEqual(REPLACED);
  });

  it.each(SHAPES.map((shape) => ({ shape })))("$shape, the copy gave the space its title", async ({ shape }) => {
    const t = await sharedWithCopy(shape);
    await t.change({ name: "Planning" });
    await t.settle();
    expect((await t.fields()).name).toBe("Planning");
    await t.change({ name: "Retro" });
    await t.settle();
    expect({ fields: await t.fields(), told: await t.told("Planning") }).toEqual(NOT_TOLD);
  });

  it.each(["single Event", "changed day"] as const)(
    "%s, the title is left while another waits, and the space is retitled later",
    async (shape) => {
      const t = await sharedWithCopy(shape);
      await t.edit({ name: "Planning" });
      await t.change({ name: "Retro" });
      await t.edit({ name: "Review" });
      await t.settle();
      // The later title stays; the member is told that theirs was not taken.
      expect({ fields: await t.fields(), told: await t.told("Weekly") }).toEqual({
        fields: { name: "Review", place: "Room A" },
        told: ["b"],
      });
    },
  );
});

describe("nothing of the space is replaced", () => {
  it.each(
    SHAPES.flatMap((shape) => [
      { shape, what: "the first pairing, of a copy with a title of its own" },
      { shape, what: "a takeover alone" },
      { shape, what: "another field is changed" },
      { shape, what: "both chose the same title" },
      { shape, what: "the member's private note" },
    ]),
  )("$shape: $what", async ({ shape, what }) => {
    const isPairing = what.startsWith("the first");
    const t = await sharedWithCopy(shape, isPairing ? { name: "Retro" } : {});
    if (!isPairing) {
      await t.edit({ name: "Planning" });
      await t.push();
    }
    if (what.startsWith("a takeover")) await t.takeOver();
    if (what.startsWith("another")) await t.change({ place: "Clinic" });
    if (what.startsWith("both")) await t.change({ name: "Planning" });
    if (what.includes("private")) await t.change({ alertMinutes: 25 });
    await t.settle();
    expect({ fields: await t.fields(), told: await t.told("Planning") }).toEqual({
      fields: { name: isPairing ? "Weekly" : "Planning", place: what.startsWith("another") ? "Clinic" : "Room A" },
      told: [],
    });
  });

  it("a day has the time only from its series, which the space moved", async () => {
    const t = await sharedWithCopy("series");
    const { b, owner } = t.world;
    const dayId = (await worlds.openOccurrence(t.world, owner, t.masterId, DAY)).item.id;
    await t.edit({ timeFrom: "11:00", timeTo: "11:30" });
    await t.push();
    await t.takeOver();
    b.fake.putEvent("work", exceptionOf("copy", DAY, { timeFrom: "15:00", timeTo: "15:30" }, OWN));
    await worlds.pass(b);
    await t.settle();
    const { timeFrom } = (await worlds.stored(dayId)).properties;
    expect({ timeFrom, told: await t.told("11:00") }).toEqual({ timeFrom: "15:00", told: [] });
  });
});
