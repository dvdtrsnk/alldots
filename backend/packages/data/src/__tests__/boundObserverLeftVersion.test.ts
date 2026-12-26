import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { takenOver } from "../calendar/sync/boundEventCopy.js";
import { remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// What a member who may write changes in their own copy of a space Event, which follows, while a change of the space
// waits for its push to the source's calendar.

pinServerDay("2026-12-01");
const DAY = "2026-12-09";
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

const lunch = (remoteId: string, fields: Fields = {}) =>
  remoteEvent(
    remoteId,
    {
      name: "Lunch",
      place: "Room A",
      date: DAY,
      timeFrom: "12:00",
      timeTo: "13:00",
      timeZone: "Europe/Prague",
      ...fields,
    },
    { icalUid: "lunch@provider.example", etag: `"${Math.random()}"` },
  );
const OWN = { icalUid: "weekly@provider.example" };

/** `a` is the source; `b`, an editor, has a separate copy with the Event's UID in their own calendar. */
async function sharedWithCopy(shape: "single Event" | "changed day") {
  const world = await worlds.newWorld();
  const { a, b, owner } = world;
  await worlds.writeThrough(world, a, true);
  const versionOf = (series: string, fields: Fields = {}) =>
    shape === "single Event" ? lunch(series, fields) : exceptionOf(series, DAY, fields, OWN);
  let itemId: string;
  if (shape === "single Event") {
    itemId = await worlds.attachRemote(world, a, lunch("source"));
  } else {
    const seriesId = await worlds.attachRemote(world, a, weekly("source", {}, OWN), { others: [versionOf("source")] });
    const [day] = await worlds.occurrencesOf(seriesId);
    if (day === undefined) throw new Error("The series has no day");
    itemId = day.id;
    b.fake.putEvent("work", weekly("copy", {}, OWN));
  }
  b.fake.putEvent("work", versionOf("copy"));
  await worlds.pass(b);
  return {
    world,
    itemId,
    copyId: shape === "single Event" ? "copy" : `copy-${DAY}`,
    /** `b` changes their copy, and their next pass reads it. */
    change: async (fields: Fields) => {
      b.fake.putEvent("work", versionOf("copy", fields));
      await worlds.pass(b);
    },
    edit: (properties: Record<string, unknown>) => worlds.edit(world, owner, itemId, properties),
    trash: () => worlds.trash(world, owner, itemId),
    restore: () => worlds.restore(world, owner, itemId),
    /** Every push and pass that can still bring it, a full listing of `b`'s calendar included. */
    settle: async () => {
      for (let round = 0; round < 3; round += 1) {
        await worlds.push(world, a, itemId);
        await worlds.pass(a);
        await worlds.pass(b);
      }
      await worlds.forgetCursors(b);
      await worlds.pass(b);
    },
    told: async () => {
      const { rows } = await admin.query(
        "SELECT count(*)::int AS n FROM notifications WHERE tenant_id = ANY($1) AND kind = 'calendar_change_overwritten'",
        [[owner.tenantId, a.tenantId, b.tenantId]],
      );
      return z.object({ n: z.number() }).parse(rows[0]).n;
    },
  };
}

describe("a place an editor gives the Event in their own copy", () => {
  it.each(
    (["single Event", "changed day"] as const).flatMap((shape) => [
      { what: "nothing waits", shape, waits: null },
      { what: "a title of the space waits for its push", shape, waits: "title" },
      { what: "a trash waits for its push and is undone before", shape, waits: "trash" },
    ]),
  )("arrives in the space, $shape, $what", async ({ shape, waits }) => {
    const t = await sharedWithCopy(shape);
    const { a, b } = t.world;
    await t.edit({ name: "Planning" });
    if (waits !== "title") expect((await worlds.push(t.world, a, t.itemId)).kind).toBe("sent");
    if (waits === "trash") await t.trash();
    await t.change({ place: "Clinic" });
    if (waits === "trash") await t.restore();
    await t.settle();
    const { name, place } = (await worlds.stored(t.itemId)).properties;
    expect({ name, place, copy: b.fake.event("work", t.copyId).fields.place, told: await t.told() }).toEqual({
      name: "Planning",
      place: "Clinic",
      copy: "Clinic",
      told: 0,
    });
  });
});

describe("a field that the waiting change of the space changes too", () => {
  const SHAPES = ["single Event", "changed day"] as const;

  it.each(
    SHAPES.flatMap((shape) => [
      { what: "one version", shape, versions: [{ name: "Theirs", place: "Clinic" }], place: "Clinic", told: 1 },
      {
        what: "two versions while it waits",
        shape,
        versions: [{ name: "Theirs" }, { name: "Theirs again", place: "Clinic" }],
        place: "Clinic",
        told: 1,
      },
      { what: "the value that the space sends", shape, versions: [{ name: "Planning" }], place: "Room A", told: 0 },
    ]),
  )("keeps the space's value and brings the rest, $shape, $what", async ({ shape, versions, place, told }) => {
    const t = await sharedWithCopy(shape);
    await t.edit({ name: "Planning" });
    for (const fields of versions) await t.change(fields);
    await t.settle();

    expect((await worlds.stored(t.itemId)).properties).toMatchObject({ name: "Planning", place });
    expect(t.world.a.fake.event("work", shape === "single Event" ? "source" : `source-${DAY}`).fields.name).toBe(
      "Planning",
    );
    expect(await t.told()).toBe(told);
    await t.settle();
    expect(await t.told()).toBe(told);
  });

  it.each(SHAPES)("takes the observer's value when their copy had the space's before, %s", async (shape) => {
    const t = await sharedWithCopy(shape);
    await t.edit({ name: "Planning" });
    expect((await worlds.push(t.world, t.world.a, t.itemId)).kind).toBe("sent");
    await t.change({ name: "Planning" });
    await t.edit({ place: "Hall" });
    await t.change({ name: "Theirs" });
    await t.settle();

    expect((await worlds.stored(t.itemId)).properties).toMatchObject({ name: "Theirs", place: "Hall" });
  });
});

it.each(
  (["an editor's copy", "the source member's second copy"] as const).flatMap((copy) => [
    { copy, trash: "waits", sent: false },
    { copy, trash: "was sent", sent: true },
  ]),
)("leaves the first exception of a trashed day until the day is live, $copy, the trash $trash", async (row) => {
  const world = await worlds.newWorld();
  const { a, b, owner } = world;
  await worlds.writeThrough(world, a, true);
  const others = [exceptionOf("source", DAY, {}, OWN)];
  const seriesId = await worlds.attachRemote(world, a, weekly("source", {}, OWN), { others });
  const [day] = await worlds.occurrencesOf(seriesId);
  if (day === undefined) throw new Error("The series has no day");
  const isSecond = row.copy !== "an editor's copy";
  const follower = isSecond ? await worlds.secondAccount(a, "second") : b;
  const calendar = isSecond ? "second" : "work";
  follower.fake.putEvent(calendar, weekly("copy", {}, OWN));
  await worlds.pass(follower);

  await worlds.trash(world, owner, day.id);
  if (row.sent) await worlds.push(world, a, day.id);
  const theirs = { place: "Clinic", timeFrom: "10:00", timeTo: "10:30" };
  follower.fake.putEvent(calendar, exceptionOf("copy", DAY, theirs, OWN));
  await worlds.pass(follower);
  expect(await worlds.occurrencesOf(seriesId)).toEqual([]);

  await worlds.restore(world, owner, day.id);
  for (let round = 0; round < 3; round += 1) {
    await worlds.push(world, a, day.id);
    await worlds.pass(a);
    await worlds.pass(follower);
  }

  const items = await worlds.occurrencesOf(seriesId);
  expect(items.map(({ id }) => id)).toEqual([day.id]);
  expect(items[0]?.properties).toMatchObject({ place: "Clinic", timeFrom: "10:00" });
});

it("keeps a version of the source that the space never had out of an editor's state", async () => {
  const t = await sharedWithCopy("single Event");
  const { a, b } = t.world;
  await t.edit({ name: "Planning" });
  await t.trash();
  a.fake.putEvent("work", lunch("source", { name: "Never in the space" }));
  await worlds.pass(a);
  await t.change({ place: "Clinic" });

  const { rows } = await admin.query("SELECT base_snapshot FROM bound_event_remote_state WHERE tenant_id = $1", [
    b.tenantId,
  ]);
  expect(JSON.stringify(rows)).toContain("Clinic");
  expect(JSON.stringify(rows)).not.toContain("Never in the space");
});

it("keeps what waited on a left version that another event takes over", () => {
  const waited = { groups: ["name"], source: null };
  const state = {
    calendarItemId: "calendar",
    remoteId: "former",
    href: null,
    etag: null,
    baseSnapshot: { fields: {}, itemWhenLeft: {}, waited },
    spaceTenantId: "space",
    spaceEventId: "event",
    nonce: "",
  };
  const event = lunch("taken");

  expect(takenOver(state, event).baseSnapshot).toMatchObject({ itemWhenLeft: {}, waited });
});
