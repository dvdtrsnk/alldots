# Decision: sp-67069851-d27d-47bf-bc7d-8823a0b392a8 (the changed day of a member's second copy is repaired)

## Question

Two readers of the last reading of the final isolation review read the change of sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23 at `b27d43af1`, the head of its pull request #2450 then: one line by line, one as an adversary with sequences of acts. Each brought one candidate, and it was the same one
(SC-1). What becomes of it?

A member has a second copy of a space series, with the Event's UID, beside their own source, and changes a day there that somebody had opened in the space. The day's state names the item of the space without a mark. When the second copy becomes the source and no move compared the days of the two,
no pass offers the day again, and the next change of it in the space replaces the member's time, title and place at the provider without a word.

## Decision

- **SC-1 is an issue of this epic:** sp-15a28746-493c-4d6d-87fc-88379eeab74f, after sp-7fb7905b-f3ba-476a-89ff-0415b06e835c, which changes the same files. The epic says that what a member changed at one day of their own copy is still there when the copy becomes the source, unless the space changed that day itself. Here it
  is not, by a silent loss of a user's data, so an exit criterion is unmet.
- **It does not hold up sp-47e8b1cf.** The state named the item before that issue too; the issue repaired the same loss for every other copy and left this one. The sentence "Nothing is lost" in its handover, on an editor's copy beside the member's own source, does not hold for the ways below.
  The new issue corrects it.
- Neither reader found a leak between tenants, a breach of a role or a job that does not end.

## Options considered

- *A known limit, since it needs two calendars of one member with one event.* Rejected: each act is an ordinary one (switching the calendars of an old account off, deleting the old copy), and the epic's sentence has no such exception.
- *Hold the day back as in any other following copy*, one condition less in `takeException`. Tried: the proof below then keeps the day, but tests fail in which a move, or the trash of a day in both copies, finds the day by its item (two of `boundEventCalendarMove.test.ts` and four of
  `boundEventHeldDays.test.ts`, of 495 in seven files).
- *Offer every named day again, as a held one, at a takeover without a comparison.* Rejected by the reading of the record: the item would take the copy's whole version, so a title or time the space gave the series since would be set back, and an unchanged old value of the copy would win over a change of
  the space.
- *Protect the day where a binding is promoted.* Rejected: that code runs in the space's transaction, and the states are in the member's tenant.
- *Mark the day with what the member started from, and settle it in the first pass that finds the copy to be the source.* Chosen: one place for every way of the table below, and only what the member changed is taken.

## Every way in which a binding becomes the source of truth

Filled from the code of `b27d43af1` by an agent that had read nothing before, because this is the third loss at that moment (after sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23 and sp-7fb7905b-f3ba-476a-89ff-0415b06e835c). By reading; only the proof below was run. Three statements write the role, all in
`calendarBindingStore.ts`: the insert of an attached Event, `promoteSuccessor` and `moveSourceToOwnCopy`.

| Way | Writer | Reached from |
| --- | --- | --- |
| A member shares an event, at once or finished by the pairing job | insert | `calendarBinding.ts`, `spaceEventPairingJob.ts` |
| The member deletes or moves the source's copy and has another of their own | `moveSourceToOwnCopy` | a pass, or a push that finds the copy deleted |
| The source's member becomes a viewer, is removed, leaves, is erased, or their account is deleted | `promoteSuccessor` | `tenancy/spaceMembers.ts`, `membershipsStore.ts`, `spaceMemberErasure.ts` |
| The source's calendar is gone at the provider; the calendars of its account are switched off; the account is removed | `promoteSuccessor` | `endBoundEventBindings` (`calendarSyncApply.ts`, `calendarAccountSyncLifecycle.ts`, `calendarAccountCleanupJob.ts`) |
| A takeover later, when a copy qualifies by then: in a pass (also when its calendar became writable), the pairing job (also after a restore from the trash), the job of the merge proposals, an accepted merge, a viewer made editor, a transfer of the space, a share that is undone | `promoteSuccessor` by `takeOverEndedSource` | the same files, and `eventMergeProposalAccept.ts`, `calendarMergeProposalsJob.ts` |

No way: a new UID in place (the binding keeps its role), the source's switch for other members' changes, a cancellation. An invitation (`attendee`) never takes over. sp-7fb7905b adds no way; it lets more copies reach the second one.

What protects a day the member changed or deleted in their copy before it became the source:

| The day | Shared by the member | A move that compares the copies | A move that does not, and every other way |
| --- | --- | --- | --- |
| held back (`heldBack`) | not possible | the next pass offers it | the next pass offers it; a push waits for it |
| not read by any pass yet | the next pass | the next pass | the next pass; a push meets another ETag or waits |
| names an item with content of its own | the item is made of it | `carryFields`: the member's change goes in where the space changed nothing | nothing; the space's version stands, a known limit |
| **names an item with only its series' content** | the item is made of it | `carryExceptions` | **nothing: SC-1** |
| deleted or excluded in the copy | goes into the space | `carryMaster`, `dropException` | a copy that may write brought it into the space at once; for any other nothing; the day comes back with the next push of the series on a CalDAV server, a known limit: to take it over would cancel the day for the whole space |

A move does not compare when the Event is in the trash, when the UIDs differ, when the copy was paired beside another calendar than the source's, or when the source's copy has a newer version than at the pairing.

How a state comes to name an item with only its series' content while the copy follows: a second copy's day (C1, SC-1), also when a pass pairs it (C5), and it stays so when another member's copy becomes the source in between (C8): these are the issue. The item lost its content later, by an act in the space or
at the source (C2, C3); a named item was trashed and restored (C6); somebody makes, changes or deletes the item in that moment (C7): known limits, since the space changed the day itself or the case needs a race. A copy that may write and whose change meets a waiting push (C4) is stored and reaches the space by no push, for the push reads the source's calendar. When the item has only its series' content the
mark covers it; with content of its own it is the known limit.

**The common place** is the first pass that finds the copy to be the source, with a push that waits for it. It exists for held days already. What it lacks is a fact in the state: that the space does not have this version, and what the member started from. `base_snapshot` can hold it without a change of the schema.

## The reading of the record

The first text of the issue was read against the code by another agent before it was approved. It found that the text would have set newer values of the space back, that it left out four ways of a takeover, a day changed in two steps, and the file in which a push has to wait. The table of the ways was filled at the same time, on the controller's word. The text was written anew on both, and read once more; six corrections of that reading are in it.

## Proof

Run at `b27d43af1` in `backend/` after a build, with `npx vitest run --config vitest.integration.config.ts`, as a part of a copy of `boundEventHeldDays.test.ts`, whose helpers it uses. The member moved the day from 09:00 to 15:00 in the second copy; then the owner of the space renamed it.

| The source ends because | Opened in the space before | The space shows after the takeover | At the provider after the rename | Told |
| --- | --- | --- | --- | --- |
| its calendar is gone | yes | 09:00 | **09:00**, the member's time is lost | nobody |
| its calendar is gone | no | 15:00 | 15:00 | nobody |
| the member deleted the first copy, which had a newer version than at the pairing | yes | 09:00 | **09:00**, the member's time is lost | nobody |
| the member deleted the first copy, unchanged since the pairing | yes | 15:00 | 15:00 | nobody |

The ways through the account's switch and its removal were read, not run: they call the same function as a calendar that is gone (`endBoundEventBindings`).

```ts
describe("SC-1 proof", () => {
  it.each([
    { route: "calendar", opened: true },
    { route: "calendar", opened: false },
    { route: "deleted after a change", opened: true },
    { route: "deleted", opened: true },
  ])("$route opened=$opened", async ({ route, opened }) => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    const own = { icalUid: SHARED_UID };
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, own));
    const second = await secondAccount(a);
    second.fake.putEvent("work", weekly("copy", {}, own));
    await worlds.pass(second);
    if (opened) await worlds.openOccurrence(world, owner, seriesId, DAY);
    second.fake.putEvent("work", exceptionOf("copy", DAY, { timeFrom: "15:00", timeTo: "15:30" }, own));
    await worlds.pass(second);
    const before = await worlds.exceptionStates(a);
    if (route === "calendar") a.fake.removeCalendar("work");
    else {
      if (route !== "deleted") {
        a.fake.putEvent("work", weekly("weekly", { place: "Room A" }, own));
        await worlds.pass(a);
      }
      a.fake.deleteEvent("work", "weekly");
    }
    await worlds.pass(a);
    await worlds.pass(second);
    await worlds.pass(second);
    const shown = (await worlds.timeline(world, owner, DAY, DAY)).map(({ title, timeFrom }) => `${timeFrom} ${title}`);
    const { item } = await worlds.openOccurrence(world, owner, seriesId, DAY);
    await worlds.edit(world, owner, item.id, { name: "Retro" });
    const kinds = await settle(() => worlds.push(world, second, item.id), () => worlds.pass(second));
    const got = second.fake.events("work").filter(({ fields }) => fields.recurrenceId?.startsWith(DAY)).map(({ fields }) => `${fields.timeFrom} ${fields.name}`);
    console.log(JSON.stringify({ route, opened, before, shown, kinds, got, told: await toldOverwritten(world) }));
  });
});
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
