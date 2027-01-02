---
status: accepted
date: 2027-01-02
area: [mobile]
supersedes: [2027-01-01-mobile-a-page-remembers-the-save-that-was-not-answered]
superseded-by: null
---

# A kept file stays readable to the release before

## Context

The device keeps texts, changes and recordings that the server does not have yet, in JSON files. The releases up to
v0.2.2 refuse a file with a field they do not know. A page file they refuse is deleted with its text, a queue they refuse
is taken for an empty one and overwritten, and a recording they refuse is never sent. They also delete a recording of a
shared project that an earlier run left, when its person may write there. An older build can follow a newer one on a
device: a fault is sometimes answered by shipping the code before it again.

Rejected:

- To write a new field only when it is set. The file is then lost in just the case the field is for.
- To raise the version of the files. An older release takes another version for a damaged file.
- To say that no older build is ever shipped. Nobody can promise that on the day a release turns out to be broken.

## Decision

1. **Unknown fields are skipped.** `OfflineStore.json`, which reads and writes every file of the offline layer, the
   captures and the recordings, ignores a field it does not know. Such a field is lost when the file is written again.
2. **What an app wrote for the person stays readable to the release before.** A change of a page file, the queue, a
   capture or the note of a recording must leave the older reader with the person's text, change or recording. While a
   release that refuses unknown fields can be the one before, a new value goes into a file of its own, which that release
   does not look at. After that a new field is enough when losing it loses nothing the person made.
3. **What an older release would delete is hidden from it.** The note of a recording for a shared project has version 2.
   An older release leaves a note of an unknown version, and its bytes, where they are, and the next newer build sends it.
   Every other note has version 1.

So the time a refused recording waits for is in `<id>.wait`. A refused value of a note is kept as the text a person reads,
and needs no mark.

[[2027-01-01-mobile-a-page-remembers-the-save-that-was-not-answered]] kept the unanswered text of a page in the page file.
This record replaces it. Its context and the alternatives it rejects are still the reasons for these rules, which add to
[[2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device]]:

4. **One more text, in a file of its own.** A kept page has, beside its base and its local text, the text that was sent
   against the version of the base and of which no answer is known (`KeptPage.unanswered`). It is in
   `<account>/unanswered/`, beside `pages/`, before the request goes out, written after the page's file and deleted
   after it, and counts only beside a local text and the version it was sent against. It goes when a save of the page is
   taken, when the server's text is merged into the page and when the local text is taken out of the page. Every other
   answer leaves it, a `409` too: the HTTP client may repeat a request by itself when its connection breaks, and the
   refusal then answers the repetition. Without room for the file the save goes out all the same and nothing is
   remembered, not an earlier text either.
5. **A read before the next save.** A page that remembers a text reads the server's page before it is saved again, by
   whomever. With the version of the base the server did not take the text, and the local text is remembered in its
   place. With another version the remembered text stays, as it may have made that version. Either way the local text
   then goes out against the version of the base, so a page is still merged only after a `409` or `412`. Every other end
   of the read is what it is after a `409`. This read is none of the merge rounds. A read that succeeds does not end an
   offline state, the answer to the save after it does. A writer is told the version of a merge also when the merge is
   the text it sent.
6. **The merge starts from what both hold.** The base of that merge is the base with every change that the remembered
   and the server's text made alike (`NoteMerge.mergeBase`). A block counts when the server holds it unchanged, a stretch
   of a line when it is the same as a whole between two characters that all three texts hold, and a type, an indent, a
   tick, a toggle and a page id when they are the same. When it stays open which of two equal letters or blocks the
   server holds and its text is as near to the base as to the remembered text, the base stays. Where anything else is
   not certain the base stays too and the merge keeps both.
7. **A move takes it along.** A page carried to another tenant or to the server's id keeps its remembered text. Where
   two copies become one, the local text of the older copy is merged by point 6 with the newer base as the server's
   text; with one version in both, over its own base. The joined page remembers the text of the newer copy, else that of
   the older one when both name one version.

## Consequences

- After an older build took over, a page whose answer was lost can hold a piece twice, a refused recording is sent sooner
  than after its hour, and a recording for a shared project waits for the next newer build.
- A text whose answer was lost is stored once, also after the app was ended, a move or hours without a connection. It
  costs one read before the next save, one more file written before each save, and, where the server has another version,
  a save that is known to be refused.
- A piece can still be stored twice when somebody else wrote directly at it or inside it before the next save, when the
  server replaced an id in it in another tenant, when two copies of one version each remember a text, and when the
  device has no room for the file.
- When the save was not taken, somebody else wrote exactly the same text in the same place and the person then took
  their own back or changed it, the other's goes with it.
- Two files are not written at once. An app that ends between them remembers no text or the one before of the same
  version, and the save of the newer one did not go out.
- Files of the releases before are read as they are. A change waiting to be sent is not converted.
