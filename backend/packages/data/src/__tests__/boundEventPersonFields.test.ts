import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { splitEventSeries } from "../calendar/eventSeriesFuture.js";
import { CalendarSyncWriteUnsupportedError } from "../calendar/sync/adapter.js";
import { withTransaction } from "../db/pool.js";
import {
  AT_ELEVEN,
  AT_NINE,
  AT_THREE,
  boundDayCopies,
  DAY,
  SHARED_UID,
  type DayCopy,
} from "../testSupport/boundDayCopies.js";
import { boundEventWorlds, exceptionOf, weekly } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// What a person chose for a day of a series is theirs, also when it is the value that the series or a member's calendar
// has: the pass that settles the day of a new source neither writes over it nor takes it back.

pinServerDay("2026-12-01");
const AT_TEN = { timeFrom: "10:00", timeTo: "10:30" };
const HERE = { place: "Room A" };
const THERE = { place: "Clinic" };
const ELSEWHERE = { place: "Roof" };

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;
let copies: ReturnType<typeof boundDayCopies>;
beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
  copies = boundDayCopies(admin, pool, worlds);
});
afterAll(async () => {
  await pool.end();
});

/** Changes the item in the space and sends that to the first source's calendar. */
async function chooseAndSend(t: DayCopy, itemId: string, properties: Record<string, unknown>): Promise<void> {
  await t.edit(itemId, properties);
  expect(await t.pushToFirst(itemId)).toBe("sent");
}
const dayOf = async (itemId: string) => {
  const { timeFrom, place } = (await worlds.stored(itemId)).properties;
  return { timeFrom, place };
};

describe("a value a person chose for the day, when the member sets their day back in the copy that took over", () => {
  it.each(
    [
      { what: "the member's own", chosen: AT_THREE, timeFrom: "15:00" },
      { what: "another one", chosen: AT_ELEVEN, timeFrom: "11:00" },
    ].flatMap((row) => [
      { ...row, when: "sent to the former source", isSent: true },
      { ...row, when: "waiting for its push", isSent: false },
    ]),
  )("stays: a time that is $what, $when", async ({ chosen, timeFrom, isSent }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(AT_THREE);
    if (isSent) await chooseAndSend(t, id, chosen);
    await t.takeOver();
    if (!isSent) await t.edit(id, chosen);
    t.setBack();
    await t.pass();
    if (!isSent) await t.settle(id);

    expect(await t.shown()).toEqual([`${timeFrom} Weekly`]);
    expect(await t.told()).toBe(0);
  });

  it.each([
    { what: "the former time of the series", chosen: AT_NINE, timeFrom: "09:00" },
    { what: "a third time", chosen: AT_ELEVEN, timeFrom: "11:00" },
  ])("stays: $what, after the space moved the series", async ({ chosen, timeFrom }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(AT_THREE);
    await chooseAndSend(t, t.seriesId, AT_TEN);
    await chooseAndSend(t, id, chosen);
    await t.takeOver();
    t.setBack();
    await t.pass();

    expect(await t.shown()).toEqual([`${timeFrom} Weekly`]);
    expect(await t.told()).toBe(0);
  });

  it.each([
    { what: "a place that the copy had brought, chosen again", then: THERE },
    { what: "another place than the copy had brought", then: null },
  ])("stays: $what", async ({ then }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(AT_THREE);
    await t.move({ ...AT_THREE, ...THERE });
    expect(await dayOf(id)).toMatchObject(THERE);
    await chooseAndSend(t, id, ELSEWHERE);
    if (then !== null) await chooseAndSend(t, id, then);
    await t.takeOver();
    t.setBack();
    await t.pass();

    expect(await dayOf(id)).toMatchObject(then ?? ELSEWHERE);
    expect(await t.told()).toBe(0);
  });
});

describe("a value a person chose for the day, when the member's other version comes with the copy that takes over", () => {
  it.each([
    { what: "the former time of the series", chosen: AT_NINE, timeFrom: "09:00" },
    { what: "a third time", chosen: AT_ELEVEN, timeFrom: "11:00" },
  ])("stays: $what, after the space moved the series", async ({ chosen, timeFrom }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(AT_THREE);
    await chooseAndSend(t, t.seriesId, AT_TEN);
    await chooseAndSend(t, id, chosen);
    await t.takeOver();
    await t.pass();

    expect(await t.shown()).toEqual([`${timeFrom} Weekly`]);
    expect(await t.told()).toBe(0);
  });

  it.each([
    { what: "another place", places: [ELSEWHERE] },
    { what: "another place and then the series' own again", places: [ELSEWHERE, HERE] },
  ])("stays: $what", async ({ places }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(THERE);
    for (const place of places) await chooseAndSend(t, id, place);
    await t.takeOver();
    await t.pass();

    expect(await dayOf(id)).toMatchObject(places.at(-1) ?? {});
    expect(await t.told()).toBe(0);
  });

  it("stays when the day had no source as they chose it, and the copy was paired later", async () => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID));
    a.fake.removeCalendar("work");
    await worlds.pass(a);
    const { id } = (await worlds.openOccurrence(world, owner, seriesId, DAY)).item;
    for (const place of [ELSEWHERE, HERE]) await worlds.edit(world, owner, id, place);
    const second = await worlds.secondAccount(a, "second");
    second.fake.putEvent("second", weekly("copy", {}, SHARED_UID));
    second.fake.putEvent("second", exceptionOf("copy", DAY, { ...AT_THREE, ...THERE }, SHARED_UID));
    for (let passes = 0; passes < 2; passes += 1) await worlds.pass(second);

    expect(await dayOf(id)).toEqual({ timeFrom: "15:00", ...HERE });
    expect(await copies.toldOverwritten(world)).toBe(0);
  });
});

it.each([
  { what: "the time of the series", chosen: AT_NINE },
  { what: "a third time", chosen: AT_ELEVEN },
])(
  "$what that the source's calendar refused goes on to the member's other copy, whose time replaces it",
  async (row) => {
    const t = await copies.dayCopy("second", { sourceDay: AT_TEN, isPaired: false });
    const { a } = t.world;
    const id = await t.open();
    t.put(AT_THREE);
    await t.pass();
    a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("The provider cannot store it");
    await t.edit(id, row.chosen);
    expect(await t.pushToFirst(id)).toBe("failed");
    a.fake.deleteEvent("work", "weekly");
    a.fake.deleteEvent("work", `weekly-${DAY}`);
    for (let round = 0; round < 2; round += 1) {
      await worlds.pass(a);
      await t.pass();
    }

    // The change waits for that copy as one that no calendar refused does, and its push tells what it replaced.
    expect(await t.push(id)).toBe("sent");

    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    expect(await copies.toldOverwritten(t.world)).toBe(1);
  },
);

it("a time a person chose for a day that was in the trash as the copy took over is told once the member's replaces it", async () => {
  const t = await copies.dayCopy("second");
  const id = await t.open();
  await t.move(AT_THREE);
  await chooseAndSend(t, t.seriesId, AT_TEN);
  await chooseAndSend(t, id, AT_NINE);
  await t.takeOver();
  await t.trash(id);
  await t.pass();
  await t.restore(id);
  await t.settle(id);
  await t.pass();

  expect(await t.shown()).toEqual(["15:00 Weekly"]);
  expect(await t.told()).toBe(1);
});

describe("what is no choice of a person for the day", () => {
  it.each([
    { what: "renamed", change: { name: "Planning" } },
    { what: "moved", change: AT_TEN },
  ])(
    "is what an opened day has of its series that a person $what: the member's time and title come",
    async ({ change }) => {
      const t = await copies.dayCopy("viewer");
      await t.open();
      await t.move({ ...AT_THREE, name: "Retro" });
      await chooseAndSend(t, t.seriesId, change);
      await t.takeOver();
      await t.pass();

      expect(await t.shown()).toEqual(["15:00 Retro"]);
      expect(await t.told()).toBe(0);
    },
  );

  it("is a time of which the source changed only the start since, so it goes with the member's own exception", async () => {
    const t = await copies.dayCopy("second");
    const { a } = t.world;
    const id = await t.open();
    const later = { timeFrom: "10:45", timeTo: AT_ELEVEN.timeTo };
    await t.move(later);
    await chooseAndSend(t, id, AT_ELEVEN);
    const sent = a.fake.events("work").find(({ fields }) => fields.recurrenceId?.startsWith(DAY));
    if (sent === undefined) throw new Error("The day has no exception");
    a.fake.putEvent("work", { ...sent, etag: '"moved"', fields: { ...sent.fields, ...later } });
    await worlds.pass(a);
    expect(await t.shown()).toEqual(["10:45 Weekly"]);
    await t.takeOver();
    t.setBack();
    await t.pass();

    expect(await t.shown()).toEqual(["09:00 Weekly"]);
    expect(await t.told()).toBe(0);
  });
});

it.each([
  { what: "has no choice of a person", chosen: null, timeFrom: "09:00", rows: [] },
  { what: "keeps a person's time", chosen: AT_ELEVEN, timeFrom: "11:00", rows: [{ person_fields: ["schedule"] }] },
])("a day $what after they moved the rest of its series to another weekday", async ({ chosen, timeFrom, rows }) => {
  const world = await worlds.newWorld();
  const { owner, space } = world;
  const seriesId = await worlds.create(world, owner, {
    name: "Weekly",
    date: "2026-12-02",
    timeFrom: "09:00",
    timeTo: "10:00",
    recurrence: { kind: "weekdays", days: ["wed"] },
  });
  const { item } = await worlds.openOccurrence(world, owner, seriesId, DAY);
  if (chosen !== null) await worlds.edit(world, owner, item.id, chosen);
  await runInSpace(space, { userId: owner.userId, role: "owner" }, () =>
    withTransaction(pool, (client) =>
      splitEventSeries(client, { seriesId, from: DAY, to: "2026-12-10", userId: owner.userId }),
    ),
  );

  expect((await worlds.stored(item.id)).properties).toMatchObject({ date: "2026-12-10", timeFrom });
  // No calendar follows the new series yet, so only the table tells what a later copy meets.
  const found = await admin.query<{ person_fields: string[] }>(
    "SELECT person_fields FROM bound_event_push_state WHERE tenant_id = $1",
    [space],
  );
  expect(found.rows).toEqual(rows);
});

it("a day whose start another calendar brought has no choice of a person after they gave its series another end", async () => {
  const t = await copies.dayCopy("second");
  const id = await t.open();
  await t.move({});
  await t.move({ timeFrom: "08:45", timeTo: "09:30" });
  await chooseAndSend(t, t.seriesId, { timeTo: "10:15" });

  expect((await worlds.stored(id)).properties).toMatchObject({ timeFrom: "08:45", timeTo: "10:15" });
  // No calendar has this mix of two times, so only the table tells what a later version of the day meets.
  const { rows } = await admin.query("SELECT person_fields FROM bound_event_push_state WHERE event_item_id = $1", [id]);
  expect(rows).toEqual([{ person_fields: [] }]);
});

it("a push that runs while a move leaves nothing of the day to send settles nothing", async () => {
  const world = await worlds.newWorld();
  const { a, owner, space } = world;
  await worlds.writeThrough(world, a, true);
  const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID), {
    others: [exceptionOf("weekly", DAY, AT_THREE, SHARED_UID)],
  });
  const [item] = await worlds.occurrencesOf(seriesId);
  if (item === undefined) throw new Error("The space has no item of the day");
  a.fake.putEvent("other", weekly("moved", {}, SHARED_UID));
  await worlds.pass(a);
  for (const place of [ELSEWHERE, HERE]) await worlds.edit(world, owner, item.id, place);
  await worlds.edit(world, owner, item.id, { name: "Retro" });
  a.fake.beforeNextPutAnswer = () =>
    runDetachedAsSystem("test", async () => {
      a.fake.deleteEvent("work", "weekly");
      a.fake.deleteEvent("work", `weekly-${DAY}`);
      await worlds.pass(a);
    });

  expect(await worlds.push(world, a, item.id)).toEqual({ kind: "superseded" });
  // Only the table tells a row that waits for nothing from one that is gone.
  const { rows } = await admin.query<{ status: string }>(
    "SELECT status FROM bound_event_push_state WHERE tenant_id = $1",
    [space],
  );
  expect(rows).toEqual([{ status: "none" }]);
});
