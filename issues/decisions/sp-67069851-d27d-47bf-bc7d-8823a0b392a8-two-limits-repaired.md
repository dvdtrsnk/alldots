# Decision: sp-67069851-d27d-47bf-bc7d-8823a0b392a8 (two limits that are repaired after all)

## Question

An independent reader went through every known limit that the handovers of the program name, about 350, and asked of each one: does it lose or expose a user's data, break isolation or a role, and does a person reach it in ordinary use? No
open leak and no broken role stands without a decision that accepts it. Four limits lose something in ordinary use. Two of them lie in the calendar's binding and go to the thread that repairs it. What becomes of the other two?

- **MERGE.** Two series of one name, first day and start are proposed for a merge and merged whatever their days are. The days that only the member's own series has are gone.
- **TWO-1** (sp-83e91358-c065-4491-b18f-ad3eeb56ccb3). A member's change on the current task of a repeating task does not reach a day that was stored before the series took a value the member had set for one day. The old value comes back for
  the rest of the series.

## Options considered

1. MERGE.
   - *Leave the limit and warn in the app.* Rejected: the accept would still remove days, and the person cannot tell from the text which.
   - *Require the same rule.* Rejected: a rule of the app and one of a provider have no common form, and one set of days has many texts.
   - *Refuse to merge any two series.* Rejected: two copies of one class under two UIDs are the case the proposal is for.
   - *Compare the days over a window, in the proposal and again in the accept.* Chosen: sp-f5f25416-11ac-4f9b-869f-d3506299696d. Days that cannot be known count as other days, so a doubt ends in two entries beside each other and in no loss.
2. TWO-1.
   - *Remember with each value whether the member set it for the day or the series brought it.* Rejected: a new column and a rule for each writer, for a difference the comparison with the series' value already tells.
   - *Let the later change also reach the days that hold the value of the task before the current one.* Rejected: with two days in a row that have a value of their own, the task before holds the first one's and the day after still does not follow.
   - *Let the stored days follow at the move, as the days that are not stored do.* Chosen: sp-fc6f787e-4641-40d1-a1e2-e8cbed02197d. The record of sp-83e91358-c065-4491-b18f-ad3eeb56ccb3 refused it, since it "would spread a change made for one day to every stored day". The
     change already spreads to every day that is not stored, by the rule documented there; whether somebody opened a day decided it. A value set for a day ahead stays.

## Decision

Both are implementation issues of this epic, approved, and block this one. Threads of their own implement them. The controller of the program took both out of the known limits and gave the direction of the first one: compare what the person would lose, and not the rules.

## The reading of the records

Each record was read against the code by a reader who had not written it, before it was approved.

- The first: the window was undefined for two first days that differ, which the accept can meet; a changed occurrence of the personal series alone is refused by the accept as it is today; and a refusal in the last transaction leaves the member's own values that were stored
  before it. All three were corrected, with six smaller points.
- The second: three paths reach the advance with the row of the series already held, so locking the days in the advance alone would have made a new deadlock; the day the series moves onto was not among the locked ones, which would have brought the loss back in a race; no
  statement more in a personal tenant was not possible; and the invariant has two exceptions. All were corrected, with three smaller points.

## Proof

Temporary tests, run at `e680c429e` and not committed to the suite; they fail there as the comments say, and pass once the issues are done.

The file for MERGE begins with the lines of `eventMergeProposals.test.ts` before its first `describe`, its helper `editRule` and the import of `createCalendarTimelineRouteHandler`; `meeting` also takes `exceptionDates`. All four cases fail: one proposal, and no day left in the
member's calendar.

```ts
async function daysOf(person: Person, name: string): Promise<string[]> {
  const { body } = await runInTenant(
    person.tenantId,
    () =>
      createCalendarTimelineRouteHandler(pool)({ req: { url: "/api/calendar/timeline?from=2026-12-01&to=2027-01-31" } }),
    person.userId,
  );
  return z
    .object({ items: z.array(z.looseObject({ name: z.string().nullish(), title: z.string().nullish(), date: z.string().nullish() })) })
    .parse(body)
    .items.filter((entry) => (entry.name ?? entry.title) === name)
    .map((entry) => entry.date ?? "");
}

const series = (remoteId: string, recurrenceRule: string, exceptionDates?: string[]) =>
  meeting(remoteId, { name: "Yoga", date: DAY, recurrenceRule, ...(exceptionDates === undefined ? {} : { exceptionDates }) });

const THURSDAYS = ["2026-12-10","2026-12-17","2026-12-24","2026-12-31","2027-01-07","2027-01-14","2027-01-21","2027-01-28"];

describe("PROOF MERGE", () => {
  it.each([
    { what: "a monthly space series", space: "FREQ=MONTHLY", exceptions: undefined, change: undefined },
    { what: "a space series that ended", space: "FREQ=WEEKLY;UNTIL=20261217T235959Z", exceptions: undefined, change: undefined },
    { what: "a space series with excluded days", space: WEEKLY, exceptions: ["2026-12-17T12:00", "2026-12-24T12:00"], change: undefined },
    { what: "a space series with a rule of the app", space: WEEKLY, exceptions: undefined, change: editRule },
  ])("a weekly series is merged into $what", async ({ space, exceptions, change }) => {
    const world = await newWorld();
    world.a.fake.putEvent("work", series("yoga-a", space, exceptions));
    await pass(world.a);
    const eventId = await attach(world, "yoga-a");
    await change?.(world, eventId);
    world.b.fake.putEvent("work", series("yoga-b", WEEKLY));
    await pass(world.b);
    expect(await daysOf(world.b, "Yoga")).toEqual(THURSDAYS);
    const proposals = await proposalsOf(world.b);
    if (proposals[0] !== undefined) await acceptMergeProposal(pool, world.b.userId, proposals[0].id);
    expect({ proposed: proposals.length, days: await daysOf(world.b, "Yoga") }).toEqual({ proposed: 0, days: THURSDAYS });
  });
});
```

The file for TWO-1 begins with the lines of `spaceTaskAndEventSeriesRoutes.test.ts` before its first `describe`. It fails: both the stored day and the one after it have the alarm on and "old".

```ts
describe("PROOF TWO-1", () => {
  it("a change for the whole series reaches the day stored ahead", async () => {
    const space = await newSpace();
    const editor = asMember(space, space.editor);
    const viewer = asMember(space, space.viewer);
    const { id, seriesId } = await startSeries(editor, { name: "Stretch", date: "2026-12-07" });
    await setPersonal(viewer, id, { alarm: true, privateNote: "old" });
    const next = (await materialize(editor, seriesId, "2026-12-08")).item.id;
    const later = (await materialize(editor, seriesId, "2026-12-09")).item.id;

    await setPersonal(viewer, next, { alarm: false, privateNote: "first" });
    await complete(editor, id);
    expect(await currentTaskId(seriesId)).toBe(next);
    await setPersonal(viewer, next, { alarm: false, privateNote: "second" });

    const seen = async () => {
      const { alarm, privateNote } = await readTask(viewer, later);
      return { alarm, privateNote };
    };
    const stored = await seen();
    await complete(editor, next);
    expect(await currentTaskId(seriesId)).toBe(later);
    await complete(editor, later);
    const after = await readTask(viewer, await currentTaskId(seriesId));
    expect([stored, { alarm: after.alarm, privateNote: after.privateNote }]).toEqual([
      { alarm: false, privateNote: "second" },
      { alarm: false, privateNote: "second" },
    ]);
  });
});
```

## Spec change

- New: `issues/items/sp-f5f25416-11ac-4f9b-869f-d3506299696d.md`, `issues/items/sp-fc6f787e-4641-40d1-a1e2-e8cbed02197d.md`.
- `issues/items/sp-67069851-d27d-47bf-bc7d-8823a0b392a8.md`, the line **Blocked by** gets both at its end.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
