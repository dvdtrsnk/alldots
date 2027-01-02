---
status: accepted
date: 2027-01-02
area: [mobile]
supersedes: []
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

So the text a page was sent with and had no answer for is in `<account>/unanswered/`, beside `pages/`, and not in the
page file as [[2027-01-01-mobile-a-page-remembers-the-save-that-was-not-answered]] says; the rest of that record stands.
It counts only beside a local text and the version it was sent against, so it may be left over when the app ends between
the two files. The time a refused recording waits for is in `<id>.wait`. A refused value of a note is kept as the text a
person reads, and needs no mark.

## Consequences

- After an older build took over, a page whose answer was lost can hold a piece twice, a refused recording is sent sooner
  than after its hour, and a recording for a shared project waits for the next newer build.
- Two files are not written at once. When the second one fails, the unanswered text is not remembered, as when the device
  has no room for the page.
- Files of the releases before are read as they are. A change waiting to be sent is not converted.
