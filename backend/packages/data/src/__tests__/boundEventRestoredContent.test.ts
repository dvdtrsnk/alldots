import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld } from "../testSupport/boundEventWorld.js";
import { linesOf, movedDay, syncedCalDavSeries, WEEKLY } from "../testSupport/calDavSeries.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A restored day has what the member alone holds of it: their text, alert, guests and attachments.

const HOOKS = vi.hoisted(() => ({
  /** Once a refused version of a move is left to a merge, before the move is repeated. */
  afterLeftToMerge: null as (() => void) | null,
  /** Between the space's and the member's transaction of a pairing: at the first lock of the latter. */
  atPurgeLock: null as (() => Promise<void>) | null,
}));

vi.mock("../calendar/sync/calendarSyncStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/calendarSyncStore.js")>();
  return {
    ...original,
    leaveVersionToMerge: async (...args: Parameters<typeof original.leaveVersionToMerge>) => {
      const rows = await original.leaveVersionToMerge(...args);
      const { afterLeftToMerge } = HOOKS;
      if (afterLeftToMerge !== null) {
        HOOKS.afterLeftToMerge = null;
        afterLeftToMerge();
      }
      return rows;
    },
  };
});

vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  return {
    ...original,
    applyBoundChangeInSpace: async (...args: Parameters<typeof original.applyBoundChangeInSpace>) => {
      if (STOP.beforeRepeat && STOP.leftSeen) {
        Object.assign(STOP, { beforeRepeat: false, leftSeen: false });
        throw new Error("the worker stopped");
      }
      return original.applyBoundChangeInSpace(...args);
    },
  };
});

const STOP = vi.hoisted(() => ({ beforeRepeat: false, leftSeen: false }));

vi.mock("../chokePoint/itemTrash.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../chokePoint/itemTrash.js")>();
  return {
    ...original,
    lockTrashPurge: async (...args: Parameters<typeof original.lockTrashPurge>) => {
      const { atPurgeLock } = HOOKS;
      HOOKS.atPurgeLock = null;
      await atPurgeLock?.();
      return original.lockTrashPurge(...args);
    },
  };
});

pinServerDay("2026-12-01");
const DAY = "2026-12-09";
const START = `${DAY}T09:00`;
const SERIES_UID = { icalUid: "weekly@provider.example" };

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
  Object.assign(HOOKS, { afterLeftToMerge: null, atPurgeLock: null });
  Object.assign(STOP, { beforeRepeat: false, leftSeen: false });
});
afterAll(async () => {
  await pool.end();
});

const active = async (world: BoundWorld, eventId: string) =>
  (await worlds.bindings(world, eventId))
    .filter(({ state }) => state === "active")
    .map(({ who, calendar, role }) => `${who} ${calendar ?? "-"} ${role}`);

const OWN_TEXT = { description: "Dentist first", url: "https://day.example/", alertMinutes: 45 };

it.each([{ moves: false }, { moves: true }])(
  "a restored day has the member's own text and alert again, the series moved to another calendar: $moves",
  async ({ moves }) => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SERIES_UID), {
      others: [exceptionOf("weekly", DAY)],
      privateDetails: true,
    });
    const dayId = (await worlds.openOccurrence(world, b, seriesId, DAY)).item.id;
    a.fake.putEvent("work", exceptionOf("weekly", DAY, OWN_TEXT));
    await worlds.pass(a);
    await worlds.trash(world, b, dayId);
    expect(await worlds.push(world, a, dayId)).toEqual({ kind: "sent", operation: "delete" });
    const excluded = { exceptionDates: [START] };
    a.fake.putEvent("work", weekly("weekly", excluded, SERIES_UID));
    await worlds.pass(a);
    const calendar = moves ? "other" : "work";
    if (moves) {
      a.fake.putEvent("other", weekly("moved", excluded, SERIES_UID));
      a.fake.deleteEvent("work", "weekly");
      await worlds.pass(a);
      expect(await active(world, seriesId)).toEqual(["a other sourceOfTruth"]);
    }
    await worlds.restore(world, b, dayId);
    const kinds: string[] = [];
    for (let run = 0; run < 4; run += 1) {
      const { kind } = await worlds.push(world, a, dayId);
      kinds.push(kind);
      if (kind !== "superseded" && kind !== "waiting") break;
      await worlds.pass(a);
    }
    await worlds.pass(a);
    const day = a.fake.events(calendar).find(({ fields }) => fields.recurrenceId !== null)?.fields;
    expect(day).toMatchObject({ timeFrom: "10:00" });
    expect(day).toMatchObject(OWN_TEXT);
  },
);

describe("a restored day keeps what the other server held", () => {
  const EXTRA = [
    "X-ALT-DESC;FMTTYPE=text/html:<b>Bring the plan</b>",
    "ATTACH:https://files.example/plan.pdf",
    "ORGANIZER:mailto:me@example.test",
    "ATTENDEE;CN=Guest;PARTSTAT=ACCEPTED:mailto:guest@example.test",
  ];
  const NAMES = ["X-ALT-DESC", "ATTACH", "ATTENDEE"];

  it.each([
    { place: "space", act: "edited" },
    { place: "space", act: "trashed and restored" },
  ] as const)(
    "a CalDAV day of its own guest, HTML and attachment keeps them, $act ($place)",
    async ({ place, act }) => {
      const s = await syncedCalDavSeries(admin, pool, place, { vevents: [WEEKLY, movedDay(DAY, ...EXTRA)] });
      try {
        const id = await s.open(DAY);
        const before = linesOf(s.day(DAY), ...NAMES).sort();
        const kinds: string[] = [];
        const send = async () => {
          for (let run = 0; run < 4; run += 1) {
            const { kind: sent } = await s.push(id);
            kinds.push(sent);
            if (sent !== "waiting" && sent !== "superseded") return;
            await s.pass();
          }
        };
        if (act === "edited") await s.edit(id, { place: "Roof" });
        else {
          await s.trash(id);
          await send();
          await s.pass();
          await s.restore(id);
        }
        await send();
        await s.pass();
        const after = linesOf(s.day(DAY), ...NAMES).sort();
        expect(linesOf(s.day(DAY), "DTSTART")).toEqual(["DTSTART;TZID=Europe/Prague:20261209T150000"]);
        expect(after).toEqual(before);
      } finally {
        await s.close();
      }
    },
  );
});
