---
status: accepted
date: 2026-12-30
area: [mobile]
supersedes: [2026-12-29-mobile-a-recording-outlives-the-loss-of-its-shared-project]
superseded-by: null
---

# A recording outlives an event that moved or went

## Context

A recording exists once. The page of its event is asked for before the first upload, and the server answers that
question "not found" for an event that is not where it was asked for, or is in the trash, while it takes the upload
itself wherever the event is. A screen can also close with a running take: the sheet of an event closes when the event
is gone, and a person can close it themselves.

## Decision

The rules of [[2026-12-29-mobile-a-recording-outlives-the-loss-of-its-shared-project]] stand: the device keeps a take of
a space from the moment its file exists, a lost space or a member who can only read hands it to the person's own
recordings, a note of an earlier run is decided after the list of spaces was read, and a file the device cannot keep is
uploaded as before. Its other rules on spaces' screens stand too. These are added:

- A question for the page answered "not found" does not stop the upload. An event that is an item's own id is sent with
  the file, and the server puts it where the event is. When that upload is answered "not found" or is refused, or the
  event is a day of a repeating event with no item yet, the recording becomes the person's own, without an event: in a
  space it is handed over, whatever the role, after the rule of a lost or read-only space was asked; in the person's own
  tenant it is uploaded without the event once. A page that was had is not asked for again, and is asked about when its
  upload is refused. A retry starts with the event again.
- A space's file that could not be handed over while the person may still write there stays with the screen. The outbox
  remembers it in the process, once the screen is gone, and each round tries the hand-over again instead of asking for
  the role, which would delete the take.
- A screen of a space closed with the microphone open stops, keeps and hands over the take, whatever the role. A take
  thrown away is dropped. In the person's own tenant the take is dropped as before.

## Consequences

A recording can end up in the person's own recordings although they closed the screen on purpose; they can delete it,
and a lost one could not be had back. A hand-over the disk refused is forgotten when the app ends before one succeeds.
