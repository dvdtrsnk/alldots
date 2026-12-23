---
status: accepted
date: 2026-12-22
area: [mobile]
supersedes: []
superseded-by: null
---

# A note merge pairs the blocks that are alike, and an open editor follows it

## Context

[[2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device]] merges a stale note three ways. It pairs the blocks
both sides changed by position, lets a reread wait for the editor's own write, and says nothing of a write the server
refuses for another reason than its version. With the Mac app, one note is often open in two places at once: a window,
a second window and the iPhone. Then positions mislead (a block split in two on one side shifts all pairs after it, and
the merge mixes texts that have nothing in common), an editor shown beside another must take the merge in without
losing its caret or what is being typed, and a refused text must not disappear behind the next change.

The alternative, to compare whole documents by character, keeps no block: ids, types and the caret are lost. A CRDT on
the device stays rejected for the reasons of that decision.

## Decision

The rules below change §4, §6 and §8 of [[2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device]]. Everything
else in it stays in force.

1. **Pairs.** Between two fixed points a block one side left as it was is paired with itself. The others are paired, in
   order, with the block whose text starts and ends most alike, so a block split in two pairs with its first part. As
   many blocks written anew as there were are paired position by position. A block both sides wrote an unlike text in
   place of becomes two.
2. **Text.** Of a stretch both sides changed stays what neither took away, with what each wrote where it wrote it. In
   one place the local characters come first, unless only the remote ones go on with the word before them.
3. **Ids.** The same pairs give the blocks of a page read again their ids. The block being typed in keeps its own
   beside a block added elsewhere, so the caret stays.
4. **After a stale write** the editor shows the page read again, with what was typed since that write merged into it.
5. **A refusal** other than `404`, `409` and `412` keeps the text on the device and the write answers
   `PageWrite.Refused` with the reason. The editor edits its next change from that text, and writes even a change that
   only takes the refused one back. A text a space refuses because the member is a viewer leaves the page instead
   ([[2026-12-22-mobile-a-text-refused-for-a-viewer-leaves-the-page]]).
6. **Freshness.** A page a write answered for stays fresh, unless a change of it was announced since the write went out:
   that change may have followed it.
7. **Live rereads.** A note editor reads an announced change after its own waiting write, not only when none waits.
8. **Typing.** An editor sends the whole line together with the text it was typed in (`SetRuns.from`). What reached the
   line from elsewhere before the editor showed it, as while the iPhone holds typing back for a pause, is merged with it
   by character, not overwritten.

## Consequences

- An open note shows what another device saved without being reopened, also while the person goes on typing.
- Two texts written in one place still stand side by side, as before, but only the blocks that are alike are mixed.
- Every editor, native ones to come too, has to send `from`; without it a line that changed elsewhere meanwhile is
  overwritten.
