# Corrections of sp-a88b11ee-d585-487f-a21d-8ca75c6a642a

## A page is merged only after a refusal, and three limits (2027-01-01, requests 250 and 251)

**Question.** The record let the read before a save merge the page at once when the server had another version. Checked at `18b7cd762`, that lost text which the code before the change kept: a member typed without an answer, another person changed the page, and the member was a viewer by then. The refusal was listed against the merged version, the open editor went on from the old one, and its next save was merged as if its earlier text had been deleted. The code at `23e585ff0` repairs this, and its search for other losses found more that the record did not say.

**What was checked.** The same random orders of steps (typing, saves that are stored or not and get no answer, moves, changes of another person, a role taken away, ends of the app) ran on the code before the change and on `23e585ff0`, 230,000 of them, and 70,000 more with other seeds.

- In the 230,000 a typed text is missing only after the change in 24 orders and only before it in 240.
- 18 of the 24 need an editor that outlives the process of its app. That does not occur: no editor state is saved, and when the editor ends with the process none of the 18 loses text.
- In 3 of them (seeds 635531, 1042196, 1217140) a word lacks a letter after two people rewrote one place. `NoteMerge.merge` does it, which this record leaves as it is: with the answer not lost the code before the change gives the same word in the first two, and in the third its first merge cuts the same letter and a later doubling hid it.
- In 3 of them (seeds 803268, 1046570, 1220342) a text is refused for a viewer, and a later refused text of the same page takes its place in the list. When the device is told of the move earlier, the code before the change loses the same text.
- In the 70,000 a text is missing only after the change in 10 orders and only before it in 73. One of the 10 is the cut word again. In the other 9 the change of the other person or the move falls one request earlier, because of the additional read; put there for both, the code before the change loses the same text. Two of them (seeds 2113871, 2200647) are the limit on an open editor that has not learned the newer version.
- The text of the other person lacks letters only after the change in 2 orders of the 230,000 and only before it in 9.

**Rejected.**

- *Merging with the read, and a limit for viewers*: it would add a loss of text that the code before the change does not have.
- *No order at all in which a text is missing only after the change*, the rule the controller set first: what is left comes from `NoteMerge.merge` and from the list that holds one refused text of a page, and neither is part of this record.

**Decision.** By the controller on 2027-01-01; the owner was not asked. The repair merges only after a `409` or `412`, which costs one save that is known to be refused and one more read for each merge. What is left is written as three limits. The other changes say what the code has to do where the record was silent or not exact: equal letters and blocks, two copies of one version, a file that cannot be replaced, the answer to a writer whose page was merged, and the offline state.

Exact changes:

- Task, point 1:

`````
   - When the file cannot be written, the save goes out all the same.
`````

  became

`````
   - When the file cannot be written, the save goes out all the same. When it cannot be replaced after a merge, the merged text goes out too, against the version that was read, and the file keeps what it held.
`````

- Task, point 2:

`````
   - The version is still `etag`: the server did not take the text. The local text that the page holds then goes out against `etag`, without a merge, and is remembered in place of the other.
   - The version is another one: the page is merged as in point 3 and goes on as after a `409`. The remembered text is removed with the merge, as no save against the old version can be taken any more.

`````

  became

`````
   - The version is still `etag`: the server did not take the text. The local text that the page holds is remembered in place of the other.
   - The version is another one: the remembered text stays, as it may have made that version.
   - In both cases the local text then goes out against `etag`, without a merge. A page is merged, as in point 3, only after a `409` or `412`, and the remembered text is removed with the merge. So a viewer is refused the text as it was written, against the version an open editor goes on from, and the read merges nothing into it.

`````

- Task, point 2:

`````
   This read is not one of the `MAX_PAGE_MERGE_ROUNDS`.

`````

  became

`````
   This read is not one of the `MAX_PAGE_MERGE_ROUNDS`. A read that succeeds does not end an offline state; an answer to the save after it does. Otherwise a connection that loses only saves would start one try after another without a pause.
   When a merged page is then saved or waits on the device, its writer is answered `PageWrite.Merged` with the new version, also when the merge is the text it sent, and the windows are told. A writer that named no version is answered `Saved` when its own text is saved.

`````

- Task, point 3:

`````
left out when the server's text holds neither it nor one made of it. Every other
`````

  became

`````
left out when the server's text holds neither it nor one made of it, that is a changed block whose text is written on from its text. Every other
`````

- Task, point 3:

`````
its type, indent, done, toggle and page id are each taken
`````

  became

`````
its type, indent, done, toggle, page id and `preservedType` are each taken
`````

- Task, point 3, a last item, was added:

`````
   - equal blocks, or equal characters in a line, can make the comparisons contradict each other: an element of the server's text is paired with one of `base` and with one of the remembered text that are not paired with each other. When the server's text is then at least as near to `base` as to the remembered text, counted by the elements left without a pair, the remembered text was not taken, and `base` stays: the whole text when blocks contradict, the whole text of the line when characters do. Otherwise the lines above apply.
`````

- Task, point 4:

`````
is merged by point 3 with the base of the newer one as the server's text.
`````

  became

`````
is merged by point 3 with the base of the newer one as the server's text, or over its own base when both copies name the same `etag`.
`````

- Touches:

`````
and `mobile/shared/umbrella/src/jvmTest/`: the tests whose requests change through the additional read, and only for that
`````

  became

`````
and `mobile/shared/umbrella/src/jvmTest/`: the tests whose requests change through the additional read, and only for that. `SpaceKeptDataTest.kt` also gets the rows of *Acceptance criteria*
`````

- Touches, an item after `OfflinePagesTest.kt`, was added:

`````
- `mobile/shared/data/src/jvmTest/kotlin/cz/alldots/app/data/FullDiskPagesTest.kt` (new)
`````

- Out of scope, the cases that store a piece twice, a last item, was added:

`````
  - Equal letters or blocks side by side leave open which one the server holds, and `base` stays as the server's text is at least as near to it (point 3).
`````

- Out of scope, three items after the one on a text refused for a viewer, was added:

`````
- A text that is refused for a viewer against a newer version than the one an open editor names. It is listed against the version the page had then. An editor that has not learned that version, because no answer since has told it, as when the save right after a merge is the one refused, goes on from its old one, and its next save is merged as if somebody else had deleted what it typed before: the list then lacks that text. This is older than this change.
- A word or a line that two people rewrote at the same time. `NoteMerge.merge` works by character, so a word of either can lack letters or run into the other's. Until now a doubled piece could hold the whole word beside it, by chance.
- Two texts of one page that are refused for a viewer one after the other. The list of refused changes holds one text of a page, the later one. The read of point 2 tells the device of a move one request earlier than before, so the first text can be refused, and then replaced, where it waited until now.
`````

- Acceptance criteria, `NoteMergeTest`:

`````
the same word typed by both; a changed type and a ticked box.
`````

  became

`````
the same word typed by both; a changed type and a ticked box; one of two equal letters taken away, the save taken and not taken; a second equal letter typed, one of two equal paragraphs taken away and a second equal paragraph typed, each with the save not taken.
`````

- Acceptance criteria, `OfflinePagesTest`, items after its last row, was added:

`````
- `FullDiskPagesTest`: the file of a page that remembers a text cannot be replaced, and the server holds that text: the merge goes out and is taken.
- `SpaceKeptDataTest`:
  - a save gets no answer, another person changes the page and the member is a viewer then: the text is listed as it was typed on, with all of it, when the editor saves once more. The same after a new start of the app, after another save without an answer and after both, each with the change of the other person before the refusal and after it;
  - an editor whose page was merged, by its own save or in the background, goes on from the new version: a text refused for a viewer after that holds everything it typed;
  - the read before a save is answered and the save is not: one read and one save go out, no more, and the text stays.
`````

- Acceptance criteria, `MovedPagesTest`:

`````
it stays deleted. The page moves,
`````

  became

`````
it stays deleted. Two copies with one version meet, the older one with a remembered text: that text stays remembered, and what the newer copy has in its base is not taken for a save. The page moves,
`````

**Who read it.** One auditor compared the changed text with the code at `23e585ff0` and found seven places to correct. A second one, who had not seen the text before, read those seven after the correction and found nothing. The controller approved the text on the condition that this second reading finds nothing.

## The record names no file outside the repository (2027-01-01, review of #2840)

**Question.** The review bot found that *Execution* sends the implementer to a patch in the storage of one thread, which another machine or a later thread may not have.

**Rejected.** *Copying the patch into the record*: the criteria already say what the test server and the relay have to do.

**Decision.** At the spec desk on 2027-01-01, as the finding is right; neither the owner nor the controller was asked. Nothing else of the record changes.

Exact changes:

- Execution, an item was removed:

`````
- The harness of the measurement is a patch against `18f53356d`, in the storage of the thread that measured: `~/.bb/thread-storage/thr_qq4r2jm564/doubling/`. It is for reading and for a try of one's own; its hook in `ApiClient` does not go into the pull request.
`````

## Actor and model

Actor: `claude-delegated-by-david`, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: `claude-opus-5-6`. Date: 2027-01-01.
