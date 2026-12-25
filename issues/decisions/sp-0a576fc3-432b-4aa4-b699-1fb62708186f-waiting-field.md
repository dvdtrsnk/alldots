# An observer's change of a field that waits for its push

Correction of `sp-0a576fc3-432b-4aa4-b699-1fb62708186f` ([shared-spaces-10 37/39]): Task points 5 and 7, the states, the limits and the acceptance criteria. Decided by the controller with the implementing thread; the details below were settled in writing the record. Checked by reading; no test was run for it.

## Question

A change of the space waits for its push to the source's calendar, and an observer's copy brings another value of the same field. Which one stays, and who is told?

## Decision and reason

**The space's value stays, and the observer's member is told once.** The record had the observer's value come over it after the push. But a shared invitation brings the value that was sent before into the observer's copy by itself. Written after the push, it would undo the newer edit of the space and go on to the source.

- *Which fields wait.* A push names no fields, so they are those in which the item differs from the stored version of the source's copy, as a move decides it (`sp-d8c4d874-c8de-4f6d-a3ee-6b1547cfe128`). A field in which the observer's copy already had the item's value is left out: that change was made on the space's value and is the later one. Without this, an observer could not correct their own earlier change while anything else waits.
- *What is an echo.* A value equal to that of the item or of the source's stored version. Both are noted when the version is left, for the push replaces the stored version before the observer's next pass.
- *When the source's version cannot be read*, more fields count as waiting. Then an observer is told once too often, and no edit is lost untold.

**Rejected: telling every echo.** Each newer edit of a shared invitation would send its guests a notice of a change they did not make.

**What stays untold.** An observer who sets, by hand, the very value the source's calendar has while a newer one waits. It cannot be told from an echo, and the space had that value until the newer change.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-0a576fc3-432b-4aa4-b699-1fb62708186f.md`, in their order there:

```diff
+   - **What waits for its push counts as chosen later too.** An observer's version does not go over a field that the waiting change of the space itself changes: the space's value stays, and the observer's member is told once, as above. The other fields of the version arrive as before.
+     - The change changes the fields in which the item, when the version is first left, has another value than the stored version of the source's copy, compared as a push compares them. Not among them is a field in which the item has the value of this copy's merge base: the observer had that value in front of them and changed it, so theirs is the later one and arrives. The stored version is read in the tenant of the source's member, the shared fields alone; of a day without a settled exception there it is what their series gives the day. When it cannot be read, every field in which the item differs from this copy's base counts.
+     - **An echo tells nothing.** A shared invitation brings a value that the space sent before into the observer's copy by itself. So nothing is told of a field whose new value is the item's, the one the item had when the version was first left, or the one that the source's stored version had then. For this the observer's state keeps, beside the shared fields of the item, which fields waited and what the source's version had in them: values the space had itself, and never a private description or link.
+     - A version that has nothing to bring and nothing to tell is not left: it is stored with its ETag, as today.

-7. **The member's value wins, as today, and they are told once what it replaced**, by a `calendar_change_overwritten` in their own tenant. One rule for the source, an observer, a move that compares two copies, a version that was left (5) and a push that merges.
+7. **The member's value wins, as today, and they are told once what it replaced**, by a `calendar_change_overwritten` in their own tenant. Only an observer's does not win over what the space chose later or what waits for its push (5); there nothing is replaced, and the notice is that of 5. One rule for the source, an observer, a move that compares two copies, a version that was left (5) and a push that merges.

-| O the same field, which has the value it had when the version was left | the same | the same | O's comes over it, told once with that value | not shown |
-| O the same field, which got another value in the space since | the same | the space's stays, nobody told | the space's stays, O told once | T-OBSERVER "retitled later", 2 |
+| O the same field, which the waiting change changes | the same | the same | the space's stays, in every calendar it goes to; O told once | not shown |
+| the same, in two versions while it waits | the same | the same | the space's stays; O told once, for the last version | not shown |
+| the same, and O's new value is the space's, or the one that was sent before it (an echo) | the same | nothing to write, nobody told | as today | `boundCalendarSyncRaces`, "is not replaced by the earlier change an observer's calendar brings" |
+| O a field in which their copy had the space's own value before | the same | never comes, nobody told | comes, for it was made on that value | not shown |
+| O any field, which got another value in the space since | the same | the space's stays, nobody told | the space's stays, O told once | T-OBSERVER "retitled later", 2 |

+- An observer who sets a field, by their own hand, to the very value that the source's calendar has, while a newer change of the space waits for its push, is not told that the space's stays. Nothing tells that from the echo of a shared invitation. The value is no work of theirs that is lost: the space had it until the newer change. Every other edit of an observer arrives or is told.
+- An echo that comes later, when no change of the space waits any more, is written as any change of the observer's, as today, and the value it replaces is told. Only the values of the last sent version and of the item are known, not every value the space ever had, so an echo of an older one is told of as an edit: a notice more than needed.

-- Fails today: O, 4; also with a trash that was sent and one that failed, with the same field, with two versions while it waits, and when the observer's binding ends or becomes the source before. T-OBSERVER "retitled later": the space's later title stays and the observer's member is told once. The calendar's cursor moves on while a version is left, and the space's item in the trash is not written.
+- Fails today: O, 4; also with a trash that was sent and one that failed, and when the observer's binding ends or becomes the source before. T-OBSERVER "retitled later": the space's later title stays and the observer's member is told once. With the same field that waits for its push, and with two versions of it while it waits: the space's value stays in the space and in the source's calendar, with exactly one notice, also after two more passes; another field of the same version arrives. No notice when the value is equal or an echo, and one when the same version brings an echo in one field and an edit in another that waits. An observer whose copy had the space's value before they changed it gets theirs in. `boundCalendarSyncRaces`, "is not replaced by the earlier change an observer's calendar brings", stays as it is, the stored ETag included. The calendar's cursor moves on while a version is left, and the space's item in the trash is not written.

-- Fails today: T-SOURCE (9) and T-OBSERVER (3), told once in the member's tenant with the replaced value, also after two more passes and a full listing; T-SILENT and the controls stay silent. The same after the member's own move, for a time, a place, a rule and two fields at once; with a stop between the two transactions, where the next run tells the value, also when that run meets a newer version and stops too; with a version that owes both texts, which gives two notices; twice on a server without ETags, which gives one each time; with one instant under two zone names, which gives none; with a rule set in the app; with a newer version of an unsettled day; and a day that is only settled tells nothing. The text in both languages. No notice, record or log has a private description, link or alert.
+- Fails today: T-SOURCE (9) and T-OBSERVER (3), told once in the member's tenant with the replaced value, also after two more passes and a full listing; T-SILENT and the controls stay silent. The same after the member's own move, for a time, a place, a rule and two fields at once; with a stop between the two transactions, where the next run tells the value, also when that run meets a newer version and stops too; with a version that owes both texts, which gives two notices; twice on a server without ETags, which gives one each time; with one instant under two zone names, which gives none; with a rule set in the app; with a newer version of an unsettled day; and a day that is only settled tells nothing. The text in both languages. No notice, record, log or state of another member has a private description, link or alert.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
