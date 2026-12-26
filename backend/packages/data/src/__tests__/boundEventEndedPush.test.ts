import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { CalendarSyncWriteUnsupportedError } from "../calendar/sync/adapter.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { remoteEvent, runQueuedPairingJobs } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A change made in the space whose push to the source's calendar ended for good: the source's next version or deletion is
// left to that push, so these cases run it after the pass.

pinServerDay("2026-12-01");
const DAY = "2026-12-09";
const OLD = { timeFrom: "12:00", timeTo: "13:00" };
const THEIRS = { timeFrom: "16:00", timeTo: "17:00" };
/** An Event rule refuses an end before the start, */
const REFUSED = { timeFrom: "17:00", timeTo: "16:00" };
/** and an end that the change of the clocks puts before it. */
const REFUSED_DAY = { date: "2027-10-31", timeFrom: "02:30", timeTo: "02:10" };
const OWN = { icalUid: "weekly@provider.example" };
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

const pushState = async (itemId: string) => {
  const { rows } = await admin.query(
    "SELECT status, last_error_code, desired_revision, restore_ended FROM bound_event_push_state WHERE event_item_id = $1",
    [itemId],
  );
  return rows[0] as unknown;
};

const toldIn = async ({ owner, a, b }: BoundWorld): Promise<number> => {
  const { rows } = await admin.query(
    "SELECT count(*)::int AS n FROM notifications WHERE tenant_id = ANY($1) AND kind = 'calendar_change_overwritten'",
    [[owner.tenantId, a.tenantId, b.tenantId]],
  );
  return z.object({ n: z.number() }).parse(rows[0]).n;
};

describe("a version of the source after the push of the space's change ended", () => {
  const lunch = (fields: Fields) =>
    remoteEvent(
      "lunch",
      { name: "Lunch", place: "Room A", date: "2026-12-10", ...OLD, timeZone: "Europe/Prague", ...fields },
      { icalUid: "lunch@provider.example", etag: `"${Math.random()}"` },
    );

  /** An Event of the space whose source is `a`'s, or a changed day of a series; `put` is the member's change of it. */
  async function shared(what: string) {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.writeThrough(world, a, true);
    if (what === "Event") {
      const itemId = await worlds.attachRemote(world, a, lunch({}));
      return { world, itemId, put: (fields: Fields) => a.fake.putEvent("work", lunch(fields)) };
    }
    const base = { name: "Lunch", ...OLD };
    const others = [exceptionOf("weekly", DAY, base)];
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"), { others });
    const [day] = await worlds.occurrencesOf(seriesId);
    if (day === undefined) throw new Error("The series has no day");
    const put = (fields: Fields) => a.fake.putEvent("work", exceptionOf("weekly", DAY, { ...base, ...fields }));
    return { world, itemId: day.id, put };
  }

  /** The member changes the time, which the merge keeps beside the place, and once more before the merge is written. */
  const pushWithConflict = ({ space, a }: BoundWorld, itemId: string, put: (fields: Fields) => void) => {
    const adapter = a.fake.adapter();
    put(THEIRS);
    const imap = () => ({
      ...adapter,
      getEvent: async (...args: Parameters<typeof adapter.getEvent>) => {
        const event = await adapter.getEvent(...args);
        put({ ...THEIRS, name: "Lunch with Ann" });
        return event;
      },
    });
    return runInTenant(space, () =>
      handleCalendarBoundEventPushTask(pool, { eventItemId: itemId }, { adapters: { imap } }),
    );
  };

  it.each(
    (["Event", "day"] as const).flatMap((what) => [
      { what, ended: "waits still" },
      { what, ended: "failed, the provider cannot write it" },
      { what, ended: "failed, a rule refuses the merge" },
      { what, ended: "ended as a conflict" },
    ]),
  )("replaces the value and is told once: a $what whose push $ended", async ({ what, ended }) => {
    const { world, itemId, put } = await shared(what);
    const { a, owner } = world;
    await worlds.edit(world, owner, itemId, { place: "Roof" });
    if (ended.includes("cannot")) {
      a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("refused");
      expect((await worlds.push(world, a, itemId)).kind).toBe("failed");
    } else if (ended.includes("rule")) {
      put(REFUSED);
      expect((await worlds.push(world, a, itemId)).kind).toBe("failed");
    } else if (ended.includes("conflict")) {
      expect((await pushWithConflict(world, itemId, put)).kind).toBe("conflict");
    }
    expect((await worlds.stored(itemId)).properties.place).toBe("Roof");
    put({ place: "Garden" });
    for (let round = 0; round < 2; round += 1) {
      await worlds.pass(a);
      await worlds.push(world, a, itemId);
    }
    const { place } = (await worlds.stored(itemId)).properties;
    expect({ place, told: await toldIn(world) }).toEqual({ place: "Garden", told: 1 });
  });

  it.each(["Event", "day"] as const)("keeps the space's other field and sends it once more: a %s", async (what) => {
    const { world, itemId, put } = await shared(what);
    const { a, owner } = world;
    await worlds.edit(world, owner, itemId, { place: "Roof" });
    a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("refused");
    await worlds.push(world, a, itemId);

    put({ name: "Lunch with Ann" });
    await worlds.pass(a);
    expect((await worlds.push(world, a, itemId)).kind).toBe("merged");

    expect((await worlds.stored(itemId)).properties).toMatchObject({ name: "Lunch with Ann", place: "Roof" });
    expect(await toldIn(world)).toBe(0);
    expect(await pushState(itemId)).toMatchObject({ status: "sent" });
  });

  it.each([
    { server: "with ETags", etag: undefined },
    { server: "without ETags", etag: null },
  ])("wakes no push when a server $server sends nothing new", async ({ etag }) => {
    const { world, itemId } = await shared("day");
    const { a, owner } = world;
    const day = exceptionOf("weekly", DAY, { name: "Lunch", ...OLD });
    a.fake.putEvent("work", etag === null ? { ...day, etag } : day);
    await worlds.pass(a);
    await worlds.edit(world, owner, itemId, { place: "Roof" });
    a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("refused");
    await worlds.push(world, a, itemId);
    const ended = await pushState(itemId);

    for (let round = 0; round < 3; round += 1) await worlds.pass(a);

    expect(await pushState(itemId)).toEqual(ended);
  });

  it("wakes one push for a version that a rule of the space refuses", async () => {
    const { world, itemId, put } = await shared("day");
    const { a, owner } = world;
    await worlds.edit(world, owner, itemId, { place: "Roof" });
    a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("refused");
    await worlds.push(world, a, itemId);

    put(REFUSED);
    await worlds.pass(a);
    expect(await worlds.push(world, a, itemId)).toEqual({ kind: "failed", code: "invalidEvent" });
    const ended = await pushState(itemId);
    for (let round = 0; round < 10; round += 1) {
      // The same content under another ETag, which the pass is offered again.
      put(REFUSED);
      await worlds.pass(a);
    }

    expect(await pushState(itemId)).toEqual(ended);
    expect((await worlds.stored(itemId)).properties.place).toBe("Roof");
  });

  it("is read for a new exception of a day whose first push ended", async () => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, OWN));
    const itemId = (await worlds.openOccurrence(world, owner, seriesId, DAY)).item.id;
    await worlds.edit(world, owner, itemId, { place: "Roof" });
    let kind = "waiting";
    for (let round = 0; round < 4 && kind === "waiting"; round += 1) {
      a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("refused");
      ({ kind } = await worlds.push(world, a, itemId));
      if (kind === "waiting") await worlds.pass(a);
    }
    a.fake.failNextWrite = null;
    expect(kind).toBe("failed");

    a.fake.putEvent("work", exceptionOf("weekly", DAY, { place: "Garden" }, OWN));
    await worlds.pass(a);
    await worlds.push(world, a, itemId);

    expect((await worlds.stored(itemId)).properties.place).toBe("Garden");
    expect(a.fake.event("work", `weekly-${DAY}`).fields.place).toBe("Garden");
  });

  it("is read although the calendar takes no write any more", async () => {
    const { world, itemId, put } = await shared("Event");
    const { a, owner } = world;
    await worlds.edit(world, owner, itemId, { place: "Roof" });
    a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("refused");
    await worlds.push(world, a, itemId);
    a.fake.updateCalendar("work", { readOnly: true });
    await worlds.pass(a);

    put({ place: "Garden" });
    await worlds.pass(a);
    await worlds.push(world, a, itemId);

    expect((await worlds.stored(itemId)).properties.place).toBe("Garden");
    expect(await toldIn(world)).toBe(1);
  });
});

describe("the version of a day that an Event rule refuses", () => {
  /** `a` shares the series from `work` and has a copy in a second account; the space has an item of the day. */
  async function secondCopy() {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, OWN));
    const itemId = (await worlds.openOccurrence(world, owner, seriesId, DAY)).item.id;
    const second = await worlds.secondAccount(a, "second");
    const { fake } = second;
    fake.putEvent("second", weekly("copy", {}, OWN));
    await worlds.pass(second);
    // The copy the space's day is written to before the source moves.
    const failPushToFirst = async () => {
      // The day is written first, so that the change which fails is one of an exception the calendar has.
      await worlds.edit(world, owner, itemId, { place: "Roof" });
      await worlds.push(world, a, itemId);
      await worlds.pass(a);
      await worlds.push(world, a, itemId);
      await worlds.pass(a);
      await worlds.edit(world, owner, itemId, { name: "Retro" });
      a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("refused");
      expect((await worlds.push(world, a, itemId)).kind).toBe("failed");
    };
    /** The member moves the series: it goes from the first calendar, and the second copy takes its place. */
    const moveSeries = async () => {
      a.fake.deleteEvent("work", "weekly");
      await worlds.pass(a);
      await worlds.pass(second);
      await worlds.pass(a);
    };
    const move = async (fields: Fields) => {
      fake.putEvent("second", exceptionOf("copy", DAY, fields, OWN));
      await worlds.pass(second);
    };
    return {
      failPushToFirst,
      moveSeries,
      move,
      pass: () => worlds.pass(second),
      /** The pushes that a pass makes wait or queues again, each followed by a pass. */
      settle: async () => {
        for (let round = 0; round < 4; round += 1) {
          await worlds.push(world, second, itemId);
          await worlds.pass(second);
        }
      },
      /** The first copy's calendar goes, and the second one is the source. */
      takeOver: async () => {
        a.fake.removeCalendar("work");
        await worlds.pass(a);
        await runQueuedPairingJobs(admin, pool, world.space);
      },
      edit: (properties: Record<string, unknown>) => worlds.edit(world, owner, itemId, properties),
      atProvider: () => {
        const day = fake.events("second").find(({ fields }) => fields.recurrenceId?.startsWith(DAY) === true);
        return day === undefined ? null : { name: day.fields.name, timeFrom: day.fields.timeFrom };
      },
      shown: async () =>
        (await worlds.timeline(world, owner, DAY, DAY)).map(
          ({ title, timeFrom }) => `${timeFrom ?? "-"} ${title ?? "-"}`,
        ),
      told: () => toldIn(world),
    };
  }
  const AT_THREE = { timeFrom: "15:00", timeTo: "15:30" };

  it("goes to the member's other copy when the source moves there", async () => {
    const t = await secondCopy();
    await t.failPushToFirst();

    await t.moveSeries();
    await t.settle();
    await t.settle();

    expect(t.atProvider()?.name).toBe("Retro");
  });

  it("leaves both sides with theirs, and a corrected day still arrives", async () => {
    const t = await secondCopy();
    await t.move(REFUSED_DAY);
    await t.takeOver();
    await t.pass();
    expect(await t.shown()).toEqual(["09:00 Weekly"]);
    await t.edit({ name: "Retro" });
    for (let round = 0; round < 3; round += 1) await t.settle();
    expect({ shown: await t.shown(), atProvider: t.atProvider() }).toEqual({
      shown: ["09:00 Retro"],
      atProvider: { name: "Weekly", timeFrom: "02:30" },
    });
    await t.move(AT_THREE);
    await t.settle();
    expect(await t.shown()).toEqual(["15:00 Retro"]);
    await t.edit({ place: "Clinic" });
    await t.settle();
    expect(t.atProvider()).toEqual({ name: "Retro", timeFrom: "15:00" });
  });

  it.each([{ refusedFirst: false }, { refusedFirst: true }])(
    "tells the replaced time once when both changed it, the member's refused at first: $refusedFirst",
    async ({ refusedFirst }) => {
      const t = await secondCopy();
      await t.move(refusedFirst ? REFUSED_DAY : AT_THREE);
      await t.takeOver();
      await t.edit({ timeFrom: "11:00", timeTo: "11:30" });
      await t.pass();
      await t.settle();
      if (refusedFirst) await t.move(AT_THREE);
      await t.settle();
      expect({ shown: await t.shown(), told: await t.told() }).toEqual({ shown: ["15:00 Weekly"], told: 1 });
    },
  );

  it("tells it once on a day that the source had changed before", async () => {
    const t = await secondCopy();
    await t.takeOver();
    await t.move(AT_THREE);
    await t.edit({ timeFrom: "11:00", timeTo: "11:30" });
    await t.move(REFUSED_DAY);
    await t.settle();
    await t.move({ timeFrom: "16:00", timeTo: "16:30" });
    await t.settle();
    expect({ shown: await t.shown(), told: await t.told() }).toEqual({ shown: ["16:00 Weekly"], told: 1 });
  });
});
