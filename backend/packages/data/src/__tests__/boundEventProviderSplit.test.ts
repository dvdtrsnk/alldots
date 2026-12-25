import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import type { RemoteEvent } from "../calendar/sync/adapter.js";
import { requireAffectedRows } from "../db/pool.js";
import { boundEventWorlds, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The source member splits a series at the provider ("this and following"): the space's series ends, the new one is in
// their own calendar alone, and only they are told.

pinServerDay("2026-12-01");

/** The last day the split leaves, the first it takes, and the days a new series may start on or not. */
const [LAST, LOST, WEEK_AFTER, TOO_LATE] = ["2026-12-16", "2026-12-23", "2026-12-30", "2026-12-31"] as const;
const ENDED = "FREQ=WEEKLY;BYDAY=WE;UNTIL=20261217T225959Z";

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

const noticeRow = z.object({ title: z.string(), body: z.string().nullable(), link_href: z.string().nullable() });

const noticesOf = async (person: Person, kind: string) => {
  const { rows } = await admin.query(
    "SELECT title, body, link_href FROM notifications WHERE tenant_id = $1 AND kind = $2 ORDER BY id",
    [person.tenantId, kind],
  );
  return z.array(noticeRow).parse(rows);
};
const changesTold = (person: Person) => noticesOf(person, "calendar_event_changed");

async function setNotify(person: Person, notify: boolean): Promise<void> {
  const updated = await admin.query(
    `UPDATE items SET properties = properties || jsonb_build_object('notify', $2::boolean)
      WHERE id IN (SELECT calendar_item_id FROM calendar_remote_state WHERE tenant_id = $1)`,
    [person.tenantId, notify],
  );
  requireAffectedRows(updated, "the person's calendars");
}

async function sharedSeries(): Promise<{ world: BoundWorld; seriesId: string }> {
  const world = await worlds.newWorld();
  const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"));
  await worlds.writeThrough(world, world.a, true);
  await setNotify(world.a, false);
  return { world, seriesId };
}

const continued = (date: string, fields: Parameters<typeof weekly>[1] = {}): RemoteEvent =>
  weekly("continued", { date, ...fields });

it.each([
  { start: LOST, notify: false },
  { start: LOST, notify: true },
  { start: "2026-12-17", notify: false },
  { start: WEEK_AFTER, notify: false },
])("tells the source's member once of the new series from $start, calendar notifies: $notify", async (given) => {
  const { world, seriesId } = await sharedSeries();
  const { a, b, owner } = world;
  await setNotify(a, given.notify);
  const added = (await noticesOf(a, "calendar_event_added")).length;
  a.fake.putEvent("work", weekly("weekly", { recurrenceRule: ENDED }));
  a.fake.putEvent("work", continued(given.start));
  await worlds.pass(a);

  const [created] = (
    await admin.query<{ id: string }>(
      "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = 'continued'",
      [a.tenantId],
    )
  ).rows;
  const told = [
    {
      title: "work",
      body: "The shared event Weekly now ends earlier. The series that follows it is only in your calendar",
      link_href: `?page=event&id=${created?.id ?? ""}`,
    },
  ];
  expect(await changesTold(a)).toEqual(told);
  expect(await noticesOf(a, "calendar_event_added")).toHaveLength(added + (given.notify ? 1 : 0));

  await worlds.forgetCursors(a);
  await worlds.settle(world, [a]);
  expect(await changesTold(a)).toEqual(told);
  for (const person of [b, owner]) expect(await changesTold(person)).toEqual([]);
  expect((await worlds.timeline(world, owner, LAST, TOO_LATE)).map(({ date }) => date)).toEqual([LAST]);
  expect(await worlds.boundStates(a)).toEqual([{ calendar: "work", remoteId: "weekly", spaceEventId: seriesId }]);
});

const UNTOLD: Record<string, (a: Person) => void> = {
  "no new series comes": () => {},
  "the new one starts more than a week after the first day lost": (a) => {
    a.fake.putEvent("work", continued(TOO_LATE));
  },
  "the new one starts on the last day left": (a) => {
    a.fake.putEvent("work", continued(LAST));
  },
  "the new one is in another calendar": (a) => {
    a.fake.putEvent("other", continued(LOST));
  },
  "the new event is no series": (a) => {
    a.fake.putEvent("work", continued(LOST, { recurrenceRule: null }));
  },
};

it.each(Object.entries(UNTOLD))("tells nobody of a series that ends earlier when %s", async (_what, bring) => {
  const { world } = await sharedSeries();
  const { a, owner } = world;
  a.fake.putEvent("work", weekly("weekly", { recurrenceRule: ENDED }));
  bring(a);
  await worlds.pass(a);

  expect((await worlds.timeline(world, owner, LAST, TOO_LATE)).map(({ date }) => date)).toEqual([LAST]);
  expect(await changesTold(a)).toEqual([]);
});

it.each([
  { what: "place", fields: { place: "Room B" } },
  { what: "rule", fields: { recurrenceRule: "FREQ=WEEKLY;BYDAY=TH" } },
])("tells nobody of a series whose $what alone changed", async ({ fields }) => {
  const { world, seriesId } = await sharedSeries();
  const { a } = world;
  a.fake.putEvent("work", weekly("weekly", fields));
  a.fake.putEvent("work", continued(LOST));
  await worlds.pass(a);
  expect((await worlds.stored(seriesId)).properties).toMatchObject(fields);
  expect(await changesTold(a)).toEqual([]);
});

it("tells nobody of a series that the space itself ended earlier", async () => {
  const world = await worlds.newWorld();
  const { a, owner } = world;
  await worlds.writeThrough(world, a, true);
  const finite = weekly("weekly", { recurrenceRule: "FREQ=WEEKLY;BYDAY=WE;COUNT=4" });
  const seriesId = await worlds.attachRemote(world, a, finite);
  await worlds.edit(world, owner, seriesId, { date: "2026-11-25" });
  expect(await worlds.push(world, a, seriesId)).toMatchObject({ kind: "sent" });
  expect((await worlds.timeline(world, owner, LAST, TOO_LATE)).map(({ date }) => date)).toEqual([LAST]);
  a.fake.putEvent("work", a.fake.event("work", "weekly"));
  a.fake.putEvent("work", weekly("later", { date: LOST }));
  await worlds.settle(world, [a]);
  expect(await worlds.personalEventCount(a, "Weekly")).toBe(1);
  expect(await changesTold(a)).toEqual([]);
});
