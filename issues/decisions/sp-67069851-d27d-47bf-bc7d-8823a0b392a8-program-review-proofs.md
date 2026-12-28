# Proofs of the program review (sp-67069851-d27d-47bf-bc7d-8823a0b392a8)

The temporary tests behind the findings of the program review. They ran on 2026-12-24 at `43fb64026` with the branch of
sp-365b935d-d77d-4987-a797-f7148b433a72 (`271eda6e0`) merged in, as temporary files in
`backend/packages/data/src/__tests__/`, run with `backend/vitest.integration.config.ts`. None is part of a test suite. Each but the last states what the code did, and a comment says what it
should do, so a fix turns the marked expectations around. An implementer takes over the setup and the cases, not the file.

| Section | Issue | Result | With the repair tried in a copy |
| --- | --- | --- | --- |
| B1 | sp-83e91358-c065-4491-b18f-ad3eeb56ccb3 | 3 of 3 passed | the marked expectations fail (3 rows, 1 and 1 instead of 0); 79 of 79 tests of `spaceTaskAndEventSeriesRoutes`, `spaceTaskSeriesAssignees` and `taskOccurrenceRoutes` passed |
| B3 | sp-f8dbe102-1019-4e6f-b911-815286990e81 | 2 of 2 passed | no proposal is made, so both fail at the marked expectation; 62 of 62 tests of `eventMergeProposals` passed. With the proposals as before and the refusal alone, both accepts of the cases below end with 409 `notPairable` and change nothing, and the same 62 tests passed |
| Zone | sp-204c9996-c237-40a4-9e9b-395049ed5881 | 1 of 1 passed | the server is right and stays; the repair is in the app and was not tried |
| Merged | sp-d3ec0718-51e7-466c-a391-c83222c0ff5d | written as it should be: 9 of 9 failed at `3f3c73611` | 9 of 9 passed; of 641 tests of ten neighbouring files three failed, each as expected: the inherited value in `boundEventCalendarMove`, the list of the columns in `calendarBinding` and an insert by SQL in `calendarBindingRoutes` |

What has no test here: the proxy's limit (sp-bd29d3b4-2f76-4dd6-9bf9-092cd002a830) follows from Caddy's documentation of the `path` matcher and was not run, because the host
has no `caddy`; the three defects of the Apple app in sp-204c9996-c237-40a4-9e9b-395049ed5881 were found by reading the code.

## B1

The file begins with lines 1 to 262 of `spaceTaskAndEventSeriesRoutes.test.ts` (its imports, fixtures and hooks) and the import of
`createCalendarTimelineRouteHandler` from `../calendar/timelineRouteHandler.js`. Then:

```ts
/** The entries of the series' task in the caller's timeline, as the device plans reminders from them. */
const timelineOf = async (caller: Caller, day: string) => {
  const { body } = await inScope(caller.scope, caller.member, () =>
    createCalendarTimelineRouteHandler(pool)({ req: { url: `/api/calendar/timeline?from=${day}&to=${day}` } }),
  );
  const entries = z.object({ items: z.array(z.looseObject({ kind: z.string() })) }).parse(body).items;
  return entries.filter((entry) => entry.kind === "task");
};

describe("PROOF B1", () => {
  it("a day stored ahead has nobody's values and leaves the day of the member who showed the task there", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(viewer, id, { notifications: true, alarm: true, timelineVisibility: "shown" });
    expect(await timelineOf(viewer, "2026-12-09")).toMatchObject([{ notifications: true, alarm: true }]);

    // The editor drags the day after tomorrow to another time.
    const stored = await materialize(editor, seriesId, "2026-12-09", { timeFrom: "10:00" });

    expect(await memberValueCount(stored.item.id)).toBe(0); // should be 3
    expect(await timelineOf(viewer, "2026-12-09")).toEqual([]); // should still hold the task, with its reminder
    expect(await timelineOf(viewer, "2026-12-10")).toMatchObject([{ notifications: true, alarm: true }]);
  });

  it("the values stay lost when the occurrence before it is missed, and come back when it is completed", async () => {
    for (const missed of [true, false]) {
      const space = await newSpace();
      const editor = asMember(space, space.editor);
      const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
      await setPersonal(editor, id, { notifications: true });
      const stored = await materialize(editor, seriesId, "2026-12-08", { timeFrom: "10:00" });
      if (missed) {
        await inScope(space, null, () =>
          withTransaction(pool, (client) => closeMissedOccurrence(client, space.tasksDatabaseId, id, "2026-12-08")),
        );
      } else {
        await complete(editor, id);
      }
      expect(await memberValueCount(stored.item.id)).toBe(missed ? 0 : 1); // should be 1 in both
    }
  });

  it("the rollover of a reopened occurrence before a later current one stores a task without values", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(editor, id, { notifications: true });
    await complete(editor, id); // the series is on the 8th
    await complete(editor, await openOccurrenceId(space, seriesId)); // on the 9th
    await complete(editor, await openOccurrenceId(space, seriesId)); // on the 10th
    await inScope(space, editor.member, () =>
      chokePoint.updateItem({ databaseId: space.tasksDatabaseId, itemId: id, propertiesPatch: { status: "notDone" } }),
    );
    // The 8th and the 9th are gone, so the rollover of the reopened 7th stores the 9th anew.
    await adminPool.query(
      "UPDATE items SET deleted_at = now() WHERE properties->>'seriesId' = $1 AND properties->>'occurrenceDate' IN ('2026-12-08', '2026-12-09')",
      [seriesId],
    );
    await inScope(space, null, () =>
      withTransaction(pool, (client) => closeMissedOccurrence(client, space.tasksDatabaseId, id, "2026-12-09")),
    );
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM items WHERE properties->>'seriesId' = $1 AND properties->>'occurrenceDate' = '2026-12-09' AND deleted_at IS NULL",
      [seriesId],
    );
    expect(rows).toHaveLength(1);
    expect(await memberValueCount(rows[0]!.id)).toBe(0); // should be 1
  });
});
```

The repair that was tried, `series` being the locked row of the series:

```ts
// taskOccurrenceRoutes.ts, right after the create of the missing occurrence
await copyItemMemberValues(client, { fromItemId: series.itemId, toItemId: occurrence.id });
// closeMissedOccurrences.ts, in place of the last statement
if (preserveFuture) await copyItemMemberValues(client, { fromItemId: series.itemId, toItemId: created.id });
else await moveTaskRecurrenceToItem(client, properties.seriesId, created.id, series.itemId);
```

## B3

The file begins with lines 1 to 242 of `eventMergeProposals.test.ts` and the same import; the fields of its `meeting` helper also take a
`recurrenceRule`. Then:

```ts
/** The days on which the person's own calendar shows an event of the name in December. */
async function daysOf(person: Person, name: string): Promise<string[]> {
  const { body } = await runInTenant(person.tenantId, () =>
    createCalendarTimelineRouteHandler(pool)({ req: { url: "/api/calendar/timeline?from=2026-12-01&to=2026-12-31" } }),
    person.userId,
  );
  return z
    .object({ items: z.array(z.looseObject({ name: z.string().nullish(), title: z.string().nullish(), date: z.string().nullish() })) })
    .parse(body)
    .items.filter((entry) => (entry.name ?? entry.title) === name)
    .map((entry) => entry.date ?? "");
}

const yoga = (remoteId: string, weekly: boolean) =>
  meeting(
    remoteId,
    { name: "Yoga", date: "2026-12-02", ...(weekly ? { recurrenceRule: "FREQ=WEEKLY;BYDAY=WE" } : {}) },
  );

describe("PROOF B3", () => {
  it.each([
    { personal: true, days: ["2026-12-02", "2026-12-09", "2026-12-16", "2026-12-23", "2026-12-30"] },
    { personal: false, days: ["2026-12-02"] },
  ])("a personal event that repeats: $personal is proposed for one that does not agree", async ({ personal, days }) => {
    const world = await newWorld();
    world.a.fake.putEvent("work", yoga("yoga-a", !personal));
    await pass(world.a);
    const eventId = await attach(world, "yoga-a");
    world.b.fake.putEvent("work", yoga("yoga-b", personal));
    await pass(world.b);
    expect(await daysOf(world.b, "Yoga")).toEqual(days);

    const proposals = await proposalsOf(world.b);
    expect(proposals).toHaveLength(1); // should be none

    await acceptMergeProposal(pool, world.b.userId, proposals[0]!.id); // should be refused `notPairable`
    expect(await bindingsOf(world, eventId)).toHaveLength(2);
    // The weekly class is gone from the member's calendar, and the space holds one day of it.
    expect(await daysOf(world.b, "Yoga")).toEqual([]);
  });
});
```

The repair that was tried: a `repeats` of each side, `isEventSeriesRow` of its properties, that `looksAlike` compares and that the accept compares after
`readCopy`.

## Zone

```ts
import "../domainWriteHooks.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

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

it("PROOF zone: the four stored values sent back with another end move the start of the event", async () => {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  await provisionTenant(pool, tenantId);
  await runInTenant(tenantId, async () => {
    const { item, databaseId } = await withTransaction(pool, async (client) => {
      const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
      if (!events) throw new Error("no Events database");
      const item = await createItemWithClient(
        client,
        {
          databaseId: events.id,
          properties: { name: "Call", date: "2026-12-10", timeFrom: "10:00", timeTo: "11:00" },
        },
        {},
      );
      return { item, databaseId: events.id };
    });
    await admin.query(`UPDATE items SET properties = properties || '{"timeZone":"Europe/London"}' WHERE id = $1`, [item.id]);
    await admin.query(
      `UPDATE items SET properties = properties || '{"timezone":"Europe/Prague"}'
        WHERE database_id = (SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'systemSettings')`,
      [tenantId],
    );
    // What the Podrobnosti sheet sends today when the person moves the end shown as 11:00 to 12:00: it shows the
    // stored values (10:00 to 11:00) while the calendar of this Prague tenant shows 11:00 to 12:00.
    const updated = await createChokePoint(pool).updateItem({
      databaseId,
      itemId: item.id,
      propertiesPatch: { date: "2026-12-10", timeFrom: "10:00", timeTo: "12:00", endDate: null },
    }, undefined, undefined, { writerKind: "user" });
    // Should be 10:00 to 11:00 or later in London, the start untouched.
    expect(updated.properties).toMatchObject({ timeZone: "Europe/London", timeFrom: "09:00", timeTo: "11:00" });
  });
});
```

## Merged

Added on 2026-12-24 for sp-d3ec0718-51e7-466c-a391-c83222c0ff5d. Unlike the others this file states what the code should do.

```ts
import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { changeSpaceMemberRole } from "../tenancy/spaceMembers.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

pinServerDay("2026-12-01");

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

const SHARED = { description: "Agenda", url: "https://shared.example/a" };
const OWN = { description: "Access code 4711", url: "https://own.example/b" };
const LATER = { description: "Access code 0815", url: "https://own.example/c" };
const OWN_UID = { icalUid: "own@provider.example" };

const setRole = (world: BoundWorld, role: "editor" | "viewer") =>
  runAsSystem("test", () =>
    changeSpaceMemberRole(pool, {
      spaceId: world.space,
      actorUserId: world.owner.userId,
      memberUserId: world.a.userId,
      role,
    }),
  );

describe.each([
  {
    ending: "the shared event is deleted at the provider",
    end: async (world: BoundWorld) => {
      world.a.fake.deleteEvent("work", "weekly");
      await worlds.pass(world.a);
    },
  },
  {
    ending: "the calendar of the shared event is gone",
    end: async (world: BoundWorld) => {
      world.a.fake.removeCalendar("work");
      await worlds.pass(world.a);
    },
  },
  {
    ending: "the member is a viewer for a while",
    end: async (world: BoundWorld) => {
      await setRole(world, "viewer");
      await setRole(world, "editor");
    },
  },
])("the member's merged copy takes over: $ending", ({ end }) => {
  async function takenOver() {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly", SHARED));
    world.a.fake.putEvent("other", weekly("copy", OWN, OWN_UID));
    await worlds.pass(world.a);
    await worlds.acceptMerge(world.a, seriesId);
    await end(world);
    const active = (await worlds.bindings(world, seriesId)).filter((binding) => binding.state === "active");
    expect(active).toMatchObject([{ calendar: "other", role: "sourceOfTruth" }]);
    expect((await worlds.stored(seriesId)).properties).toMatchObject(SHARED);
    return { world, a: world.a, seriesId };
  }

  it("keeps its description and link out of the space, with a moved day", async () => {
    const { a, seriesId } = await takenOver();
    a.fake.putEvent("other", exceptionOf("copy", "2026-12-16", OWN, OWN_UID));
    await worlds.pass(a);
    const [day] = await worlds.occurrencesOf(seriesId);
    expect(day?.properties).toMatchObject({ timeFrom: "10:00", ...SHARED });
  });

  it("keeps its description and link out of the space when they change", async () => {
    const { a, seriesId } = await takenOver();
    a.fake.putEvent("other", weekly("copy", { ...LATER, place: "Room B" }, OWN_UID));
    await worlds.pass(a);
    expect((await worlds.stored(seriesId)).properties).toMatchObject({ place: "Room B", ...SHARED });
  });

  it("keeps them at the member's provider when the title changes in the space", async () => {
    const { world, a, seriesId } = await takenOver();
    await worlds.edit(world, a, seriesId, { name: "Retro" });
    expect(await worlds.push(world, a, seriesId)).toEqual({ kind: "sent", operation: "update" });
    expect(a.fake.event("other", "copy").fields).toMatchObject({ name: "Retro", ...OWN });
  });
});
```

The repair that was tried: the column `merged` of `space_event_bindings`, true only for the binding of an accepted merge, `private_details = s.merged OR …` in `promoteSuccessor` and
`successor.merged || source.privateDetails` in `moveSourceToOwnCopy`. A second temporary file passed with it: a changed day keeps the copy's text at the provider, whether the provider has an
exception for it or not; a takeover leaves the version of the series as it is; a merged copy that takes over in the accept is private, and so is the copy with the Event's UID that follows it.
