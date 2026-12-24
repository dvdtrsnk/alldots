# Decision: sp-67069851-d27d-47bf-bc7d-8823a0b392a8 (four losses of the calendar's binding that are repaired after all)

## Question

Four defects of the calendar's sync and binding were recorded as known limits, or as follow-up work after the program. The exit check reads the rule of the epic word by word: a leak, a loss or a role break that a person can reach becomes an issue of
this epic. Does each exist as it was described, what is the smallest repair, and how are the repairs cut so that several threads can work at once?

| Name | Where it was put off | What was found on reading it again |
|---|---|---|
| DAY-1 | handover and decision of sp-d3ec0718-51e7-466c-a391-c83222c0ff5d | It is wider. It holds for every copy that follows a space series, not for a merged one only, and when somebody had opened the day, for every provider. "Google and Microsoft refuse the write and nothing is lost" is true of the member's day alone: the change of the space ends as a `conflict` that nobody is told of |
| PASS-1 | handover and decisions of sp-365b935d-d77d-4987-a797-f7148b433a72 | As described. The same marker is ahead of its data for a day that an Event rule refuses, and a server without ETags has none (handover of sp-641c0741-5afd-4121-aee9-d22844e15528, and the program summary) |
| RESTORE-1 | handover and decision of sp-d3ec0718-51e7-466c-a391-c83222c0ff5d | On a CalDAV server as described, and wider: the member's own alert of the day is lost too, with shared details as well. Google and Microsoft refuse the restore, as documented |
| RDATE-1 | handover and decision of sp-f8dbe102-1019-4e6f-b911-815286990e81 | It holds for every Google series with a line the Events model does not know, also beside a normal rule. A CalDAV server keeps extra dates and exclusion rules and loses a second `RRULE`. Microsoft has no such lines |

## Decision

| Issue | Defect | Its code |
|---|---|---|
| sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23 | DAY-1 | `boundEventPass.ts`, `boundEventSync.ts`, `calendarSyncApply.ts`, `remoteEventPatch.ts` |
| sp-1ca41df3-c8b4-4540-a1ea-c9cdc671bb94 | PASS-1 | `calendarAccountSyncJob.ts`, `adapters/caldav/caldavAdapter.ts` |
| sp-3a7c3d30-6739-468d-a6f6-250796112161 | RESTORE-1 | `0001_baseline.sql`, `calendarSyncStore.ts`, `boundEventPushJob.ts`, `boundEventDayPush.ts`, `boundEventOverwritten.ts` |
| sp-1dc992e5-c401-4ec9-8faf-366769713f05 | RDATE-1 | `adapters/google/`, `adapters/caldav/caldavIcal.ts` |

No code file is in two of them, so four threads can work at once. All four change `domain-calendar-tasks-and-media.md`, each its own sentences; the one that lands later merges the text.

## Options considered

1. DAY-1.
   - *Write the member's day into the space while the copy follows.* Rejected: it would show the other members what the source's member did not allow, or what is private to a merged copy.
   - *Read the whole series again at the takeover.* Rejected: a takeover runs in a transaction of the space, without a provider, and each of the ways to one would need its own reading.
   - *Forget nothing: keep the day's version in the member's tenant until the copy is the source.* Chosen. The state and its meaning exist already.
   - *Let the member's version of a day win over the space's own.* Rejected: the space's version is shared content, as the title, time and place of the series are when a merged copy takes over.
2. PASS-1.
   - *Keep the former ETag until all days are stored*, the repair named before. Rejected: each series would be written twice in both applies, and it does nothing for a day that a rule refuses.
   - *Store a series and its days in one transaction.* Rejected: the lock would span up to hundreds of transactions of a space.
   - *Read everything once more after a pass that did not finish, and let the adapter refuse a new exception where one is.* Chosen: the claim of a pass exists already, and the second rule is what the other two adapters do.
3. RESTORE-1.
   - *Keep the exception's state as a trashed one.* Rejected: every reader of the states would have to tell it from a live one.
   - *Put the text into the space's item.* Impossible: it is private to the member.
   - *Keep the three values on the state of the series.* Chosen.
4. RDATE-1.
   - *Refuse the write of such a schedule.* Rejected: the member learns of a refused push only by its failure, for a series that looks like any other.
   - *Store the lines in the snapshot.* Rejected: the adapter can read them when it needs them, and a stored copy can be old.
   - *Read the event before a write of its schedule and send its lines along.* Chosen.

## Where the four were stated

Each of these places names the issue that repairs the defect: the handovers of sp-d3ec0718-51e7-466c-a391-c83222c0ff5d, sp-365b935d-d77d-4987-a797-f7148b433a72, sp-641c0741-5afd-4121-aee9-d22844e15528 and sp-f8dbe102-1019-4e6f-b911-815286990e81, and the program summary in the
handover of sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff. The decision files of those issues are records of their day and stay as they are; this file replaces what they say about the four. The epic's record promises the outcome in its behavior specification.

## The reading of the records

Each record was read against the code by a reader who had not written it, and once more after it was corrected.

- **DAY-1**: three orders of events were missing. A day that the space had trashed would have come back through a copy that may write by then; a trash made between the takeover and the next pass would have been undone; and a restored day fitted two
  rows with opposite outcomes. The table is ordered now and names each. What a held state names, and what counts as a newer version on a CalDAV server, is said too.
- **PASS-1**: two orders of events were found in which a pass finishes and clears the mark although the day is still unread. They cost no data once the adapter refuses to write over the day, and are named as limits, because holding the mark for them would read
  every resource in every pass for as long as a server leaves one unanswered. A resource that cannot be read as a whole is not written any more. The trash of an unread day does not wait, as the document says it does.
- **RESTORE-1**: a push that stopped between the deletion at the provider and that of the state lost the text through a second path (`remoteGoneOf`), and its repeat could lose a newer one. So the push now keeps the values before it deletes anything. Two rules
  by which an old text could reach a later day were corrected, and the limits of Google and Microsoft are named.
- **RDATE-1**: a rule that is removed and added again goes to the end, so the next write would have removed the member's rule on a CalDAV server after all. The first rule keeps its place now. An excluded extra date would have come back with a series that
  starts at another time; its exclusion is kept too. The implementer then found the same loss through two more doors, both confirmed
  by a test: a cancelled override that excludes an extra date on a CalDAV server, and an `EXDATE` value at Google in another zone than the series'.

## Proof

Temporary tests, run at `5d9386158` (the code of the calendar is the same at `1301e6126`) and not committed to the suite. They state what should be, so they fail today. The repair of each issue was tried in a copy; it is no part of the issues, and an implementer is
free to find a better one.

| Section | Before | With the repair tried in a copy |
|---|---|---|
| DAY-1 | 6 of 6 fail | 6 of 6 pass |
| PASS-1 | 6 of 8 fail; with a sync token the next pass brings the day, so the two cases in which it comes first pass | 8 of 8 pass |
| RESTORE-1 | 6 of 6 fail | 6 of 6 pass |
| RDATE-1 | 6 of 6 cases at Google and 2 of 2 on CalDAV fail | all pass |
| RDATE-1, the two found later | 3 of 7 fail: the cancelled override on CalDAV, and at Google the `EXDATE` value in UTC and in another zone | 7 of 7 pass, with the implementer's change |

Neighbouring tests with the repairs in place:

- DAY-1 and PASS-1, 1,575 tests of 27 files: five failed, each as expected, because it names the states that an exception of a following copy leaves (three in `boundEventOccurrences.test.ts`, one in `boundEventPairing.test.ts`, one in `boundObserverContent.test.ts`).
- RESTORE-1 and RDATE-1, 600 tests of nine files: five failed.
  - Three in `googleCalendarAdapter.test.ts` ("sends only what changed"), as expected: the fake server of those cases does not answer the read that now comes before a write of the schedule.
  - One in `boundCalendarWriteThrough.test.ts` ("after the provider cancelled its own exception's day sends the restore as a new exception"): it lets the first store in the member's tenant fail, which is now the one that keeps the day, before the deletion. With the
    second store failing instead it passes. The record of RESTORE-1 names it.
  - One in `boundEventCalendarMove.test.ts` ran out of its 60 seconds while other test runs loaded the host. It passes alone, in 4 seconds.

### DAY-1 and PASS-1

A new file in `backend/packages/data/src/__tests__/`:

```ts
import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { CalendarSyncEventConflictError, type CalendarSyncAdapterRegistry } from "../calendar/sync/adapter.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { boundEventWorlds, exceptionOf, weekly } from "../testSupport/boundEventWorld.js";
import { calendarResource, linesOf, movedDay, syncedCalDavSeries, veventsOf, WEEKLY } from "../testSupport/calDavSeries.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

pinServerDay("2026-12-01");
const DAY = "2026-12-09";
type Series = Awaited<ReturnType<typeof syncedCalDavSeries>>;

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;
let open: Series | null = null;
beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});
afterEach(async () => {
  await admin.query("DROP TRIGGER IF EXISTS proof_stop ON items");
  await open?.close();
  open = null;
});
afterAll(async () => pool.end());

/** Pushes and passes by turns until the push neither waits nor was superseded. */
async function settle(push: () => Promise<{ kind: string }>, pass: () => Promise<unknown>): Promise<string> {
  for (let i = 0; ; i += 1) {
    const { kind } = await push();
    if (i === 8 || (kind !== "waiting" && kind !== "superseded")) return kind;
    await pass();
  }
}

describe("DAY-1: a day changed in a merged copy while it follows", () => {
  const OWN = [...WEEKLY, "DESCRIPTION:Own agenda"];
  const merged = async (syncToken: boolean) => {
    const s = await syncedCalDavSeries(admin, pool, "space", { syncToken });
    open = s;
    s.server.addCalendar("other", { displayName: "Other", color: null, privileges: ["all"], components: ["VEVENT"] });
    const put = (...events: string[][]) => s.server.putResource("other", "own.ics", calendarResource("own-uid", ...events));
    put(OWN);
    await s.pass();
    await s.worlds.acceptMerge(s.bound.a, s.seriesId);
    await s.pass();
    return { s, put };
  };

  it.each([
    { syncToken: true, opened: false },
    { syncToken: true, opened: true },
    { syncToken: false, opened: false },
    { syncToken: false, opened: true },
  ])("CalDAV, sync token $syncToken, opened in the space $opened", async ({ syncToken, opened }) => {
    const { s, put } = await merged(syncToken);
    if (opened) await s.open(DAY);
    put(OWN, movedDay(DAY, "DESCRIPTION:Dentist"));
    await s.pass();
    s.server.deleteResource("work", "weekly.ics");
    await s.pass();
    await s.pass();
    const id = await s.open(DAY);
    await s.edit(id, { name: "Retro" });
    await settle(() => s.push(id), () => s.pass());
    const day = veventsOf(s.server.resource("other", "own.ics")?.text ?? "").find((event) => linesOf(event, "RECURRENCE-ID").length > 0);
    expect(linesOf(day, "SUMMARY", "DTSTART", "DESCRIPTION").sort()).toEqual([
      "DESCRIPTION:Dentist",
      "DTSTART;TZID=Europe/Prague:20261209T150000",
      "SUMMARY:Retro",
    ]);
  }, 240_000);

  it("a member who leaves has the day in their personal calendar", async () => {
    const { s, put } = await merged(true);
    put(OWN, movedDay(DAY));
    await s.pass();
    await runAsSystem("proof", () => leaveSpace(pool, s.bound.space, s.bound.a.userId));
    await s.pass();
    await s.pass();
    expect(await s.worlds.personalDays(s.bound.a, "2026-12-08", "2026-12-10")).toContain("2026-12-09 15:00");
  }, 240_000);

  it("a provider that refuses a new exception of a day that has one", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"));
    const icalUid = "own@provider.example";
    a.fake.putEvent("other", weekly("copy", {}, { icalUid }));
    await worlds.pass(a);
    await worlds.acceptMerge(a, seriesId);
    a.fake.putEvent("other", exceptionOf("copy", DAY, { description: "Dentist" }, { icalUid }));
    await worlds.pass(a);
    a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);
    await worlds.pass(a);
    const { id } = (await worlds.openOccurrence(world, a, seriesId, DAY)).item;
    await worlds.edit(world, a, id, { name: "Retro" });
    const days = () => a.fake.events("other").filter((event) => event.fields.recurrenceId !== null);
    const registry = a.fake.registry();
    const { imap } = registry;
    if (imap === undefined) throw new Error("The fake provider has no CalDAV adapter");
    const adapters: CalendarSyncAdapterRegistry = {
      ...registry,
      imap: (account) => {
        const adapter = imap(account);
        return {
          ...adapter,
          putEvent: async (calendar, input, signal) => {
            const isTaken = days().some((event) => event.fields.recurrenceId === input.fields.recurrenceId);
            if (input.ref === null && isTaken) throw new CalendarSyncEventConflictError();
            return adapter.putEvent(calendar, input, signal);
          },
        };
      },
    };
    const push = () =>
      runInTenant(world.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId: id }, { adapters }));
    const kind = await settle(push, () => worlds.pass(a));
    const [day] = days().map(({ fields: { name, timeFrom, description } }) => ({ name, timeFrom, description }));
    expect({ kind, day }).toEqual({ kind: "sent", day: { name: "Retro", timeFrom: "10:00", description: "Dentist" } });
  }, 240_000);
});

describe("PASS-1: a pass that stops between a series and its day", () => {
  it.each(
    (["space", "personal"] as const).flatMap((place) =>
      [true, false].flatMap((syncToken) => [true, false].map((passFirst) => ({ place, syncToken, passFirst }))),
    ),
  )("$place, sync token $syncToken, the next pass before the change $passFirst", async ({ place, syncToken, passFirst }) => {
    const s = await syncedCalDavSeries(admin, pool, place, { syncToken });
    open = s;
    const id = await s.open(DAY);
    s.put([...WEEKLY, "DESCRIPTION:Agenda"], movedDay(DAY, "DESCRIPTION:Dentist"));
    const tenant = place === "space" ? s.bound.space : s.bound.a.tenantId;
    await admin.query(
      `CREATE OR REPLACE FUNCTION proof_stop() RETURNS trigger LANGUAGE plpgsql AS
         $$ BEGIN IF NEW.properties->>'timeFrom' = '15:00' THEN RAISE EXCEPTION 'stop'; END IF; RETURN NEW; END $$`,
    );
    await admin.query(
      `CREATE TRIGGER proof_stop BEFORE INSERT OR UPDATE ON items FOR EACH ROW
         WHEN (NEW.tenant_id = '${tenant}') EXECUTE FUNCTION proof_stop()`,
    );
    const { rows } = await admin.query<{ id: string }>(
      "SELECT account_item_id AS id FROM calendar_account_sync_state WHERE tenant_id = $1 ORDER BY last_successful_sync_at DESC",
      [s.bound.a.tenantId],
    );
    const pass = () =>
      runInTenant(s.bound.a.tenantId, () =>
        handleCalendarAccountSyncTask(pool, { accountItemId: rows[0]?.id }, { adapters: s.adapters, batchEvents: 1 }),
      );
    await expect(pass()).rejects.toThrow("stop");
    await admin.query("DROP TRIGGER proof_stop ON items");
    if (passFirst) await s.pass();
    await s.edit(id, { place: "Room B" });
    await settle(() => s.push(id), () => s.pass());
    expect(linesOf(s.day(DAY), "DTSTART", "DESCRIPTION", "LOCATION").sort()).toEqual([
      "DESCRIPTION:Dentist",
      "DTSTART;TZID=Europe/Prague:20261209T150000",
      "LOCATION:Room B",
    ]);
  }, 240_000);
});
```

### RESTORE-1

A new file in `backend/packages/data/src/__tests__/`:

```ts
import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runInTenant } from "@alldots/shared";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import type { CalendarSyncAdapterRegistry } from "../calendar/sync/adapter.js";
import { boundEventWorlds, exceptionOf, weekly } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

pinServerDay("2026-12-01");
const DAY = "2026-12-09";
let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;
beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});
afterAll(async () => pool.end());

it.each([
  { what: "private details", privateDetails: true, newer: false, stops: false },
  { what: "private details, a newer text at the provider", privateDetails: true, newer: true, stops: false },
  { what: "private details, a push that stops after the deletion", privateDetails: true, newer: false, stops: true },
  { what: "the same with a newer text", privateDetails: true, newer: true, stops: true },
  { what: "the same, repeated after a pass", privateDetails: true, newer: true, stops: true, repeats: true },
  { what: "shared details", privateDetails: false, newer: false, stops: false },
])("a trashed and restored day has its own text and alert: $what", async ({ privateDetails, newer, stops, repeats }) => {
  const world = await worlds.newWorld();
  const { a, owner } = world;
  await worlds.writeThrough(world, a, true);
  const fields = { description: "Agenda", url: "https://series.example", alertMinutes: 10 };
  const own = { description: "Dentist first", url: "https://day.example", alertMinutes: 45 };
  const seriesId = await worlds.attachRemote(world, a, weekly("weekly", fields), {
    others: [exceptionOf("weekly", DAY, own)],
    privateDetails,
  });
  const { id } = (await worlds.openOccurrence(world, owner, seriesId, DAY)).item;
  const description = newer ? "Dentist second" : own.description;
  if (newer) a.fake.putEvent("work", exceptionOf("weekly", DAY, { ...own, description }));
  await worlds.trash(world, owner, id);
  if (stops) {
    const registry = a.fake.registry();
    const { imap } = registry;
    if (imap === undefined) throw new Error("The fake provider has no CalDAV adapter");
    const adapters: CalendarSyncAdapterRegistry = {
      ...registry,
      imap: (account) => ({
        ...imap(account),
        deleteEvent: async (calendar, ref, signal) => {
          await imap(account).deleteEvent(calendar, ref, signal);
          throw new Error("stopped");
        },
      }),
    };
    await expect(
      runInTenant(world.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId: id }, { adapters })),
    ).rejects.toThrow("stopped");
    // As the providers do, the series excludes the day of the deleted exception.
    a.fake.putEvent("work", weekly("weekly", { ...fields, exceptionDates: [`${DAY}T09:00`] }));
    if (repeats === true) {
      await worlds.pass(a);
      await worlds.push(world, a, id);
    }
  } else {
    expect(await worlds.push(world, a, id)).toMatchObject({ kind: "sent", operation: "delete" });
    await worlds.pass(a);
  }
  await worlds.restore(world, owner, id);
  for (let run = 0; run < 3; run += 1) if ((await worlds.push(world, a, id))?.kind === "sent") break;
  await worlds.pass(a);
  const day = a.fake.events("work").find((event) => event.fields.recurrenceId !== null)?.fields;
  expect(day).toMatchObject({ ...own, description });
  if (privateDetails) expect(JSON.stringify((await worlds.stored(id)).properties)).not.toContain("Dentist");
}, 120_000);
```

### RDATE-1

Cases for `backend/packages/data/src/__tests__/googleCalendarAdapter.test.ts`, beside its "sends only what changed", whose fixtures they use:

```ts
const RDATE = "RDATE;TZID=America/New_York:20261205T090000,20261212T090000";
const EXRULE = "EXRULE:FREQ=MONTHLY;BYMONTHDAY=25";
const RULE = "RRULE:FREQ=WEEKLY;BYDAY=WE";
const SECOND = "RRULE:FREQ=MONTHLY;BYDAY=1FR";
it.each([
  { what: "the time", google: [RULE, RDATE, EXRULE], change: { timeTo: "09:45" }, ends: [RULE, "EXDATE", RDATE, EXRULE] },
  {
    what: "a cancelled day",
    google: [RULE, RDATE, EXRULE],
    change: { exceptionDates: ["2026-12-02T09:00", "2026-12-09T09:00"] },
    ends: [RULE, "EXDATE", RDATE, EXRULE],
  },
  { what: "the time, extra dates without a rule", google: [RDATE], change: { timeTo: "09:45" }, ends: [RDATE] },
  {
    what: "the rule goes",
    google: [RULE, RDATE, EXRULE],
    change: { recurrenceRule: null, exceptionDates: null },
    ends: [RDATE],
  },
  {
    what: "another rule",
    google: [RULE, RDATE, SECOND],
    change: { recurrenceRule: "FREQ=WEEKLY;BYDAY=WE,TH" },
    ends: ["RRULE:FREQ=WEEKLY;BYDAY=WE,TH", "EXDATE", RDATE, SECOND],
  },
  {
    what: "the time, with a cancelled extra date",
    google: [RULE, RDATE, "EXDATE;TZID=America/New_York:20261205T090000"],
    change: { timeFrom: "10:00", timeTo: "10:30", exceptionDates: ["2026-12-05T10:00"] },
    ends: [RULE, "EXDATE", RDATE, "EXDATE"],
  },
])("keeps the lines the Events model cannot hold: $what", async ({ google: lines, change, ends }) => {
  let held = { id: "standup", etag: '"e-1"', start, end, recurrence: lines };
  google
    .on("GET", `/calendars/${PRIMARY}/events/standup`, () => ({ status: 200, body: held }))
    .on("PATCH", `/calendars/${PRIMARY}/events/standup`, (request) => {
      held = { ...held, ...(request.body as object) };
      return { status: 200, body: held };
    });
  const run = adapterIn(await createGoogleAccount(GRANT));
  const hasRule = lines.includes(RULE);
  const base = {
    ...linked,
    recurrenceRule: hasRule ? "FREQ=WEEKLY;BYDAY=WE" : null,
    exceptionDates: hasRule ? linked.exceptionDates : null,
  };
  await run((adapter) => adapter.putEvent(calendar, { ref, fields: { ...base, ...change }, base }, signal()));
  expect(held.recurrence.map((line) => (line.startsWith("EXDATE") ? "EXDATE" : line))).toEqual(ends);
});
```

A new file in `backend/packages/data/src/calendar/__tests__/`:

```ts
import { expect, it } from "vitest";
import { parseCalendarResource, updateResource } from "../sync/adapters/caldav/caldavIcal.js";

const LINES = [
  "RRULE:FREQ=WEEKLY;BYDAY=WE",
  "RRULE:FREQ=MONTHLY;BYDAY=1FR",
  "EXRULE:FREQ=MONTHLY;BYMONTHDAY=25",
  "RDATE:20261205T090000Z",
];
const TEXT = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:x",
  "BEGIN:VEVENT",
  "UID:u",
  "DTSTAMP:20261101T000000Z",
  "SUMMARY:S",
  "DTSTART:20261202T090000Z",
  "DTEND:20261202T100000Z",
  ...LINES,
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

const read = (text: string) => {
  const event = parseCalendarResource(text, { href: "https://x/u.ics", etag: null })?.events[0];
  if (event === undefined) throw new Error("no event");
  return event.fields;
};
const rulesOf = (text: string) => text.split("\r\n").filter((line) => /^(RRULE|EXRULE|RDATE)/.test(line));

it("two cancelled days leave the rules the Events model does not hold, in their order", () => {
  const first = updateResource(TEXT, { ...read(TEXT), exceptionDates: ["2026-12-09T09:00"] }).text;
  const second = updateResource(first, { ...read(first), exceptionDates: ["2026-12-09T09:00", "2026-12-16T09:00"] }).text;
  expect(read(second).recurrenceRule).toBe("FREQ=WEEKLY;BYDAY=WE");
  expect(rulesOf(second)).toEqual(LINES);
});

it("a cancelled extra date stays cancelled when the series starts at another time", () => {
  const cancelled = updateResource(TEXT, { ...read(TEXT), exceptionDates: ["2026-12-05T09:00", "2026-12-09T09:00"] }).text;
  const moved = updateResource(cancelled, {
    ...read(cancelled),
    timeFrom: "10:00",
    timeTo: "11:00",
    exceptionDates: ["2026-12-05T10:00", "2026-12-09T10:00"],
  }).text;
  expect(read(moved).exceptionDates).toContain("2026-12-05T09:00");
});
```

`backend/packages/data/src/calendar/__tests__/`, unit tier, the two that the implementer of RDATE-1 found:

```ts
import { expect, it } from "vitest";
import { parseCalendarResource, updateResource } from "../sync/adapters/caldav/caldavIcal.js";
import { googleRecurrence } from "../sync/adapters/google/googleCalendarMapping.js";

const resource = (exdate: string[]) =>
  [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:x",
    "BEGIN:VEVENT", "UID:u", "DTSTAMP:20261101T000000Z", "SUMMARY:S",
    "DTSTART;TZID=America/New_York:20261202T090000", "DTEND;TZID=America/New_York:20261202T100000",
    "RRULE:FREQ=WEEKLY;BYDAY=WE", "RDATE:20261205T140000Z", ...exdate, "END:VEVENT",
  ].join("\r\n");
const cancelledOverride = [
  "BEGIN:VEVENT", "UID:u", "DTSTAMP:20261101T000000Z", "SUMMARY:S", "STATUS:CANCELLED",
  "RECURRENCE-ID;TZID=America/New_York:20261205T090000", "DTSTART;TZID=America/New_York:20261205T090000",
  "DTEND;TZID=America/New_York:20261205T100000", "END:VEVENT",
].join("\r\n");
const read = (text: string) => {
  const event = parseCalendarResource(text, { href: "https://x/u.ics", etag: null })?.events[0];
  if (event === undefined) throw new Error("no event");
  return event.fields;
};

it("CalDAV: an extra date that a cancelled override excludes stays excluded when the series starts at another time", () => {
  const text = `${resource([])}\r\n${cancelledOverride}\r\nEND:VCALENDAR\r\n`;
  expect(read(text).exceptionDates).toEqual(["2026-12-05T09:00"]);
  const moved = updateResource(text, { ...read(text), timeFrom: "10:00", timeTo: "11:00", exceptionDates: ["2026-12-05T10:00"] }).text;
  expect(moved).toContain("RDATE:20261205T140000Z");
  expect(read(moved).exceptionDates).toContain("2026-12-05T09:00");
});

const VALUES = ["EXDATE:20261209T140000Z", "EXDATE;TZID=Europe/Prague:20261209T150000", "EXDATE;TZID=America/New_York:20261209T090000"];
it.each(VALUES)("Google reads %s as 09:00 in New York", (line) => {
  expect(googleRecurrence([line], { zone: "America/New_York", allDay: false }).exceptionDates).toEqual(["2026-12-09T09:00"]);
});
it.each(VALUES)("CalDAV reads %s as 09:00 in New York", (line) => {
  expect(read(`${resource([line])}\r\nEND:VCALENDAR\r\n`).exceptionDates).toEqual(["2026-12-09T09:00"]);
});
```

## Spec change

- New: `issues/items/sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23.md`, `issues/items/sp-1ca41df3-c8b4-4540-a1ea-c9cdc671bb94.md`, `issues/items/sp-3a7c3d30-6739-468d-a6f6-250796112161.md`, `issues/items/sp-1dc992e5-c401-4ec9-8faf-366769713f05.md`.
- `issues/items/sp-67069851-d27d-47bf-bc7d-8823a0b392a8.md`, the line **Blocked by** gets the four at its end.
- `issues/items/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`, *Behavior specification*: a day that a member changed at their calendar, and the dates and rules of a schedule that Alldots does not show.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
