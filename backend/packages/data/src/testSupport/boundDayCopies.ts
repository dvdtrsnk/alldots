import type { Pool } from "pg";
import { runQueuedPairingJobs } from "../testSupport/accountCalendarFixture.js";
import { z } from "zod";
import { runAsSystem } from "@alldots/shared";
import { changeSpaceMemberRole, leaveSpace } from "../tenancy/spaceMembers.js";
import type { remoteEvent } from "./accountCalendarFixture.js";
import { exceptionOf, weekly, type BoundWorld, type boundEventWorlds, type Person } from "./boundEventWorld.js";

// One day of a weekly space series that a member has changed in a copy of theirs, beside the copy that is the series'
// source of truth, and that copy as the source later. Whatever stops a pass or runs between its transactions is a mock of
// the test file that uses it.

export type DayFields = NonNullable<Parameters<typeof exceptionOf>[2]>;

/** The second Wednesday of `weekly`, which has it at 09:00. */
export const DAY = "2026-12-09";
/** Every copy of the series has the UID of the Event, so each may be its source. */
export const SHARED_UID = { icalUid: "weekly@provider.example" };
export const AT_NINE = { timeFrom: "09:00", timeTo: "09:30" };
export const AT_ELEVEN = { timeFrom: "11:00", timeTo: "11:30" };
export const AT_THREE = { timeFrom: "15:00", timeTo: "15:30" };
export const AT_FOUR = { timeFrom: "16:00", timeTo: "16:30" };

/**
 * Whose copy follows the space beside the source, which is `a`'s in the calendar `work`:
 *
 * - `second`: another one of `a`'s own, in a second account. The space's owner opened the day before, so the state of the
 *   member's exception names the item of the day. It becomes the source when `a`'s first calendar goes away.
 * - `viewer`: that of `b`, who may not write. Nobody opened the day, and the member's exception is held back while the
 *   space has nothing of its own there. It becomes the source when `a` leaves and `b` is made an editor.
 */
type Follower = "second" | "viewer";

interface DayCopyOptions {
  /** What the source has of the day as an exception, from before the series is shared. */
  sourceDay?: DayFields | undefined;
  /** Runs once the series is shared, before the copy is there. */
  beforeCopy?: (world: BoundWorld) => Promise<void>;
  /** With `false` the copy is at the provider, and the first pass reads it with what the test puts there. */
  isPaired?: boolean;
}

export function boundDayCopies(admin: Pool, pool: Pool, worlds: ReturnType<typeof boundEventWorlds>) {
  /** How many notices of a replaced change the three people of the world have. */
  async function toldOverwritten({ owner, a, b }: BoundWorld): Promise<number> {
    const { rows } = await admin.query(
      "SELECT count(*)::int AS n FROM notifications WHERE tenant_id = ANY($1) AND kind = 'calendar_change_overwritten'",
      [[owner.tenantId, a.tenantId, b.tenantId]],
    );
    return z.object({ n: z.number() }).parse(rows[0]).n;
  }

  /** The day as the space's owner sees it: `<start> <title>` of each Event. */
  const shownDay = async (world: BoundWorld): Promise<string[]> =>
    (await worlds.timeline(world, world.owner, DAY, DAY)).map(
      ({ title, timeFrom }) => `${timeFrom ?? "-"} ${title ?? "-"}`,
    );

  /** Pushes the item and passes by turns until the push neither waits nor was superseded; answers what it ended with. */
  async function settlePush(world: BoundWorld, person: Person, itemId: string): Promise<string> {
    for (let attempt = 1; ; attempt += 1) {
      const { kind } = await worlds.push(world, person, itemId);
      if (attempt === 8 || (kind !== "waiting" && kind !== "superseded")) return kind;
      await worlds.pass(person);
    }
  }

  /** What the calendar of the person has of the day; `null` without an exception of it. */
  function dayAtProvider({ fake }: Person, calendar: string) {
    const found = fake.events(calendar).find(({ fields }) => fields.recurrenceId?.startsWith(DAY) === true)?.fields;
    if (found === undefined) return null;
    const { name, timeFrom, place } = found;
    return { name, timeFrom, place };
  }

  /** The series that `a` shares, and the copy of `follower` that follows it. */
  async function dayCopy(follower: Follower, options: DayCopyOptions = {}) {
    const { sourceDay, beforeCopy, isPaired = true } = options;
    const world = await worlds.newWorld(follower === "viewer" ? { bRole: "viewer" } : {});
    const { a, b, owner, space } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID), {
      others: sourceDay === undefined ? [] : [exceptionOf("weekly", DAY, sourceDay, SHARED_UID)],
    });
    await beforeCopy?.(world);
    const open = async () => (await worlds.openOccurrence(world, owner, seriesId, DAY)).item.id;
    const holder = follower === "viewer" ? b : await worlds.secondAccount(a, "second");
    const calendar = follower === "viewer" ? "work" : "second";
    if (follower === "second") await open();
    const { fake } = holder;
    const pass = () => worlds.pass(holder);
    const put = (fields: DayFields) => fake.putEvent(calendar, exceptionOf("copy", DAY, fields, SHARED_UID));
    const setBack = () => fake.deleteEvent(calendar, `copy-${DAY}`);
    const putUnderNewId = (fields: DayFields) =>
      fake.putEvent(calendar, { ...exceptionOf("copy", DAY, fields, SHARED_UID), remoteId: `copy-again-${DAY}` });
    fake.putEvent(calendar, weekly("copy", {}, SHARED_UID));
    if (isPaired) await pass();
    return {
      world,
      seriesId,
      /** The member whose copy follows, with the account that has it. */
      holder,
      /** Opens the day in the space and answers its item. */
      open,
      pass,
      /** The member changes the day in the copy, which no pass has read yet. */
      put,
      /** The same, read by a pass. */
      move: async (fields: DayFields) => {
        put(fields);
        await pass();
      },
      /** The copy's own series has these fields by now. */
      putSeries: (fields: DayFields) => fake.putEvent(calendar, weekly("copy", fields, SHARED_UID)),
      /** The provider deletes the exception: the series of the copy has the day again. */
      setBack,
      /** The provider lists the exception under another remote id; the former one stays until `setBack`. */
      putUnderNewId,
      renewDayId: (fields: DayFields) => {
        setBack();
        putUnderNewId(fields);
      },
      /** The provider gives the series and its exception new remote ids. */
      renewAllIds: (fields: DayFields) => {
        setBack();
        fake.deleteEvent(calendar, "copy");
        fake.putEvent(calendar, weekly("again", {}, SHARED_UID));
        fake.putEvent(calendar, exceptionOf("again", DAY, fields, SHARED_UID));
      },
      /** The copy becomes the source without a comparison of the two; no pass has read it as the source yet. */
      takeOver: async () => {
        if (follower === "second") {
          a.fake.removeCalendar("work");
          await worlds.pass(a);
          await runQueuedPairingJobs(admin, pool, space);
          return;
        }
        await runAsSystem("test", () => leaveSpace(pool, space, a.userId));
        await runQueuedPairingJobs(admin, pool, space);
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
      /** A copy in another account of `a`'s that has these events, read by a pass. */
      thirdCopy: async (...events: ReturnType<typeof remoteEvent>[]): Promise<Person> => {
        const third = await worlds.secondAccount(a, "third");
        for (const event of events) third.fake.putEvent("third", event);
        await worlds.pass(third);
        return third;
      },
      edit: (itemId: string, properties: Record<string, unknown>) => worlds.edit(world, owner, itemId, properties),
      trash: (itemId: string) => worlds.trash(world, owner, itemId),
      restore: (itemId: string) => worlds.restore(world, owner, itemId),
      /** Sends a change of the space to the first source's calendar. */
      pushToFirst: async (itemId: string) => (await worlds.push(world, a, itemId)).kind,
      push: async (itemId: string) => (await worlds.push(world, holder, itemId)).kind,
      settle: (itemId: string) => settlePush(world, holder, itemId),
      states: () => worlds.exceptionStates(holder),
      /** Whether an exception of the member waits for the pass that settles it as the source's. */
      isUnsettled: async () => (await worlds.exceptionVersions(holder)).some(({ dayBase }) => dayBase !== undefined),
      atProvider: () => dayAtProvider(holder, calendar),
      shown: () => shownDay(world),
      told: () => toldOverwritten(world),
    };
  }

  return { dayCopy, dayAtProvider, settlePush, shownDay, toldOverwritten };
}
export type DayCopy = Awaited<ReturnType<ReturnType<typeof boundDayCopies>["dayCopy"]>>;
