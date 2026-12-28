import "../domainWriteHooks.js";
import { runQueuedPairingJobs } from "../testSupport/accountCalendarFixture.js";
import type { Pool } from "pg";
import { runAsSystem, runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import type { BoundChange } from "../calendar/sync/boundEventSync.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { remoteEvent, syncAccountCalendars, syncedEventId } from "../testSupport/accountCalendarFixture.js";
import {
  AT_ELEVEN,
  AT_FOUR,
  AT_NINE,
  AT_THREE,
  boundDayCopies,
  DAY,
  SHARED_UID,
  type DayFields,
} from "../testSupport/boundDayCopies.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld } from "../testSupport/boundEventWorld.js";
import { CALDAV_SERIES_ID, startCalDavSeries } from "../testSupport/calDavSeries.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// Who changed what of a day that a member's calendar has as an exception. What the member's own series gives the day is
// the base of every exception, in whatever state and under whatever id: the space takes what the member changed from it,
// keeps what it gave the day itself, and gives back only what the calendar had.

interface Hooks {
  /** Between the space's transaction of an exception that no item is joined to and the member's. */
  afterCreate: (() => Promise<unknown>) | null;
  /** Whether `afterCreate` runs after a change of any kind. */
  anyKind: boolean;
  /** Ends a pass once it has left a version to a merge, before it makes the move again. */
  stopBeforeRepeat: boolean;
  hasLeftVersion: boolean;
}
const HOOKS = vi.hoisted((): Hooks => ({
  afterCreate: null,
  anyKind: false,
  stopBeforeRepeat: false,
  hasLeftVersion: false,
}));
vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  return {
    ...original,
    applyBoundChangeInSpace: async (...args: Parameters<typeof original.applyBoundChangeInSpace>) => {
      if (HOOKS.stopBeforeRepeat && HOOKS.hasLeftVersion) {
        HOOKS.stopBeforeRepeat = false;
        throw new Error("The pass stopped");
      }
      const change: BoundChange = args[1];
      const outcome = await original.applyBoundChangeInSpace(...args);
      const { afterCreate } = HOOKS;
      if ((change.kind === "create" || HOOKS.anyKind) && afterCreate !== null) {
        HOOKS.afterCreate = null;
        await afterCreate();
      }
      return outcome;
    },
  };
});
vi.mock("../calendar/sync/calendarSyncStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/calendarSyncStore.js")>();
  return {
    ...original,
    leaveVersionToMerge: async (...args: Parameters<typeof original.leaveVersionToMerge>) => {
      const left = await original.leaveVersionToMerge(...args);
      HOOKS.hasLeftVersion = true;
      return left;
    },
  };
});

pinServerDay("2026-12-01");
/** A change the space never learns of: the day has what its series gives it. */
const ALERT_ONLY = { ...AT_NINE, alertMinutes: 25 };
/** The series ends before the day. */
const WITHOUT_DAY = { recurrenceRule: "FREQ=WEEKLY;UNTIL=20261202T080000Z" };

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;
let copies: ReturnType<typeof boundDayCopies>;
let closeServer: (() => Promise<void>) | null = null;
beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
  copies = boundDayCopies(admin, pool, worlds);
});
afterEach(async () => {
  Object.assign(HOOKS, { afterCreate: null, anyKind: false, stopBeforeRepeat: false, hasLeftVersion: false });
  await closeServer?.();
  closeServer = null;
});
afterAll(async () => {
  await pool.end();
});

describe("what the member changed of a day that the space has nothing of its own for", () => {
  it.each([
    { what: "has no exception of the day", sourceDay: undefined, isPaired: true },
    { what: "has only an alert on the day, which the member changed before the pairing", isPaired: false },
    { what: "has only an alert on the day, which the member changed after the pairing", isPaired: true },
  ])("comes with the copy that takes over when the source $what, and is sent on", async ({ isPaired, ...row }) => {
    const sourceDay = "sourceDay" in row ? row.sourceDay : ALERT_ONLY;
    const t = await copies.dayCopy("second", { sourceDay, isPaired });
    const id = await t.open();
    await t.move(AT_THREE);
    await t.takeOver();
    await t.pass();
    expect(await t.shown()).toEqual(["15:00 Weekly"]);

    await t.edit(id, { name: "Retro" });
    await t.settle(id);

    expect(t.atProvider()).toMatchObject({ name: "Retro", timeFrom: "15:00" });
    expect(await t.told()).toBe(0);
  });

  it.each([
    { what: "nothing", second: null },
    { what: "only an alert", second: ALERT_ONLY },
  ])("comes with a third copy when the second one, the source by then, has $what on the day", async ({ second }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    if (second !== null) await t.move(second);
    await t.takeOver();
    await t.pass();
    const third = await t.thirdCopy(weekly("third", {}, SHARED_UID), exceptionOf("third", DAY, AT_THREE, SHARED_UID));
    t.holder.fake.removeCalendar("second");
    await t.pass();
    await runQueuedPairingJobs(admin, pool, t.world.space);
    await worlds.pass(third);
    expect(await t.shown()).toEqual(["15:00 Weekly"]);

    await t.edit(id, { name: "Retro" });
    await copies.settlePush(t.world, third, id);

    expect(copies.dayAtProvider(third, "third")).toMatchObject({ name: "Retro", timeFrom: "15:00" });
    expect(await t.told()).toBe(0);
  });

  it.each([
    { what: "never changed the day", isChanged: false },
    { what: "changed the day and set it back while the copy followed", isChanged: true },
  ])(
    "comes, and is not written over by the space's next change, when the former source $what",
    async ({ isChanged }) => {
      const t = await copies.dayCopy("viewer");
      const { a } = t.world;
      if (isChanged) {
        a.fake.putEvent("work", exceptionOf("weekly", DAY, { timeFrom: "08:00", timeTo: "08:30" }, SHARED_UID));
        await worlds.pass(a);
      }
      await t.move(AT_THREE);
      if (isChanged) {
        a.fake.deleteEvent("work", `weekly-${DAY}`);
        await worlds.pass(a);
      }
      expect(await t.shown()).toEqual(["09:00 Weekly"]);
      await t.takeOver();
      await t.pass();
      expect(await t.shown()).toEqual(["15:00 Weekly"]);

      const id = await t.open();
      await t.edit(id, { name: "Retro" });
      await t.settle(id);

      expect(t.atProvider()).toEqual({ name: "Retro", timeFrom: "15:00", place: "Room A" });
      expect(await t.told()).toBe(0);
    },
  );

  it.each([
    { what: "stands", isTrashed: false },
    { what: "is in the trash and is restored before that was sent", isTrashed: true },
  ])("comes when the source moves to the copy while the day $what", async ({ isTrashed }) => {
    const t = await copies.dayCopy("second");
    const { a } = t.world;
    const id = await t.open();
    await t.move(AT_THREE);
    if (isTrashed) await t.trash(id);
    a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);
    if (isTrashed) await t.restore(id);
    await t.pass();
    await t.settle(id);
    await t.pass();

    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    expect(t.atProvider()).toMatchObject({ name: "Weekly", timeFrom: "15:00" });
    expect(await t.told()).toBe(0);
  });
});

describe("a time the member gives an Event as they move it to another calendar", () => {
  const lunch = (remoteId: string, fields: DayFields = {}) =>
    remoteEvent(
      remoteId,
      { name: "Lunch", date: DAY, timeFrom: "12:00", timeTo: "13:00", timeZone: "Europe/Prague", ...fields },
      { icalUid: "lunch@provider.example", etag: `"${remoteId} ${fields.timeFrom ?? "12:00"}"` },
    );

  /** The Event moves while the space has it in the trash, or not, and its title changes in the space afterwards or not. */
  async function movedLunch({ isTrashed, name }: { isTrashed: boolean; name: string }) {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const eventId = await worlds.attachRemote(world, a, lunch("lunch"));
    a.fake.putEvent("other", lunch("moved"));
    await worlds.pass(a);
    if (isTrashed) await worlds.trash(world, owner, eventId);
    a.fake.putEvent("other", lunch("moved", AT_FOUR));
    a.fake.deleteEvent("work", "lunch");
    await worlds.pass(a);
    if (isTrashed) await worlds.restore(world, owner, eventId);
    await worlds.pass(a);
    if (name !== "Lunch") await worlds.edit(world, owner, eventId, { name });
    for (let round = 0; round < 3; round += 1) {
      await worlds.push(world, a, eventId);
      await worlds.pass(a);
    }
    const inSpace = (await worlds.stored(eventId)).properties;
    const { fields } = a.fake.event("other", "moved");
    return {
      space: { name: inSpace.name, timeFrom: inSpace.timeFrom },
      provider: { name: fields.name, timeFrom: fields.timeFrom },
      told: await copies.toldOverwritten(world),
    };
  }

  it.each([
    { isTrashed: false, next: "nothing", name: "Lunch" },
    { isTrashed: false, next: "another title", name: "Lunch with Ann" },
    { isTrashed: true, next: "nothing", name: "Lunch" },
    { isTrashed: true, next: "another title", name: "Lunch with Ann" },
  ])(
    "comes and stays, the Event in the space's trash meanwhile $isTrashed, and then $next from the space",
    async ({ isTrashed, name }) => {
      const both = { name, timeFrom: "16:00" };
      expect(await movedLunch({ isTrashed, name })).toEqual({ space: both, provider: both, told: 0 });
    },
  );
});

describe("what the space gave the day itself", () => {
  it.each([
    { what: "still had the day as an exception", isSetBack: false },
    { what: "had set the day back before that", isSetBack: true },
  ])("stays beside the new source's next time when the former source $what", async ({ isSetBack }) => {
    const t = await copies.dayCopy("viewer");
    const { a } = t.world;
    a.fake.putEvent("work", exceptionOf("weekly", DAY, { name: "Retro" }, SHARED_UID));
    await worlds.pass(a);
    await t.move(AT_THREE);
    const id = await t.open();
    expect(await t.states()).toMatchObject([{ spaceEventId: id, own: false }]);
    if (isSetBack) {
      a.fake.deleteEvent("work", `weekly-${DAY}`);
      await worlds.pass(a);
      expect(await t.shown()).toEqual(["09:00 Weekly"]);
    }
    await t.edit(id, { name: "Board" });
    await t.takeOver();
    await t.pass();
    expect((await t.shown())[0]).toMatch(/Board$/);

    await t.move(AT_FOUR);

    expect(await t.shown()).toEqual(["16:00 Board"]);
    // The former source's day had a time of its own, which the new source's copy never had.
    expect(await t.told()).toBe(isSetBack ? 0 : 1);
  });

  it.each([
    { what: "nothing", renewed: null },
    { what: "the series and the day", renewed: "series" },
    { what: "the day alone", renewed: "day" },
  ])("stays whole on a held day when the provider gives $what new ids before the pass", async ({ renewed }) => {
    const t = await copies.dayCopy("viewer");
    await t.move(AT_THREE);
    const id = await t.open();
    await t.edit(id, { name: "Retro" });
    expect(await t.pushToFirst(id)).toBe("sent");
    await t.takeOver();
    if (renewed === "series") t.renewAllIds(AT_THREE);
    if (renewed === "day") t.renewDayId(AT_THREE);
    await t.pass();

    expect(await t.shown()).toEqual(["09:00 Retro"]);
    expect(await t.told()).toBe(0);
  });

  it.each(
    (["second", "viewer"] as const).flatMap((follower) => [
      { follower, what: "keeps its id", renewals: [] },
      { follower, what: "is listed under a new id a pass after the old one went", renewals: ["old", "new"] },
      { follower, what: "is listed under a new id a pass before the old one goes", renewals: ["new", "old"] },
    ]),
  )("stays, title and time, when the exception of the $follower copy $what", async ({ follower, renewals }) => {
    const t = await copies.dayCopy(follower);
    await t.move(AT_THREE);
    const id = await t.open();
    await t.edit(id, { name: "Retro", ...AT_ELEVEN });
    expect(await t.pushToFirst(id)).toBe("sent");
    for (const step of renewals) {
      if (step === "old") t.setBack();
      else t.putUnderNewId(AT_THREE);
      await t.pass();
    }
    await t.takeOver();
    await t.pass();
    await t.pass();

    expect(await t.shown()).toEqual(["11:00 Retro"]);
    expect(await t.told()).toBe(0);
  });

  it.each([
    { what: "keeps its id", isRenewed: false },
    { what: "gets a new id", isRenewed: true },
  ])(
    "stays as the title of the series when the exception, in the pass that settles it, $what",
    async ({ isRenewed }) => {
      const t = await copies.dayCopy("second");
      await t.move(AT_THREE);
      await t.edit(t.seriesId, { name: "Planning" });
      await t.pushToFirst(t.seriesId);
      await t.takeOver();
      if (isRenewed) t.renewDayId(AT_THREE);
      await t.pass();

      expect(await t.shown()).toEqual(["15:00 Planning"]);
      expect(await t.told()).toBe(0);
    },
  );

  it("stays as the title of the series when the member first changes the day of a source with an older title", async () => {
    const t = await copies.dayCopy("second");
    await t.edit(t.seriesId, { name: "Planning" });
    await t.pushToFirst(t.seriesId);
    await t.takeOver();
    await t.pass();
    expect(await t.shown()).toEqual(["09:00 Planning"]);

    await t.move(AT_THREE);

    expect(await t.shown()).toEqual(["15:00 Planning"]);
    expect(await t.told()).toBe(0);
  });

  it.each([
    { what: "stays as it is", isRenewed: false },
    { what: "gets a new id", isRenewed: true },
  ])("stays as a title no calendar of the source has when the settled exception $what", async ({ isRenewed }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(AT_THREE);
    await t.edit(id, { name: "Retro" });
    expect(await t.pushToFirst(id)).toBe("sent");
    await t.takeOver();
    await t.pass();
    expect(await t.shown()).toEqual(["15:00 Retro"]);
    if (isRenewed) t.renewDayId(AT_THREE);
    await t.pass();

    expect(await t.shown()).toEqual(["15:00 Retro"]);
    expect(await t.told()).toBe(0);
  });
});

describe("a day the space trashed, with the trash sent to the first source", () => {
  it.each([
    { what: "nothing", renewed: null },
    { what: "the series and the day", renewed: "series" },
    { what: "the day alone", renewed: "day" },
  ])("stays away when the provider gives $what new ids long after the takeover", async ({ renewed }) => {
    const t = await copies.dayCopy("viewer");
    await t.move(AT_THREE);
    const id = await t.open();
    await t.trash(id);
    expect(await t.pushToFirst(id)).toBe("sent");
    await t.takeOver();
    await t.pass();
    await t.pass();
    expect(await t.shown()).toEqual([]);
    if (renewed === "series") t.renewAllIds(AT_THREE);
    if (renewed === "day") t.renewDayId(AT_THREE);
    await t.pass();

    expect(await t.shown()).toEqual([]);
  });

  it.each([
    { when: "between two passes", isRace: false },
    { when: "between the two transactions of a pass", isRace: true },
  ])("stays away when its copy becomes the source $when", async ({ isRace }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(AT_THREE);
    await t.trash(id);
    expect(await t.pushToFirst(id)).toBe("sent");
    await t.move(AT_FOUR);
    // The version is left for the space, under the trashed item of the day.
    expect(await t.states()).toMatchObject([{ own: false, held: false }]);
    if (isRace) Object.assign(HOOKS, { anyKind: true, afterCreate: () => runDetachedAsSystem("test", t.takeOver) });
    else await t.takeOver();
    await t.pass();
    await t.pass();

    expect(HOOKS.afterCreate).toBeNull();
    expect(await t.shown()).toEqual([]);
  });
});

describe("a day that its series lost in the space", () => {
  it.each(
    (["second", "viewer"] as const).flatMap((follower) => [
      { follower, what: "is only settled", before: AT_THREE, settling: null, later: null, timeFrom: null },
      { follower, what: "changes in that pass", before: AT_THREE, settling: AT_FOUR, later: null, timeFrom: "16:00" },
      {
        follower,
        what: "changes after that pass",
        before: AT_THREE,
        settling: null,
        later: AT_FOUR,
        timeFrom: "16:00",
      },
      { follower, what: "is new in that pass", before: null, settling: AT_THREE, later: null, timeFrom: "15:00" },
      { follower, what: "is new after that pass", before: null, settling: null, later: AT_THREE, timeFrom: "15:00" },
    ]),
  )(
    "comes back with a new version of the source's exception alone: that of the $follower copy $what",
    async ({ follower, before, settling, later, timeFrom }) => {
      const t = await copies.dayCopy(follower);
      const { a } = t.world;
      const id = await t.open();
      if (before !== null) await t.move(before);
      a.fake.putEvent("work", weekly("weekly", { exceptionDates: [`${DAY}T09:00`] }, SHARED_UID));
      await worlds.pass(a);
      expect((await worlds.stored(id)).properties).toMatchObject({ cancelled: true });
      await t.takeOver();
      if (settling !== null) t.put(settling);
      await t.pass();
      if (later !== null) await t.move(later);
      await t.pass();

      const { properties } = await worlds.stored(id);
      expect({ isCancelled: properties.cancelled === true, timeFrom: properties.timeFrom }).toEqual({
        isCancelled: timeFrom === null,
        timeFrom: timeFrom ?? "09:00",
      });
    },
  );
});

describe("a settled day whose exception stays when the member's series loses the day", () => {
  it.each(
    (["the pass", "the push of a change of the series"] as const).flatMap((reader) => [
      { reader, what: "another time", day: AT_THREE, shown: "15:00 Weekly" },
      { reader, what: "only an alert", day: ALERT_ONLY, shown: "09:00 Weekly" },
    ]),
  )("stays in the space when $reader brings the series and the exception has $what", async ({ reader, day, shown }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(day);
    await t.takeOver();
    await t.pass();
    expect(await t.isUnsettled()).toBe(false);
    t.putSeries(WITHOUT_DAY);
    if (reader !== "the pass") {
      await t.edit(t.seriesId, { place: "Clinic" });
      expect(await t.push(t.seriesId)).toBe("merged");
    }
    await t.pass();
    await t.pass();

    expect((await worlds.stored(id)).properties).not.toMatchObject({ cancelled: true });
    expect(await t.shown()).toEqual([shown]);
    expect(t.atProvider()).not.toBeNull();
  });
});

describe("a title the space gave a day that the member then sets back in the source's calendar", () => {
  it.each([
    { what: "goes when it was sent to that calendar", sentTo: "copy", shown: "09:00 Weekly" },
    { what: "stays when it was never sent", sentTo: "none", shown: "09:00 Retro" },
    { what: "stays when it was sent to the former source's calendar only", sentTo: "first", shown: "09:00 Retro" },
    { what: "stays when its push after the takeover sent nothing", sentTo: "nothing", shown: "09:00 Retro" },
  ])("$what", async ({ sentTo, shown }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    if (sentTo !== "copy") await t.edit(id, { name: "Retro" });
    if (sentTo === "first") expect(await t.pushToFirst(id)).toBe("sent");
    await t.move(AT_THREE);
    await t.takeOver();
    await t.pass();
    if (sentTo === "nothing") expect(await t.push(id)).toBe("nothing");
    if (sentTo === "copy") {
      await t.edit(id, { name: "Retro" });
      expect(await t.settle(id)).toBe("sent");
      expect(t.atProvider()).toEqual({ name: "Retro", timeFrom: "15:00", place: "Room A" });
      await t.pass();
    } else {
      // A time that was left while the title waited is taken once no change keeps it out.
      expect(await t.shown()).toEqual([`${sentTo === "none" || sentTo === "nothing" ? "15:00" : "09:00"} Retro`]);
    }
    t.setBack();
    await t.pass();
    await t.pass();

    expect(await t.shown()).toEqual([shown]);
    expect(await t.told()).toBe(0);
  });

  it("stays when it was given while the Event had no source, before that calendar had a copy", async () => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID));
    a.fake.removeCalendar("work");
    await worlds.pass(a);
    await runQueuedPairingJobs(admin, pool, world.space);
    const id = (await worlds.openOccurrence(world, owner, seriesId, DAY)).item.id;
    await worlds.edit(world, owner, id, { name: "Retro" });
    const second = await worlds.secondAccount(a, "second");
    second.fake.putEvent("second", weekly("copy", {}, SHARED_UID));
    second.fake.putEvent("second", exceptionOf("copy", DAY, AT_THREE, SHARED_UID));
    await worlds.pass(second);
    await worlds.pass(second);
    expect(await copies.shownDay(world)).toEqual(["09:00 Retro"]);

    second.fake.deleteEvent("second", `copy-${DAY}`);
    await worlds.pass(second);

    expect(await copies.shownDay(world)).toEqual(["09:00 Retro"]);
    expect(await copies.toldOverwritten(world)).toBe(0);
  });

  it.each([
    { what: "in that calendar", moves: false, isSettled: false },
    { what: "in that calendar, after a pass had settled it", moves: false, isSettled: true },
    { what: "by a move to a third copy without the exception", moves: true, isSettled: false },
    { what: "by such a move, after a pass had settled it", moves: true, isSettled: true },
  ])("stays, without the member's time, when they set the day back $what", async ({ moves, isSettled }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(AT_THREE);
    await t.edit(id, { name: "Retro" });
    expect(await t.pushToFirst(id)).toBe("sent");
    await t.takeOver();
    if (isSettled) {
      await t.pass();
      expect(await t.shown()).toEqual(["15:00 Retro"]);
    }
    if (moves) {
      await t.thirdCopy(weekly("third", {}, SHARED_UID));
      t.holder.fake.deleteEvent("second", "copy");
    }
    t.setBack();
    await t.pass();

    expect(await t.shown()).toEqual(["09:00 Retro"]);
    expect(await t.told()).toBe(0);
  });
});

describe("a time that a calendar brought to a day, which the member then sets back before a pass settled it", () => {
  it.each([
    { what: "goes back when the member's own other calendar brought it", follower: "second", shown: "09:00 Weekly" },
    { what: "stays when another member's calendar brought it", follower: "viewer", shown: "15:00 Weekly" },
  ] as const)("$what", async ({ follower, shown }) => {
    const t = await copies.dayCopy(follower);
    const { a } = t.world;
    await t.open();
    await t.move(AT_THREE);
    a.fake.putEvent("work", exceptionOf("weekly", DAY, AT_THREE, SHARED_UID));
    await worlds.pass(a);
    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    await t.takeOver();
    t.setBack();
    await t.pass();

    expect(await t.shown()).toEqual([shown]);
    expect(await t.told()).toBe(0);
  });

  it.each([
    { what: "goes back when it is the member's time too", brought: AT_THREE, start: "15:00", shown: "09:00 Weekly" },
    { what: "stays when it is another time", brought: AT_ELEVEN, start: "11:00", shown: "11:00 Weekly" },
  ])(
    "from another member's calendar, the source between the member's two, $what",
    async ({ brought, start, shown }) => {
      const t = await copies.dayCopy("second", {
        beforeCopy: async ({ b }) => {
          b.fake.putEvent("work", weekly("theirs", {}, SHARED_UID));
          await worlds.pass(b);
        },
      });
      const { b } = t.world;
      await t.move(AT_THREE);
      await t.takeOver();
      expect(await sourcesOf(t.world, t.seriesId)).toEqual(["b work"]);
      b.fake.putEvent("work", exceptionOf("theirs", DAY, brought, SHARED_UID));
      await worlds.pass(b);
      expect(await t.shown()).toEqual([`${start} Weekly`]);
      b.fake.removeCalendar("work");
      await worlds.pass(b);
      await runQueuedPairingJobs(admin, pool, t.world.space);
      expect(await sourcesOf(t.world, t.seriesId)).toEqual(["a second"]);

      t.setBack();
      await t.pass();

      expect(await t.shown()).toEqual([shown]);
      expect(await t.told()).toBe(0);
    },
  );
});

/** The member and the calendar of the series' active source. */
const sourcesOf = async (world: BoundWorld, seriesId: string): Promise<string[]> =>
  (await worlds.bindings(world, seriesId))
    .filter(({ role, state }) => role === "sourceOfTruth" && state === "active")
    .map(({ who, calendar }) => `${who} ${calendar ?? "-"}`);

describe("a day whose id at a CalDAV server changes as its series moves", () => {
  const halfAfter = (time: string) => `${time.slice(0, 3)}30`;
  const local = (day: string, time: string) => `${day}T${time.replace(":", "")}00`;
  const times = (day: string, time: string) => [
    `DTSTART;TZID=Europe/Prague:${local(day, time)}`,
    `DTEND;TZID=Europe/Prague:${local(day, halfAfter(time))}`,
    "LOCATION:Room A",
  ];
  const seriesAt = (time: string, name = "Weekly") => [
    `SUMMARY:${name}`,
    ...times("20261202", time),
    "RRULE:FREQ=WEEKLY;BYDAY=WE",
  ];
  /** The exception of the day that a series at `start` has. */
  const dayAt = (start: string, time: string, name: string) => [
    `SUMMARY:${name}`,
    `RECURRENCE-ID;TZID=Europe/Prague:${local("20261209", start)}`,
    ...times("20261209", time),
  ];

  /** `a`'s copy of the space series in a CalDAV account; the source is in the calendar `work` of their first account. */
  async function calDavCopy() {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, { icalUid: CALDAV_SERIES_ID }));
    await worlds.openOccurrence(world, owner, seriesId, DAY);
    const { adapters, put, close } = await startCalDavSeries();
    closeServer = close;
    const accountId = await syncAccountCalendars(pool, a.tenantId, a.userId, { registry: () => adapters });
    const pass = async () => {
      const passed = await runInTenant(a.tenantId, () =>
        handleCalendarAccountSyncTask(pool, { accountItemId: accountId }, { adapters }),
      );
      expect(passed).toMatchObject({ kind: "applied" });
    };
    return {
      world,
      /** The member changes the series and its exceptions, and a pass reads them. */
      change: async (...events: string[][]) => {
        put(...events);
        await pass();
      },
      isUnsettled: async () => (await worlds.exceptionVersions(a)).some(({ dayBase }) => dayBase !== undefined),
      /** The space changes the series, which reaches the first calendar. */
      editSeries: async (properties: Record<string, unknown>) => {
        await worlds.edit(world, owner, seriesId, properties);
        expect((await worlds.push(world, a, seriesId)).kind).toBe("sent");
      },
      takeOver: async () => {
        a.fake.removeCalendar("work");
        await worlds.pass(a);
        await runQueuedPairingJobs(admin, pool, world.space);
        await pass();
      },
    };
  }

  it.each([
    { what: "before the member changed the day", inOnePass: false },
    { what: "with the changed day, in one pass", inOnePass: true },
  ])("brings its title and no time when the member's series moved $what", async ({ inOnePass }) => {
    const t = await calDavCopy();
    if (inOnePass) await t.change(seriesAt("09:00"), dayAt("09:00", "09:00", "Dentist"));
    else await t.change(seriesAt("10:00"));
    await t.change(seriesAt("10:00"), dayAt("10:00", "10:00", "Dentist"));
    expect(await t.isUnsettled()).toBe(true);
    await t.editSeries(AT_ELEVEN);
    await t.takeOver();

    expect(await copies.shownDay(t.world)).toEqual(["11:00 Dentist"]);
    expect(await copies.toldOverwritten(t.world)).toBe(0);
  });

  it.each([
    { what: "before the member changed the day", inOnePass: false },
    { what: "with the changed day, in one pass", inOnePass: true },
  ])("brings its time and no title when the member renamed and moved the series $what", async ({ inOnePass }) => {
    const t = await calDavCopy();
    if (inOnePass) await t.change(seriesAt("09:00"), dayAt("09:00", "15:00", "Weekly"));
    else await t.change(seriesAt("10:00", "Standup"));
    await t.change(seriesAt("10:00", "Standup"), dayAt("10:00", "15:00", "Standup"));
    expect(await t.isUnsettled()).toBe(true);
    await t.editSeries({ name: "Planning" });
    await t.takeOver();

    expect(await copies.shownDay(t.world)).toEqual(["15:00 Planning"]);
    expect(await copies.toldOverwritten(t.world)).toBe(0);
  });
});

describe("a day that waited for its merge in the member's own calendar when they shared the series and then left", () => {
  /** The member gave the day a place in the app, which was not sent yet, and a time at the provider. */
  async function sharedAndLeft() {
    const world = await worlds.newWorld();
    const { a, space } = world;
    a.fake.putEvent("work", weekly("weekly", {}, SHARED_UID));
    await worlds.pass(a);
    const seriesId = await syncedEventId(admin, a.tenantId, "weekly");
    const edit = async (itemId: string, propertiesPatch: Record<string, unknown>) => {
      const events = await worlds.inTenant(a.tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
      if (events === null) throw new Error("The member has no Events database");
      const change = { databaseId: events.id, itemId, propertiesPatch };
      await runInTenant(a.tenantId, () =>
        createChokePoint(pool).updateItem(change, a.userId, a.userId, { writerKind: "user" }),
      );
    };
    const { item } = await runInTenant(a.tenantId, () =>
      createMaterializeEventOccurrenceRouteHandler(pool)({
        params: { seriesId, date: DAY },
        identity: { user: { id: a.userId } },
      }),
    );
    await edit(item.id, { place: "Room B" });
    a.fake.putEvent("work", exceptionOf("weekly", DAY, AT_THREE, SHARED_UID));
    await worlds.pass(a);
    await worlds.attach(world, a, seriesId);
    expect(await worlds.exceptionVersions(a)).toMatchObject([{ awaitsMerge: true, fields: { timeFrom: "09:00" } }]);
    await runAsSystem("test", () => leaveSpace(pool, space, a.userId));
    await worlds.pass(a);
    return { a, edit, days: () => worlds.personalDays(a, "2026-12-08", "2026-12-10") };
  }

  it.each([
    { when: "in the first pass", isListedAgain: false },
    { when: "and is there when the provider lists everything again", isListedAgain: true },
  ])("comes back to them at their own time $when", async ({ isListedAgain }) => {
    const { a, days } = await sharedAndLeft();
    if (isListedAgain) {
      await worlds.forgetCursors(a);
      await worlds.pass(a);
    }

    expect(await days()).toEqual([`${DAY} 15:00`]);
  });

  it("keeps their time here and at the provider when they give the day a title next", async () => {
    const { a, edit, days } = await sharedAndLeft();
    const eventItemId = await syncedEventId(admin, a.tenantId, `weekly-${DAY}`);
    await edit(eventItemId, { name: "Mine" });
    await runInTenant(a.tenantId, () =>
      handleCalendarEventPushTask(pool, { eventItemId }, { adapters: a.fake.registry() }),
    );

    expect(a.fake.event("work", `weekly-${DAY}`).fields).toMatchObject({ name: "Mine", timeFrom: "15:00" });
    expect(await days()).toEqual([`${DAY} 15:00`]);
  });
});

it.each([
  { what: "goes through", stops: false },
  { what: "stops once it has left the series to a merge", stops: true },
])(
  "a day the member took off with a move whose new time a rule refuses is cancelled when the pass $what",
  async ({ stops }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID), {
      others: [exceptionOf("weekly", DAY)],
    });
    const [day] = await worlds.occurrencesOf(seriesId);
    if (day === undefined) throw new Error("The series has no item of the day");
    const refused = { timeFrom: "17:00", timeTo: "16:00" };
    a.fake.putEvent("other", weekly("moved", { ...refused, exceptionDates: [`${DAY}T17:00`] }, SHARED_UID));
    a.fake.deleteEvent("work", `weekly-${DAY}`);
    a.fake.deleteEvent("work", "weekly");
    if (stops) {
      HOOKS.stopBeforeRepeat = true;
      await expect(worlds.pass(a)).rejects.toThrow("The pass stopped");
    }
    await worlds.pass(a);
    await worlds.pass(a);

    expect(HOOKS.hasLeftVersion).toBe(true);
    expect(await sourcesOf(world, seriesId)).toEqual(["a other"]);
    expect((await worlds.stored(day.id)).properties).toMatchObject({ cancelled: true });
  },
);
