import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CalendarSyncAdapterRegistry } from "../calendar/sync/adapter.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { linesOf, syncedCalDavSeries, WEEKLY, type SeriesPlace } from "../testSupport/calDavSeries.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// An extra date (`RDATE`) of a series on a day its rule has too, cancelled at the provider or here, through a pass and
// the push of a change. The calendar does not show extra dates, so all it knows of one is its exclusion and, when the
// provider has a version of its own for it, an exception of the series on that day.

pinServerDay("2026-12-01");

const DAY = "2026-12-09";
const EXTRA_DATE = "RDATE;TZID=Europe/Prague:20261209T150000";
const EXCLUSION = "EXDATE;TZID=Europe/Prague:20261209T150000";
const OWN_VERSION = [
  "SUMMARY:Extra lesson",
  "RECURRENCE-ID;TZID=Europe/Prague:20261209T150000",
  "DTSTART;TZID=Europe/Prague:20261209T150000",
  "DTEND;TZID=Europe/Prague:20261209T160000",
  "LOCATION:Room X",
];
const CONTENT = { name: "Extra lesson", date: DAY, timeFrom: "15:00", timeTo: "16:00", place: "Room X" };

let admin: Pool;
let pool: Pool;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
});

afterAll(async () => {
  await pool.end();
});

type Series = Awaited<ReturnType<typeof syncedCalDavSeries>>;

/** The pass read the version of the resource the provider has. */
async function expectRead(series: Series): Promise<void> {
  expect((await series.state(series.seriesId)).etag).toBe(series.etag());
}

async function withSeries(
  place: SeriesPlace,
  vevents: string[][],
  act: (series: Series) => Promise<void>,
): Promise<void> {
  const series = await syncedCalDavSeries(admin, pool, place, { vevents });
  try {
    await act(series);
  } finally {
    await series.close();
  }
}

/** Pushes the change of the item, with a pass before each repeat, until the provider has it. */
async function send(series: Series, itemId: string): Promise<void> {
  for (let run = 0; run < 4; run += 1) {
    const { kind } = await series.push(itemId);
    if (kind === "sent" || kind === "merged") return;
    await series.pass();
  }
  throw new Error("The change was not sent");
}

/** The provider's next version of the resource, with the same content. */
function touch(series: Series): void {
  series.put(...series.vevents().map((vevent) => vevent.filter((line) => !/^(UID|DTSTAMP)/.test(line))));
}

const isTrashed = async (itemId: string): Promise<boolean> => {
  const { rows } = await admin.query("SELECT deleted_at IS NOT NULL AS trashed FROM items WHERE id = $1", [itemId]);
  return z.object({ trashed: z.boolean() }).parse(rows[0]).trashed;
};

describe.each<{ place: SeriesPlace }>([{ place: "space" }, { place: "personal" }])(
  "in the $place calendar",
  ({ place }) => {
    it("an extra date excluded at the provider keeps its content, also after the series got another time", async () => {
      await withSeries(place, [[...WEEKLY, EXTRA_DATE], OWN_VERSION], async (series) => {
        const id = await series.open(DAY);
        const expectCancelled = async () => {
          const { cancelled, ...properties } = await series.properties(id);
          expect(properties).toMatchObject(CONTENT);
          expect({ cancelled: cancelled === true, trashed: await isTrashed(id) }).toEqual(
            place === "space" ? { cancelled: true, trashed: false } : { cancelled: false, trashed: true },
          );
        };

        series.put([...WEEKLY, EXTRA_DATE, EXCLUSION]);
        await series.pass();
        await expectRead(series);
        await expectCancelled();

        await series.edit(series.seriesId, { timeFrom: "10:00", timeTo: "10:30" });
        await send(series, series.seriesId);
        expect(linesOf(series.vevents()[0], "DTSTART", "RDATE")).toEqual([
          "DTSTART;TZID=Europe/Prague:20261202T100000",
        ]);
        touch(series);
        await series.pass();
        await expectRead(series);
        await expectCancelled();
      });
    });

    it("another rule gives back the regular occurrence of a day whose extra date is excluded", async () => {
      await withSeries(place, [[...WEEKLY, EXTRA_DATE, EXCLUSION]], async (series) => {
        expect((await series.properties(series.seriesId)).exceptionDates).toEqual([`${DAY}T15:00`]);
        await series.edit(series.seriesId, { recurrence: { kind: "weekdays", days: ["wed", "thu"] } });
        await send(series, series.seriesId);
        touch(series);
        await series.pass();
        await expectRead(series);

        expect((await series.properties(series.seriesId)).exceptionDates ?? []).toEqual([]);
        const { a, owner } = series.bound;
        const shown =
          place === "space"
            ? (await series.worlds.timeline(series.bound, owner, DAY, DAY)).map(({ timeFrom }) => `${DAY} ${timeFrom}`)
            : await series.worlds.personalDays(a, DAY, DAY);
        expect(shown).toEqual([`${DAY} 09:00`]);
      });
    });
  },
);

it("an extra date restored in a space after a trash whose push stopped is sent with its content", async () => {
  await withSeries("space", [[...WEEKLY, EXTRA_DATE], OWN_VERSION], async (series) => {
    const id = await series.open(DAY);
    await series.trash(id);
    const { imap } = series.adapters;
    if (imap === undefined) throw new Error("The server has no CalDAV adapter");
    const adapters: CalendarSyncAdapterRegistry = {
      imap: (account) => {
        const adapter = imap(account);
        return {
          ...adapter,
          deleteEvent: async (...args) => {
            await adapter.deleteEvent(...args);
            throw new Error("stopped");
          },
        };
      },
    };
    await expect(
      runInTenant(series.bound.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId: id }, { adapters })),
    ).rejects.toThrow("stopped");
    expect(series.day(DAY)).toBeUndefined();

    await series.restore(id);
    await send(series, id);
    await series.pass();

    expect(linesOf(series.day(DAY), "SUMMARY", "LOCATION", "DTSTART")).toEqual([
      "SUMMARY:Extra lesson",
      "LOCATION:Room X",
      "DTSTART;TZID=Europe/Prague:20261209T150000",
    ]);
    expect(await series.properties(id)).toMatchObject(CONTENT);
    expect(await isTrashed(id)).toBe(false);
  });
});
