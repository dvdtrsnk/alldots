# Restored days, versions that wait, refused and replaced changes: what was decided, and why

Decided with `issues/items/sp-0a576fc3-432b-4aa4-b699-1fb62708186f.md`, whose words are used here. File names without a path are in `backend/packages/data/src/calendar/sync/`.

## An ended push is asked again, instead of a comparison in every path

The other way is to compare, in the space's transaction of every path, what an ended push had not sent, and to tell it there. That tells too little (settling the change hides its other fields) and too much (a cancelled day has two tellers), and there are paths it misses easily (`takeException`, `settleNamedDay`).

**Chosen: `pendingPushTo` counts an ended `update` as waiting, for the source.** All these paths ask it already, and the push has the merge and the message. It holds in the code with these additions:
- *The push has to read first.* `updateRemote` sends before it reads when the state has an ETag, and an adapter that cannot represent the change throws `CalendarSyncWriteUnsupportedError` before it can meet the conflict. The push would end `failed` again, the pass would wake it again, and the member's version would never arrive. A state without an ETag is read first already, so the pass that leaves a version or a deletion to such a push removes the ETag. Not for a push that waits: that one meets the conflict by itself, and the push of a restored day that stopped needs its ETag.
- *A read-only calendar* ends the push in `planPush` before it reads. That check moves to the write.
- *A version the space's rules refuse* is not stored by `takeRemoteVersion`. It is noted on the state, by its content, so the push is asked once per version: on CalDAV every change of another day gives the exception a new ETag, and an endless exchange of refusals would hide behind it.
- *A server without ETags.* The pass offers an exception without an ETag every time, also when nothing changed, and each offer would wake the push again. So only a new content does.
- *A restore that ended* has to be known as one, to be told when its Event is cancelled. The code that says it is written over by the reason of the end, hence a column.

A stop between the pass's two transactions leaves the ETag: the push may end `failed` once more, and the next pass, whose cursor was held, wakes it again.

*Cost.* The refused change is sent once more per version of the provider's, and the calendar's cursor is held for one pass, as for any waiting change. A provider that fails to answer the read of one event, though it lists it, holds that version for as long; it repairs itself, and each wake is bounded by `MAX_EVENT_PUSH_ATTEMPTS`.

*Rejected:* to let the refused change win (the provider wins, and still does); to tell when the push ends (nothing is lost yet, and the change can go out with the next one).

## A version that cannot be written is left, not held in the cursor

A pass that meets a waiting trash, or for an observer a waiting change, could answer `pendingPush` and keep the cursor, so the provider lists the change again. That is the smallest change.

**Chosen: the state stores it as `provided` beside its merge base.** One rule then covers a trash that waits, was sent or failed, for the source and for an observer. The other form covers only what waits:
- A trash that failed lies for up to 30 days, a held deletion (sp-ae14697f) waits for a sign-in. For as long, *the whole calendar* of an uninvolved member would be listed again at every pass: a held cursor belongs to the calendar and not to the event.
- After a trash that was sent there is nothing to wait for that a cursor could follow, and the observer's version has to be remembered anyway.

*Cost.* One space transaction per left version of an observer and pass, until the item can take it. A version arrives with the next pass of the observer's account and not with the push that ends the wait. The source's versions cost nothing: the push reads them.

*What the space chose since then stays.* A version can be left for weeks, while the source's account waits for a sign-in. Writing its title over one that somebody chose yesterday would undo the newer change without a word, so the state remembers what the item had, per field, and the member is told that theirs was not taken.

*Rejected for the source:* to store nothing while the item is in the trash, as the personal sync does. The old ETag would make the push read, but a member who leaves before the restore would get the old version until the provider lists the event again.

## The kept day

- *A table by member, space, series Event and day.* To keep the column and copy it in `carryOverMove` needs one more place for every way in which a series gets another state (another account, a lost calendar, a return), which is how F6 came about.
- *The item first, then the provider, then the state.* With the item last, a stop, a refusal by a rule or an edit in between leaves a state whose base has the member's values and an item that does not, and the next push sends the series' over them: the loss again that is repaired here.
- *The item's fields in the trash are kept too*, to tell a later choice of the space from a value it had. To tie the row to its trash instead, and to take only text, link and alert when the item changed since, needs a sign of that trash, and no column is one: a restore clears `deleted_at`, and the revision of the push goes on with each change. Per field the comparison is exact, and an edit made while the push of the restore waits is kept as well.
- *Removed by the purge of the trash*, since a member without a calendar account has no pass.

## The component of a CalDAV exception

Kept. Another member trashes and restores the day, and the owner of the calendar loses their guests, so the program carries the loss of `develop` to others. It fits the seam that is there: `updateResource` adds a copy of the series for a new override (`addOverride`), and the kept `VEVENT` takes the place of that copy. All three times and the `RECURRENCE-ID` are always written anew, so nothing in it depends on a `VTIMEZONE` that is not in the object, and `UID` is the only other property that names the series. An organizer of another account is not sent: a server with scheduling refuses it or tells the guests in a wrong name. Whatever the server refuses is written as today.

If the issue has to be cut, this part can go alone, with the guests of a restored day as a limit that `develop` has identically.

## A member is told what their change replaced

A member of a calendar edits the copy they see. When the copy is behind, they write over a value of the space they never saw: an observer's copy gets nothing from the space, and a copy that becomes the source gets it only with the next change. The app closes the same case with the version an edit was made on (issue 39/39); a calendar sends no such version, but the sync knows what the copy had.

**Chosen: the member's value wins, and they are told once, with the value.** One comparison, in the function that decides what the item takes, covers the source, an observer, a move and a version that was left. It was tried on a copy of the code of `ee367feeb`: some 60 lines, without the texts, the stop and the move. All twelve cases of the source and of an observer were told, and no control was.

- *With the value*, since the item no longer has it and nothing else shows it to them. So the notification has it whole, and only the message to a device is cut.
- *A new text and not a new kind.* The kind has its switch, its topic in the apps and its push already. The text it has says that the reader's change was lost, which is the opposite here.
- *The values in the record of the change*, for a stop between the two transactions: the run that finishes it finds the member's value in the item already. They are shared content of that very item, so the space's tenant may have them; a fingerprint could not give them back.
- *Not told:* what a day has only from its series, for the series still has it, and every case in which nothing is written.

*Rejected:*
- To push the Event to the new source at a takeover, so that its calendar is never behind. It repairs the source alone and only after the push has run, writes to a calendar and to its guests without a change of anybody, and a copy that follows stays behind anyway.
- To let the space's value win when the copy is behind. It is an edit of a member who may write, as in the app; and at the provider it would stand all the same.
- To say nothing, as an older value is replaced by a newer one. The person did not see it, and nobody else is told.

*Cost.* A notice too many where two accounts list one calendar, where two providers spell one rule in two ways, or where the value came from another calendar of the same member. It names a value the space did have. To leave the last one out, the pass would have to read the states of the member's other calendars; and a value of one's own calendar that another one of them replaces is lost there with the next push all the same.

## Open questions, with an answer

1. *The record of sp-47e8b1cf calls H2 a limit, "since repairing it needs another content of the kept day".* The epic promises the day, so the epic wins, and this issue changes that content.
2. *Does a restored held day show its title, place and time to the space?* Yes: a pass would have brought them at the takeover, had the day not been trashed.
3. *A person restores the day and titles it at once, and the member's version had a title nobody saw. Whose wins?* The person's: it is newer than a version the trash had taken away. The member of the calendar is told that theirs was not taken. The other answer would write over what somebody typed a moment ago.
4. *Does a left version of an observer hinder a later move of the source to that copy?* The copy is compared in the version the space knows, its base, and `provided` is offered by the next pass, then as the source's. The issue asks for a test, since this was read and not run.
5. *A refused title of the space, and the member sets the day back.* After sp-79abbc6b-da28-4115-9b39-5650078a8969 alone the title stays, as one the exception never had: its Task 1, point 3, holds until this issue also for a change whose push ended `failed` or `conflict`. From then on such a change is decided by its push. So the title goes, and the member is told, as for one that waits. The other answer would treat the same change in two ways, by whether its push had run yet.

## The reading of the record

`issues/items/sp-0a576fc3-432b-4aa4-b699-1fb62708186f.md` was read against the code and these records by a second agent, which built the part about ended pushes on a copy of the code and ran it with the existing tests. It found that the change would be asked for ever on a server without ETags, that a version left for long would undo a later choice of the space, and that a member could still replace a value they never saw; the record has the rule for each. The parts about the kept day, the CalDAV component and the left version were read and not run. A last reading of the final text added the notice that is due twice, the values that outlive a second stop, the record of a restored day, and two cases in which the message would have come without a conflict.

## Spec change

- New: `issues/items/sp-0a576fc3-432b-4aa4-b699-1fb62708186f.md`, a child of sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.
- `issues/items/sp-67069851-d27d-47bf-bc7d-8823a0b392a8.md`, the end of the line **Blocked by**:
  - old: `sp-8517d2aa-f71b-4543-b33c-7577dd193ce9`
  - new: `sp-8517d2aa-f71b-4543-b33c-7577dd193ce9, sp-0a576fc3-432b-4aa4-b699-1fb62708186f`

Actor: `claude-delegated-by-david`, model `claude-opus-5-6`, 2026-12-25.
