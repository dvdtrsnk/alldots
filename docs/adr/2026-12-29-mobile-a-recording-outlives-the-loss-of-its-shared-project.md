---
status: superseded
date: 2026-12-29
area: [mobile]
supersedes: [2026-12-20-mobile-a-spaces-recordings-and-transcripts-are-served-from-the-space]
superseded-by: 2026-12-30-mobile-a-recording-outlives-an-event-that-moved-or-went
---

# A recording outlives the loss of its shared project

## Context

A recording made at an event of a shared project is the person's own work and exists once, but it lived only with the
screen: a lost project closed the screen and the file was deleted with it, and a person made a viewer of the project
could only throw their take away. `POST /api/recordings` in the person's own tenant without `X-Event-Id` makes a
recording of nobody's event, and the same bytes sent twice make one item.

## Decision

From the moment the device answers the file of a take or an import made in a space, before its upload starts, the
device keeps the bytes, with a note (space and its project, event, name, media type, time) in the same
atomically written file, and then the note alone, which the hand-over rewrites, in `<directory>/recordings/<owner>/`, beside the captures and, like them, outside what a lost project or a sign-out
removes and per person ([[2026-11-27-inbox-captures-wait-in-a-device-outbox-that-outlives-the-session]],
`CaptureOutbox`).

- When the person loses the space, or can only read it when the take is stopped or an upload did not succeed, the note
  loses the space and the event, and the take is sent to their own `POST /api/recordings` in the background until the
  server takes it. Nothing of the project goes with it. A shared project that came back to the person is not lost.
- A note of an earlier run is decided only after the server's list of spaces was read: handed over when the space is
  lost or the person is its viewer, deleted when they may still write there, kept while nobody can say.
- A file the device cannot keep is uploaded as before.

This record replaces [[2026-12-20-mobile-a-spaces-recordings-and-transcripts-are-served-from-the-space]]. One rule of
it changes: the recorder of a member who can only read no longer drops `Stop`, so a take they have goes on and is
stopped into their own recordings. The rest of it stands:

- `SpaceContentSDK` makes a space's recordings, recorder and transcript ViewModels through
  `SpaceRecordingsViewModelFactory`, over the repositories made from the space's api, so every request goes to the
  space's path. The microphone and speaker are the window's.
- `AuthenticatedApi.playbackSource(path)` puts the path of the tenant into the playback URL; no repository builds one.
- `RecordingsViewModel` and `TranscriptViewModel` carry `readOnly`, kept from the space's `SpaceAccess`. The recorder of
  a viewer drops `Start`, `Retry` and `Import` and lets them throw a take away; a transcript drops naming a speaker,
  taking up an action item and taking one back. A write refused as read-only turns the screens read-only.
- The app treats Transcripts as on in a space.
- Native screens decide nothing: a viewer has no recorder, import, assign hint or action button, and a recorder that
  still holds a take stays so the screen can be left.
- Where the recordings and events of a shared project are offered is as
  [[2026-12-28-mobile-a-project-is-shared-and-its-space-is-never-shown]] says.
- A new write of the recorder or the transcript is listed in `RecorderAction.writes()` or `TranscriptAction.writes()`.

## Consequences

A take the app was still writing when it died is not recovered, nor is one whose upload had not ended in a project the
person still may write in. Deleting removes the bytes before the note, so bytes without a note are a take the app died while keeping, and a
note without bytes is one already sent or thrown away.
