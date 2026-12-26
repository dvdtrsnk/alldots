import "../domainWriteHooks.js";
import { runQueuedPairingJobs } from "../testSupport/accountCalendarFixture.js";
import type { Pool } from "pg";
import { runDetachedAsSystem, runAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { BoundChange } from "../calendar/sync/boundEventSync.js";
import { handleCalendarAccountCleanupTask } from "../calendar/sync/calendarAccountCleanupJob.js";
import { forgetBoundDayBases } from "../calendar/sync/calendarSyncStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { removeMailbox } from "../mail/mailboxRemoval.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { changeSpaceMemberRole, leaveSpace } from "../tenancy/spaceMembers.js";
import { hiddenEvent } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A day that a member changed in their second copy of a space series, beside the one that is its source of truth, while
// the space had an item of the day with only what the series gives it. The space does not get the change, and gets it when
// the second copy becomes the source, whatever made it so. A change of the day in the space never writes over it unseen.

interface Hooks {
  /** Before the space transaction of the first change of the series. */
  beforeSeries: (() => Promise<void>) | null;
  /** Between the space transaction of a provider's version and the member's. */
  afterUpdate: (() => void) | null;
  /** The same for a deleted exception. */
  afterCancel: (() => void) | null;
  /** Before a push writes the space as the source, once it has stored what it sent. */
  beforeMark: (() => void) | null;
}
const HOOKS = vi.hoisted((): Hooks => ({ beforeSeries: null, afterUpdate: null, afterCancel: null, beforeMark: null }));
vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  return {
    ...original,
    writeAsSource: async (...args: Parameters<typeof original.writeAsSource>) => {
      const { beforeMark } = HOOKS;
      HOOKS.beforeMark = null;
      beforeMark?.();
      return original.writeAsSource(...args);
    },
    applyBoundChangeInSpace: async (...args: Parameters<typeof original.applyBoundChangeInSpace>) => {
      const change: BoundChange = args[1];
      const { beforeSeries } = HOOKS;
      if (beforeSeries !== null && change.kind === "update" && change.event.fields.recurrenceId === null) {
        HOOKS.beforeSeries = null;
        await beforeSeries();
      }
      const outcome = await original.applyBoundChangeInSpace(...args);
      const hook = change.kind === "update" ? "afterUpdate" : change.kind === "cancel" ? "afterCancel" : null;
      const after = hook === null ? null : HOOKS[hook];
      if (hook !== null && after !== null) {
        HOOKS[hook] = null;
        after();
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
  Object.assign(HOOKS, { beforeSeries: null, afterUpdate: null, afterCancel: null, beforeMark: null });
});
afterAll(async () => {
  await pool.end();
});

const countRow = z.object({ n: z.number() });

/**
 * `a` shares the series from the calendar `work` of their first account and has a copy of it, with its UID, in their
 * second one; the space's owner opened the day. `day` is what the member had changed of the day before the copy was
 * paired, and `series` what that copy has of the series. With `others`, member `b` had a copy before that one.
 */
async function secondCopy({
  day,
  others = false,
  series = {},
}: { day?: Fields; others?: boolean; series?: Fields } = {}) {
  const world = await worlds.newWorld();
  const { a, b, owner, space } = world;
  await worlds.writeThrough(world, a, true);
  const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, OWN));
  if (others) {
    b.fake.putEvent("work", weekly("theirs", {}, OWN));
    await worlds.pass(b);
  }
  const itemId = (await worlds.openOccurrence(world, owner, seriesId, DAY)).item.id;
  const second = await worlds.secondAccount(a, "second");
  const { fake } = second;
  const put = (fields: Fields, extra: Parameters<typeof exceptionOf>[3] = {}) =>
    fake.putEvent("second", exceptionOf("copy", DAY, { ...AT_THREE, ...fields }, { ...OWN, ...extra }));
  fake.putEvent("second", weekly("copy", series, OWN));
  if (day !== undefined) put(day);
  await worlds.pass(second);
  const pass = () => worlds.pass(second);
  const push = (id: string = itemId) => worlds.push(world, second, id);
  const setRole = async (role: "viewer" | "editor") => {
    await runAsSystem("test", () =>
      changeSpaceMemberRole(pool, { spaceId: space, actorUserId: owner.userId, memberUserId: a.userId, role }),
    );
    await runQueuedPairingJobs(admin, pool, space);
  };
  const loseCalendar = async (person: Person) => {
    person.fake.removeCalendar("work");
    await worlds.pass(person);
    await runQueuedPairingJobs(admin, pool, space);
  };
  return {
    world,
    seriesId,
    itemId,
    second,
    put,
    pass,
    push,
    setRole,
    loseCalendar,
    /** The member changes the day in their second calendar, to 15:00 unless `fields` say otherwise, and a pass reads it. */
    move: async (fields: Fields = {}) => {
      put(fields);
      await pass();
    },
    /** The second copy becomes the source without a comparison of the two; no pass has read it as the source yet. */
    takeOver: () => loseCalendar(a),
    edit: (id: string, properties: Record<string, unknown>) => worlds.edit(world, owner, id, properties),
    trash: (id: string) => worlds.trash(world, owner, id),
    restore: (id: string) => worlds.restore(world, owner, id),
    /** Pushes the day and passes by turns until the push neither waits nor was superseded. */
    settle: async (): Promise<string[]> => {
      const kinds: string[] = [];
      for (;;) {
        const { kind } = await push();
        kinds.push(kind);
        if (kinds.length === 8 || (kind !== "waiting" && kind !== "superseded")) return kinds;
        await pass();
      }
    },
    item: async () => (await worlds.stored(itemId)).properties,
    /** The state of the day in the second calendar; `null` without one. */
    state: async () => {
      const index = (await worlds.exceptionStates(a)).findIndex(({ remoteId }) => remoteId.endsWith(DAY));
      const [state, snapshot] = [(await worlds.exceptionStates(a))[index], (await worlds.exceptionVersions(a))[index]];
      if (state === undefined || snapshot === undefined) return null;
      const { spaceEventId, own, held } = state;
      return { spaceEventId, own, held, marked: !own && snapshot.dayBase !== undefined };
    },
    /** What the second calendar has of the day; `null` without an exception of it. */
    atProvider: () => {
      const found = fake.events("second").find(({ fields }) => fields.recurrenceId?.startsWith(DAY) === true)?.fields;
      if (found === undefined) return null;
      const { name, timeFrom, place } = found;
      return { name, timeFrom, place };
    },
    /** The day as `person` sees it in the space's calendar. */
    shown: async (person: Person = owner) =>
      (await worlds.timeline(world, person, DAY, DAY)).map(
        ({ title, timeFrom }) => `${timeFrom ?? "-"} ${title ?? "-"}`,
      ),
    told: async () => {
      const { rows } = await admin.query(
        "SELECT count(*)::int AS n FROM notifications WHERE tenant_id = ANY($1) AND kind = 'calendar_change_overwritten'",
        [[owner.tenantId, a.tenantId, b.tenantId]],
      );
      return countRow.parse(rows[0]).n;
    },
  };
}
type SecondCopy = Awaited<ReturnType<typeof secondCopy>>;

const cleanUp = (person: Person) =>
  runInTenant(person.tenantId, () => handleCalendarAccountCleanupTask(pool, { accountItemId: person.accountId }));

const switchCalendarsOff = async ({ tenantId, userId, accountId }: Person) => {
  const mailboxes = await worlds.inTenant(tenantId, (client) => getDatabaseByModuleId(client, "mailboxes"));
  if (mailboxes === null) throw new Error("The tenant has no Mailboxes database");
  await runInTenant(tenantId, () =>
    createChokePoint(pool).updateItem(
      { databaseId: mailboxes.id, itemId: accountId, propertiesPatch: { calendarsEnabled: false } },
      userId,
      userId,
      { writerKind: "user" },
    ),
  );
};

/** The ways the first copy stops being the source without a comparison of the days of the two. */
const WAYS: ReadonlyArray<{ way: string; others?: true; lose: (t: SecondCopy) => Promise<void> }> = [
  { way: "its calendar goes away at the provider", lose: (t) => t.takeOver() },
  {
    way: "the calendars of its account are switched off",
    lose: async ({ world: { a } }) => {
      await switchCalendarsOff(a);
      await cleanUp(a);
    },
  },
  {
    way: "its account is removed",
    lose: async ({ world: { a } }) => {
      await runInTenant(a.tenantId, () =>
        removeMailbox(pool, a.accountId, { queueAffinity: createActionQueueAffinity() }),
      );
      await cleanUp(a);
    },
  },
  {
    way: "the member deletes it after it got a newer version than at the pairing",
    lose: async ({ world: { a } }) => {
      a.fake.putEvent("work", weekly("weekly", {}, OWN));
      await worlds.pass(a);
      a.fake.deleteEvent("work", "weekly");
      await worlds.pass(a);
    },
  },
  {
    way: "the member becomes a viewer and an editor again",
    lose: async (t) => {
      await t.setRole("viewer");
      await t.setRole("editor");
    },
  },
  {
    way: "another member's copy was the source in between",
    others: true,
    lose: async (t) => {
      await t.takeOver();
      expect(await worlds.bindings(t.world, t.seriesId)).toContainEqual(
        expect.objectContaining({ who: "b", role: "sourceOfTruth", state: "active" }),
      );
      await t.loseCalendar(t.world.b);
    },
  },
];

describe("a day changed in a second copy that becomes the source without a comparison of the two", () => {
  describe.each(WAYS)("$way", ({ others = false, lose }) => {
    it.each([{ when: "after" }, { when: "before" }])(
      "comes to the space in the next pass, changed $when a pass paired the copy, and goes out with a new title",
      async ({ when }) => {
        const t = await secondCopy({ others, ...(when === "before" ? { day: {} } : {}) });
        if (when === "after") await t.move();
        expect(await t.state()).toEqual({ spaceEventId: t.itemId, own: false, held: false, marked: true });
        expect(await t.shown()).toEqual(["09:00 Weekly"]);

        await lose(t);
        await runQueuedPairingJobs(admin, pool, t.world.space);
        expect(await t.shown()).toEqual(["09:00 Weekly"]);
        expect((await t.state())?.marked).toBe(true);
        await t.pass();

        expect(await t.shown()).toEqual(["15:00 Weekly"]);
        expect(await t.state()).toEqual({ spaceEventId: t.itemId, own: false, held: false, marked: false });
        await t.edit(t.itemId, { name: "Retro" });
        expect((await t.settle()).at(-1)).toBe("sent");
        expect(t.atProvider()).toEqual({ name: "Retro", timeFrom: "15:00", place: "Room A" });
        expect(await t.shown()).toEqual(["15:00 Retro"]);
        expect(await t.told()).toBe(0);
      },
    );
  });

  it("brings what a pass had brought before, and what the member changed before that", async () => {
    const t = await secondCopy();
    await t.move();
    await t.move({ place: "Clinic" });
    expect(await t.item()).toMatchObject({ timeFrom: "09:00", place: "Clinic" });

    await t.takeOver();
    await t.pass();

    expect(await t.item()).toMatchObject({ timeFrom: "15:00", place: "Clinic" });
  });

  it("does not bring again what the space took back after a pass had brought it", async () => {
    const t = await secondCopy();
    await t.move();
    await t.move({ place: "Clinic" });
    await t.edit(t.itemId, { place: "Room A" });
    // The first calendar never had the other place.
    expect((await worlds.push(t.world, t.world.a, t.itemId)).kind).toBe("nothing");

    await t.takeOver();
    await t.pass();

    expect(await t.item()).toMatchObject({ timeFrom: "15:00", place: "Room A" });
  });

  it.each([
    { kept: "keeps", place: "Clinic" },
    { kept: "took back", place: "Room A" },
  ])("comes when the exception alone got a new id, with a place the space $kept", async ({ place }) => {
    const t = await secondCopy();
    await t.move();
    await t.move({ place: "Clinic" });
    await t.edit(t.itemId, { place });
    await worlds.push(t.world, t.world.a, t.itemId);
    const { fake } = t.second;
    fake.deleteEvent("second", `copy-${DAY}`);
    fake.putEvent("second", {
      ...exceptionOf("copy", DAY, { ...AT_THREE, place: "Clinic" }, OWN),
      remoteId: `copy-again-${DAY}`,
    });
    await t.pass();
    expect((await t.state())?.marked).toBe(true);

    await t.takeOver();
    await t.pass();

    expect(await t.item()).toMatchObject({ timeFrom: "15:00", place });
  });

  it("comes although its copy lost the day and becomes the source while a pass of it runs", async () => {
    const t = await secondCopy();
    await t.move();
    t.second.fake.putEvent("second", weekly("copy", { recurrenceRule: "FREQ=WEEKLY;UNTIL=20261202T080000Z" }, OWN));
    HOOKS.beforeSeries = () => runDetachedAsSystem("test", () => t.takeOver());
    await t.pass();
    expect(HOOKS.beforeSeries).toBeNull();
    await t.pass();

    expect(await t.shown()).toEqual(["15:00 Weekly"]);
  });

  it.each([
    { reader: "the pass", push: false },
    { reader: "the push of a change of the series", push: true },
  ])("comes although $reader finds the day out of the member's rule, with its exception kept", async ({ push }) => {
    const t = await secondCopy();
    await t.move();
    await t.takeOver();
    t.second.fake.putEvent("second", weekly("copy", { recurrenceRule: "FREQ=WEEKLY;UNTIL=20261202T080000Z" }, OWN));
    if (push) {
      await t.edit(t.seriesId, { place: "Clinic" });
      expect((await t.push(t.seriesId)).kind).toBe("merged");
    }
    await t.pass();

    expect(await t.shown()).toEqual(["15:00 Weekly"]);
  });

  it("comes from a third copy that joined before the day of the second was settled", async () => {
    const t = await secondCopy();
    const { a } = t.world;
    await t.move();
    await t.takeOver();
    const third = await worlds.secondAccount(a, "third");
    third.fake.putEvent("third", weekly("third", {}, OWN));
    third.fake.putEvent("third", exceptionOf("third", DAY, AT_THREE, OWN));
    await worlds.pass(third);
    t.second.fake.removeCalendar("second");
    await t.pass();
    await runQueuedPairingJobs(admin, pool, t.world.space);
    expect(await t.shown()).toEqual(["09:00 Weekly"]);

    await worlds.pass(third);

    expect(await t.shown()).toEqual(["15:00 Weekly"]);
  });

  it.each([
    {
      what: "an end that follows from the start",
      fields: { timeFrom: "15:00", timeTo: null },
      shown: "15:00 Planning",
    },
    { what: "no zone of its own", fields: { ...AT_THREE, timeZone: null }, shown: "15:00 Planning" },
    { what: "another zone", fields: { ...AT_THREE, timeZone: "Europe/London" }, shown: "16:00 Planning" },
    {
      what: "the time of its series without a zone",
      fields: { timeFrom: "09:00", timeTo: "09:30", timeZone: null, place: "Clinic" },
      shown: "09:00 Planning",
    },
  ])("comes at its time when the exception has $what", async ({ fields, shown }) => {
    const t = await secondCopy();
    await t.move(fields);
    await t.edit(t.seriesId, { name: "Planning" });
    await t.takeOver();
    await t.pass();

    expect(await t.shown()).toEqual([shown]);
    const settled = await worlds.stored(t.itemId);
    await t.pass();
    expect(await worlds.stored(t.itemId)).toEqual(settled);
  });

  it("is held back when its copy may not write any more and the member changes it again", async () => {
    const t = await secondCopy();
    await t.move();
    await t.setRole("viewer");
    await t.move({ timeFrom: "16:00", timeTo: "16:30" });

    expect(await t.state()).toEqual({ spaceEventId: t.seriesId, own: true, held: true, marked: false });
    await t.setRole("editor");
    await t.pass();
    expect(await t.shown()).toEqual(["16:00 Weekly"]);
  });

  it("is settled in the stored version when the provider answers with an older one", async () => {
    const t = await secondCopy();
    t.put({}, { sequence: 4 });
    await t.pass();
    await t.takeOver();
    t.put({ timeFrom: "16:00", timeTo: "16:30" }, { sequence: 3 });
    await t.pass();

    expect(await t.shown()).toEqual(["15:00 Weekly"]);
  });

  it.each([
    { what: "the time", day: {}, shown: "15:00 Planning", isException: true },
    {
      what: "nothing the space knows",
      day: { timeFrom: "09:00", timeTo: "09:30", alertMinutes: 25 },
      shown: "09:00 Planning",
      isException: false,
    },
  ])("keeps the title the space gave the series when the member changed $what", async ({ day, shown, isException }) => {
    const t = await secondCopy();
    await t.move(day);
    await t.edit(t.seriesId, { name: "Planning" });

    await t.takeOver();
    await t.pass();

    expect(await t.shown()).toEqual([shown]);
    expect((await t.item()).occurrenceDate ?? null).toBe(isException ? null : DAY);
    expect((await t.state())?.marked).toBe(false);
  });

  it.each([
    { what: "time", edit: { timeFrom: "11:00", timeTo: "11:30" }, shown: "11:00 Weekly" },
    { what: "title", edit: { name: "Retro" }, shown: "15:00 Retro" },
  ])("keeps the $what that the space gave the day itself", async ({ edit, shown }) => {
    const t = await secondCopy();
    await t.move();
    await t.edit(t.itemId, edit);
    expect((await worlds.push(t.world, t.world.a, t.itemId)).kind).toBe("sent");

    await t.takeOver();
    await t.pass();
    await t.pass();

    expect(await t.shown()).toEqual([shown]);
  });

  it("comes although the day met a waiting push when the member moved it, and first differed only in an alert", async () => {
    const t = await secondCopy();
    await t.move({ timeFrom: "09:00", timeTo: "09:30", alertMinutes: 25 });
    await t.edit(t.seriesId, { name: "Planning" });
    await t.move({ alertMinutes: 25 });
    expect(await t.shown()).toEqual(["09:00 Planning"]);

    await t.takeOver();
    await t.pass();

    expect(await t.shown()).toEqual(["15:00 Planning"]);
  });

  it("comes after the provider gave the whole series new ids while the copy followed", async () => {
    const t = await secondCopy();
    await t.move();
    const { fake } = t.second;
    fake.deleteEvent("second", `copy-${DAY}`);
    fake.deleteEvent("second", "copy");
    fake.putEvent("second", weekly("again", {}, OWN));
    fake.putEvent("second", exceptionOf("again", DAY, AT_THREE, OWN));
    await t.pass();
    expect(await t.state()).toEqual({ spaceEventId: t.itemId, own: false, held: false, marked: true });
    expect(await t.shown()).toEqual(["09:00 Weekly"]);

    await t.takeOver();
    await t.pass();

    expect(await t.shown()).toEqual(["15:00 Weekly"]);
  });

  it("is settled in the version the provider sends in that pass", async () => {
    const t = await secondCopy();
    await t.move();
    await t.edit(t.seriesId, { name: "Planning" });
    await t.takeOver();
    await t.move({ place: "Clinic", timeFrom: "16:00", timeTo: "16:30" });

    expect(await t.item()).toMatchObject({ name: "Planning", place: "Clinic", timeFrom: "16:00" });
  });

  it("brings no title that nobody had seen, nor one first seen when the space has another", async () => {
    const t = await secondCopy();
    const { fake } = t.second;
    fake.putEvent("second", hiddenEvent(exceptionOf("copy", DAY, AT_THREE, OWN)));
    await t.pass();
    await t.edit(t.seriesId, { name: "Planning" });
    await t.takeOver();
    await t.move({ name: "Doctor" });

    expect(await t.shown()).toEqual(["15:00 Planning"]);
  });

  it("brings the member's description and link once the copy is the source of a series that shares them", async () => {
    const t = await secondCopy();
    await t.move({ description: "My notes", url: "https://notes.example" });
    expect(await t.item()).not.toHaveProperty("description");
    await t.takeOver();
    await t.pass();

    expect(await t.item()).toMatchObject({ timeFrom: "15:00", description: "My notes", url: "https://notes.example" });
  });
});

describe("the day after the pass that settled it", () => {
  async function settled() {
    const t = await secondCopy();
    await t.move();
    await t.edit(t.seriesId, { name: "Planning" });
    await t.takeOver();
    await t.pass();
    expect(await t.shown()).toEqual(["15:00 Planning"]);
    return t;
  }

  it("takes only what the provider changes, and goes back to its series with the member's exception", async () => {
    const t = await settled();
    await t.move({ place: "Clinic" });
    expect(await t.item()).toMatchObject({ name: "Planning", place: "Clinic", timeFrom: "15:00" });

    t.second.fake.deleteEvent("second", `copy-${DAY}`);
    await t.pass();

    expect(await t.shown()).toEqual(["09:00 Planning"]);
    expect(await t.item()).toMatchObject({ place: "Room A" });
  });

  it("is not taken again when somebody sets its time back in the space", async () => {
    const t = await settled();
    await t.edit(t.itemId, { timeFrom: "09:00", timeTo: "09:30" });
    await t.pass();
    expect((await t.settle()).at(-1)).toBe("sent");
    await t.pass();
    await t.pass();

    expect(await t.shown()).toEqual(["09:00 Planning"]);
    expect(t.atProvider()).toEqual({ name: "Planning", timeFrom: "09:00", place: "Room A" });
  });
});

/** The first copy, the source, takes the day off its series, which cancels the item. */
async function cancelInSpace(t: SecondCopy): Promise<void> {
  const { a } = t.world;
  a.fake.putEvent("work", weekly("weekly", { exceptionDates: [`${DAY}T09:00`] }, OWN));
  await worlds.pass(a);
  expect(await t.item()).toMatchObject({ cancelled: true });
}

/** The member takes the day off their second calendar. */
function takeOff({ second: { fake } }: SecondCopy): void {
  fake.putEvent("second", weekly("copy", { exceptionDates: [`${DAY}T09:00`] }, OWN));
  fake.deleteEvent("second", `copy-${DAY}`);
}

describe("a change in the space between the takeover and the pass that settles the day", () => {
  async function takenOver() {
    const t = await secondCopy();
    await t.move();
    await t.takeOver();
    return t;
  }

  it.each([
    { what: "the title", edit: { name: "Retro" }, told: 0 },
    { what: "the title and the time", edit: { name: "Retro", timeFrom: "11:00", timeTo: "11:30" }, told: 1 },
  ])("waits and is merged with the member's time when it is of $what", async ({ edit, told }) => {
    const t = await takenOver();
    await t.edit(t.itemId, edit);

    expect(await t.push()).toEqual({ kind: "waiting", code: "seriesChanged" });
    expect(t.atProvider()).toEqual({ name: "Weekly", timeFrom: "15:00", place: "Room A" });
    await t.pass();
    expect((await t.settle()).at(-1)).toBe("merged");
    await t.pass();

    expect(t.atProvider()).toEqual({ name: "Retro", timeFrom: "15:00", place: "Room A" });
    expect(await t.shown()).toEqual(["15:00 Retro"]);
    expect(await t.told()).toBe(told);
  });

  it("keeps its time when the member's exception only names the end that its series leaves out", async () => {
    const t = await secondCopy({ series: { timeTo: null } });
    await t.move({ timeFrom: "09:00", timeTo: "10:00", place: "Clinic" });
    await t.takeOver();
    await t.edit(t.itemId, { timeFrom: "11:00", timeTo: "11:30" });
    await t.pass();
    expect((await t.settle()).at(-1)).toBe("merged");

    expect(t.atProvider()).toEqual({ name: "Weekly", timeFrom: "11:00", place: "Clinic" });
    expect(await t.told()).toBe(0);
  });

  it("takes the day off the second calendar when it is a trash", async () => {
    const t = await takenOver();
    await t.trash(t.itemId);

    expect(await t.push()).toEqual({ kind: "waiting", code: "seriesChanged" });
    await t.pass();
    expect(await t.push()).toEqual({ kind: "sent", operation: "delete" });
    await t.pass();

    expect(t.atProvider()).toBeNull();
    expect(await worlds.occurrencesOf(t.seriesId)).toEqual([]);
    expect(await t.state()).toBeNull();
  });

  it("is merged when it is a trash that is undone after the pass", async () => {
    const t = await takenOver();
    await t.trash(t.itemId);
    await t.pass();
    await t.restore(t.itemId);
    await t.edit(t.itemId, { name: "Retro" });

    expect((await t.settle()).at(-1)).toBe("merged");
    await t.pass();

    expect(t.atProvider()).toEqual({ name: "Retro", timeFrom: "15:00", place: "Room A" });
    expect(await t.shown()).toEqual(["15:00 Retro"]);
  });

  it("does not keep the day out when it is one of the series and reached the second calendar", async () => {
    const t = await takenOver();
    await t.edit(t.seriesId, { name: "Planning", timeFrom: "10:00", timeTo: "10:30" });
    expect((await t.push(t.seriesId)).kind).toBe("sent");

    await t.pass();
    expect(await t.shown()).toEqual(["15:00 Planning"]);
    expect((await t.settle()).at(-1)).toBe("sent");

    expect(t.atProvider()).toEqual({ name: "Planning", timeFrom: "15:00", place: "Room A" });
    expect(await t.told()).toBe(0);
  });

  it("is sent as one of a plain day when the member set the day back", async () => {
    const t = await takenOver();
    await t.edit(t.itemId, { name: "Retro" });
    t.second.fake.deleteEvent("second", `copy-${DAY}`);
    await t.pass();
    expect(await t.state()).toBeNull();

    expect((await t.settle()).at(-1)).toBe("sent");
    expect(t.atProvider()).toEqual({ name: "Retro", timeFrom: "09:00", place: "Room A" });
    expect(await t.told()).toBe(0);
  });

  it("is brought back when it is a restore of the day and the member took the day off", async () => {
    const t = await takenOver();
    await t.trash(t.itemId);
    await t.restore(t.itemId);
    takeOff(t);
    await t.pass();
    expect(await t.item()).not.toMatchObject({ cancelled: true });

    expect((await t.settle()).at(-1)).toBe("sent");
    expect(t.atProvider()).toMatchObject({ timeFrom: "09:00" });
  });

  it.each([{ when: "before" }, { when: "after" }])(
    "is lost and told, and the member's day stays, when the space had cancelled the day and it is made $when the pass",
    async ({ when }) => {
      const t = await secondCopy();
      await t.move();
      await cancelInSpace(t);
      await t.takeOver();
      if (when === "before") await t.edit(t.itemId, { name: "Retro" });
      await t.pass();
      if (when === "after") await t.edit(t.itemId, { name: "Retro" });
      await t.settle();
      await t.pass();

      expect(await t.item()).toMatchObject({ cancelled: true });
      expect((await t.state())?.marked).toBe(false);
      expect(t.atProvider()).toMatchObject({ name: "Weekly", timeFrom: "15:00" });
      expect(await t.told()).toBe(1);
    },
  );

  it.each([{ when: "before" }, { when: "after" }])(
    "is nobody's loss when only the series of a cancelled day changed $when the pass",
    async ({ when }) => {
      const t = await secondCopy();
      await t.move();
      await cancelInSpace(t);
      await t.takeOver();
      if (when === "after") await t.pass();
      await t.edit(t.seriesId, { name: "Planning" });
      expect(await worlds.pushes(t.world)).toContainEqual({ event_item_id: t.itemId, status: "pending" });
      if (when === "before") await t.pass();
      await t.settle();

      expect(await t.item()).toMatchObject({ name: "Planning", cancelled: true });
      expect(t.atProvider()).toMatchObject({ name: "Weekly", timeFrom: "15:00" });
      expect(await t.told()).toBe(0);
    },
  );

  it.each([
    { when: "before", edit: {}, told: 0 },
    { when: "after", edit: {}, told: 0 },
    { when: "after", edit: { name: "Retro" }, told: 0 },
    { when: "after", edit: { timeFrom: "11:00", timeTo: "11:30" }, told: 1 },
  ])(
    "brings the member's day back when it restores, $when the pass, a day the space had cancelled, with $edit",
    async ({ when, edit, told }) => {
      const t = await secondCopy();
      await t.move();
      await cancelInSpace(t);
      await t.takeOver();
      if (when === "after") await t.pass();
      await t.trash(t.itemId);
      await t.restore(t.itemId);
      if (Object.keys(edit).length > 0) await t.edit(t.itemId, edit);
      if (when === "before") await t.pass();
      await t.settle();
      await t.pass();

      const name = edit.name ?? "Weekly";
      expect(await t.shown()).toEqual([`15:00 ${name}`]);
      expect(t.atProvider()).toEqual({ name, timeFrom: "15:00", place: "Room A" });
      expect(await t.told()).toBe(told);
    },
  );

  it("is brought back when it restores a day the space had cancelled and the member set the day back since", async () => {
    const t = await secondCopy();
    await t.move();
    await cancelInSpace(t);
    await t.takeOver();
    await t.pass();
    await t.trash(t.itemId);
    await t.restore(t.itemId);
    t.second.fake.deleteEvent("second", `copy-${DAY}`);
    await t.settle();
    await t.pass();

    expect(await t.item()).not.toMatchObject({ cancelled: true });
    expect(t.atProvider()).toMatchObject({ name: "Weekly", timeFrom: "09:00" });
    expect(await t.told()).toBe(0);
  });

  it.each([
    { what: "another title", titles: ["Planning", "Retro"] },
    { what: "the title of the series again", titles: ["Retro", "Weekly"] },
    {
      what: "the title of the series again, and so did a push of another title before,",
      titles: ["Planning", "Retro", "Weekly"],
    },
  ])(
    "reaches the calendar when a push of the restored day stopped once it had sent it and it is given $what",
    async ({ titles }) => {
      const t = await secondCopy();
      const { fake } = t.second;
      await t.move();
      await cancelInSpace(t);
      await t.takeOver();
      await t.pass();
      await t.trash(t.itemId);
      await t.restore(t.itemId);
      fake.deleteEvent("second", `copy-${DAY}`);
      const last = titles.at(-1);
      for (const name of titles.slice(0, -1)) {
        await t.edit(t.itemId, { name });
        HOOKS.beforeMark = () => {
          throw new Error("stopped");
        };
        await expect(t.settle()).rejects.toThrow("stopped");
        expect(await t.item()).toMatchObject({ cancelled: true });
        expect(t.atProvider()).toMatchObject({ name });
        // The provider lists what the push sent with a value of its own.
        const sent = fake.events("second").find(({ fields }) => fields.recurrenceId !== null);
        if (sent === undefined) throw new Error("The provider has no exception");
        fake.putEvent("second", { ...sent, sequence: 1 });
        await t.pass();
      }

      await t.edit(t.itemId, { name: last });
      await t.settle();
      await t.pass();

      expect(await t.shown()).toEqual([`09:00 ${last}`]);
      expect(t.atProvider()).toMatchObject({ name: last, timeFrom: "09:00" });
      expect(await t.told()).toBe(0);
    },
  );

  it("is nobody's loss when only the series changed and the member took the day off", async () => {
    const t = await takenOver();
    await t.edit(t.seriesId, { name: "Planning" });
    takeOff(t);
    HOOKS.afterCancel = () => {
      throw new Error("stopped");
    };
    await expect(t.pass()).rejects.toThrow("stopped");
    expect(await t.item()).toMatchObject({ cancelled: true });
    await t.settle();
    await t.pass();

    expect(await t.state()).toBeNull();
    expect(await t.told()).toBe(0);
  });

  it("is lost and told when the member took the day off", async () => {
    const t = await takenOver();
    await t.edit(t.itemId, { name: "Retro" });
    takeOff(t);
    await t.pass();
    await t.settle();

    expect(await t.item()).toMatchObject({ cancelled: true });
    expect(t.atProvider()).toBeNull();
    expect(await t.told()).toBe(1);
  });
});

it("merges a waiting change of a cancelled day with the exception that brings the day back", async () => {
  const t = await secondCopy();
  const { a } = t.world;
  await cancelInSpace(t);
  await t.edit(t.itemId, { name: "Retro" });
  a.fake.putEvent("work", weekly("weekly", {}, OWN));
  a.fake.putEvent("work", exceptionOf("weekly", DAY, AT_THREE, OWN));
  await worlds.pass(a);
  expect((await worlds.push(t.world, a, t.itemId)).kind).toBe("merged");
  await worlds.pass(a);

  expect(await t.shown()).toEqual(["15:00 Retro"]);
  const settled = await worlds.stored(t.itemId);
  await worlds.pass(a);
  expect(await worlds.stored(t.itemId)).toEqual(settled);
  expect(await worlds.pushes(t.world)).not.toContainEqual(expect.objectContaining({ status: "pending" }));
});

describe("a day the space has no live item of when the copy becomes the source", () => {
  it("stays in the member's calendar when its trash went to the former one", async () => {
    const t = await secondCopy();
    await t.move();
    await t.trash(t.itemId);
    expect((await worlds.push(t.world, t.world.a, t.itemId)).kind).toBe("sent");

    await t.takeOver();
    await t.pass();

    expect(await t.state()).toEqual({ spaceEventId: t.seriesId, own: true, held: true, marked: false });
    expect(await worlds.occurrencesOf(t.seriesId)).toEqual([]);
    expect(t.atProvider()).toMatchObject({ timeFrom: "15:00" });
  });

  it("comes to the space once its series is out of the trash", async () => {
    const t = await secondCopy();
    await t.move();
    await t.takeOver();
    await t.trash(t.seriesId);
    await t.pass();
    expect(await t.state()).toEqual({ spaceEventId: t.seriesId, own: true, held: true, marked: false });

    await t.restore(t.seriesId);
    await t.pass();

    expect(await t.shown()).toEqual(["15:00 Weekly"]);
  });
});

describe("a day the member sets back or changes again before a pass settled it", () => {
  const stopPass = async (t: SecondCopy) => {
    HOOKS.afterUpdate = () => {
      throw new Error("The pass stops here");
    };
    await expect(t.pass()).rejects.toThrow("The pass stops here");
    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    expect((await t.state())?.marked).toBe(true);
  };

  it.each([
    { to: "another time", fields: { timeFrom: "16:00", timeTo: "16:30" }, shown: "16:00 Weekly" },
    { to: "the time of the series", fields: { timeFrom: "09:00", timeTo: "09:30" }, shown: "09:00 Weekly" },
  ])("is settled again after a pass that stopped before it stored the state, at $to", async ({ fields, shown }) => {
    const t = await secondCopy();
    await t.move();
    await t.takeOver();
    await stopPass(t);

    await t.move(fields);

    expect(await t.shown()).toEqual([shown]);
    expect((await t.state())?.marked).toBe(false);
  });

  it("goes back to its series after a pass that stopped had brought it", async () => {
    const t = await secondCopy();
    await t.move();
    await t.takeOver();
    await stopPass(t);

    t.second.fake.deleteEvent("second", `copy-${DAY}`);
    await t.pass();

    expect(await t.shown()).toEqual(["09:00 Weekly"]);
    expect(await t.item()).toMatchObject({ occurrenceDate: DAY });
    expect(await t.state()).toBeNull();
  });

  it("goes back to its series in what a pass had brought while the copy followed, and keeps what the space changed", async () => {
    const t = await secondCopy();
    await t.move();
    await t.move({ place: "Clinic" });
    await t.edit(t.itemId, { name: "Retro" });
    await t.takeOver();

    t.second.fake.deleteEvent("second", `copy-${DAY}`);
    await t.pass();

    expect(await t.item()).toMatchObject({ name: "Retro", place: "Room A", timeFrom: "09:00" });
  });
});

describe("a move of the source that compares the days of the two copies", () => {
  const deleteFirst = async ({ world: { a } }: SecondCopy) => {
    a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);
  };

  it("brings the day and leaves the next pass nothing to do", async () => {
    const t = await secondCopy();
    await t.move();
    await deleteFirst(t);
    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    expect(await t.state()).toEqual({ spaceEventId: t.itemId, own: false, held: false, marked: false });

    const moved = await worlds.stored(t.itemId);
    await t.pass();
    expect(await worlds.stored(t.itemId)).toEqual(moved);
  });

  it("takes a trashed day whose trash still waits off the second calendar", async () => {
    const t = await secondCopy();
    await t.move();
    await t.trash(t.itemId);
    await deleteFirst(t);

    expect(await t.push()).toEqual({ kind: "sent", operation: "delete" });
    expect(t.atProvider()).toBeNull();
  });
});

it("loses its mark to a move and keeps the version that a pass of its own account stores at that moment", async () => {
  const t = await secondCopy();
  const { a } = t.world;
  await t.move();
  const [state] = await worlds.exceptionStates(a);
  const { rows } = await admin.query(
    "SELECT calendar_item_id FROM bound_event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [a.tenantId, state?.remoteId],
  );
  const calendarItemId = z.object({ calendar_item_id: z.string() }).parse(rows[0]).calendar_item_id;
  const pass = await admin.connect();
  try {
    await pass.query("BEGIN");
    await pass.query(
      `UPDATE bound_event_remote_state SET etag = 'newer', base_snapshot = base_snapshot || '{"icalUid":"newer"}'
        WHERE tenant_id = $1 AND remote_id = $2`,
      [a.tenantId, state?.remoteId],
    );
    const move = worlds.inTenant(a.tenantId, (client) =>
      forgetBoundDayBases(client, calendarItemId, [state?.remoteId ?? ""]),
    );
    await vi.waitFor(async () => {
      const waiting = await admin.query(
        "SELECT 1 FROM pg_stat_activity WHERE pg_blocking_pids(pid) <> '{}' AND query LIKE '%''dayBase''%'",
      );
      expect(waiting.rowCount).toBe(1);
    });
    await pass.query("COMMIT");
    expect(await move).toBe(1);
  } finally {
    pass.release();
  }

  const [stored] = await worlds.exceptionVersions(a);
  expect(stored).toMatchObject({ icalUid: "newer" });
  expect(stored).not.toHaveProperty("dayBase");
});

it("is nothing any other member learns of while the copy follows, and leaves no mark in the member's own calendar", async () => {
  const t = await secondCopy();
  const { a, b, owner } = t.world;
  const untouched = await worlds.stored(t.itemId);
  const notified = async () => {
    const { rows } = await admin.query("SELECT count(*)::int AS n FROM notifications WHERE tenant_id = ANY($1)", [
      [owner.tenantId, b.tenantId, t.world.space],
    ]);
    return countRow.parse(rows[0]).n;
  };
  const before = await notified();
  await t.move();
  await t.pass();

  expect(await t.state()).toEqual({ spaceEventId: t.itemId, own: false, held: false, marked: true });
  expect(await worlds.stored(t.itemId)).toEqual(untouched);
  expect(await worlds.pushes(t.world)).toEqual([]);
  expect(await notified()).toBe(before);
  expect([await t.shown(b), await t.shown()]).toEqual([["09:00 Weekly"], ["09:00 Weekly"]]);

  await t.setRole("viewer");
  await runAsSystem("test", () => leaveSpace(pool, t.world.space, a.userId));
  await t.pass();
  expect(await worlds.personalDays(a, "2026-12-08", "2026-12-10")).toContain(`${DAY} 15:00`);
});
