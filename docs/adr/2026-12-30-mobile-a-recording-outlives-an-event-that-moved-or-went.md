---
status: superseded
date: 2026-12-30
area: [mobile]
supersedes: [2026-12-29-mobile-a-recording-outlives-the-loss-of-its-shared-project]
superseded-by: 2027-01-01-mobile-only-the-person-throws-a-recording-away
---

# A recording outlives an event that moved or went

## Context

A recording exists once. The page of its event is asked for before the first upload, and the server answers that
question "not found" for an event that is not where it was asked for, or is in the trash, while it takes the upload
itself wherever the event is. A screen can also close with a running take: the sheet of an event closes when the event
is gone, and a person can close it themselves.

## Decision

This record replaces [[2026-12-29-mobile-a-recording-outlives-the-loss-of-its-shared-project]] and restates what of it
stands, which is all of it, with the rules for an event that moved or went and for a screen that closes.

Keeping a take:

- From the moment the device answers the file of a take or an import made in a space, before its upload starts, the
  device keeps the bytes, with a note (space and its project, event, name, media type, time) in the same atomically
  written file, and then the note alone, which the hand-over rewrites, in `<directory>/recordings/<owner>/`, beside the
  captures and, like them, outside what a lost project or a sign-out removes and per person
  ([[2026-11-27-inbox-captures-wait-in-a-device-outbox-that-outlives-the-session]], `CaptureOutbox`).
- When the person loses the space, or can only read it when the take is stopped or an upload did not succeed, the note
  loses the space and the event, and the take is sent to their own `POST /api/recordings` in the background until the
  server takes it. Nothing of the project goes with it. A shared project that came back to the person is not lost.
- A note of an earlier run is decided only after the server's list of spaces was read: handed over when the space is
  lost or the person is its viewer, deleted when they may still write there, kept while nobody can say.
- A file the device cannot keep is uploaded as before.

An event that moved or went:

- A question for the page answered "not found" does not stop the upload. An event that is an item's own id is sent with
  the file, and the server puts it where the event is. When that upload is answered "not found" or is refused, or the
  event is a day of a repeating event with no item yet, the recording becomes the person's own, without an event: in a
  space it is handed over, whatever the role, after the rule of a lost or read-only space was asked; in the person's own
  tenant it is uploaded without the event once. A page that was had is not asked for again, and is asked about when its
  upload is refused. A retry starts with the event again.
- A space's file that could not be handed over while the person may still write there stays with the screen. The outbox
  remembers it in the process, once the screen is gone, and each round tries the hand-over again instead of asking for
  the role, which would delete the take.

A closed screen:

- A screen of a space closed with the microphone open stops, keeps and hands over the take, whatever the role. A take
  thrown away is dropped. In the person's own tenant the take is dropped.

The screens of a space:

- `SpaceContentSDK` makes a space's recordings, recorder and transcript ViewModels through
  `SpaceRecordingsViewModelFactory`, over the repositories made from the space's api, so every request goes to the
  space's path. The microphone and speaker are the window's.
- `AuthenticatedApi.playbackSource(path)` puts the path of the tenant into the playback URL; no repository builds one.
- `RecordingsViewModel` and `TranscriptViewModel` carry `readOnly`, kept from the space's `SpaceAccess`. The recorder of
  a viewer drops `Start`, `Retry` and `Import`, keeps `Stop`, so a take they have goes on, and lets them throw a take
  away; a transcript drops naming a speaker, taking up an action item and taking one back. A write refused as read-only
  turns the screens read-only.
- The app treats Transcripts as on in a space.
- Native screens decide nothing: a viewer has no recorder, import, assign hint or action button, and a recorder that
  still holds a take stays so the screen can be left.
- Where the recordings and events of a shared project are offered is as
  [[2026-12-28-mobile-a-project-is-shared-and-its-space-is-never-shown]] says.
- A new write of the recorder or the transcript is listed in `RecorderAction.writes()` or `TranscriptAction.writes()`.

## Consequences

A take the app was still writing when it died is not recovered, nor is one whose upload had not ended in a project the
person still may write in. Deleting removes the bytes before the note, so bytes without a note are a take the app died
while keeping, and a note without bytes is one already sent or thrown away.

A recording can end up in the person's own recordings although they closed the screen on purpose; they can delete it,
and a lost one could not be had back. A hand-over the disk refused is forgotten when the app ends before one succeeds.
