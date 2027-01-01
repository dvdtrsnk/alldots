---
status: superseded
date: 2026-12-20
area: [mobile]
supersedes: []
superseded-by: 2026-12-29-mobile-a-recording-outlives-the-loss-of-its-shared-project
---

# A shared space's recordings, recorder and transcripts are served from the space

## Context

A shared space serves the recordings upload, the transcripts and their speakers, candidates and action items, and the
blobs the audio streams from, under `/api/spaces/<spaceId>/api/...` for an owner and an editor to write and a viewer
to read. The space has no Processing proposals database, so nothing in it is paired with an event by a card and nothing
asks Semp for a suggestion. Its `transcripts` app module is on from the space's provisioning and no route changes it.
The personal screens are built once from the window's api by `RecordingsSDK`, and the playback URL of a recording was
assembled by hand from the server address, which skips the path of the tenant.

## Decision

- **A space builds its own screens.** `SpaceContentSDK` makes the recordings, recorder and transcript ViewModels
  through `SpaceRecordingsViewModelFactory`, over `HttpRecordingsRepository` and `HttpTranscriptRepository` made from
  the space's api, so every request goes to the space's path. The factory takes no meeting repository: the page of a
  space's event is not offered. The device's microphone and speaker are the window's.
- **The playback URL goes through the request scope.** `AuthenticatedApi.playbackSource(path)` returns the server
  address and token with the path in the tenant's form, so the blob of a space's recording is read from the space and a
  personal one is read as before. The repository no longer builds a URL.
- **A viewer's screens are read-only in the ViewModel.** `RecordingsViewModel` and `TranscriptViewModel` carry
  `readOnly` in their state, and `TranscriptState.inSpace`, kept for the screen's life from the space's `SpaceAccess`
  like the other space screens. The recorder drops start, stop, retry and import while the member can only read and still
  lets them throw a take away; a transcript drops naming a speaker, taking up an action item and taking one back. Reads,
  the player and the search stay. A write the server refuses as read-only turns the screens read-only (`SpaceAccess`).
- **The app treats Transcripts as on in a space.** The space's overview always has its Recordings row, and its screens
  follow no app module switch.
- **Native screens decide nothing.** A space's overview offers Recordings next to Tasks and opens the space's
  recordings, and a recording opens its transcript in the same space (`AppDestination.recordings` and `.transcript`
  carry the space). A viewer has no recorder and no import, no assign hint on a voice and no action button; a recorder
  that still holds a take stays so the screen can be left. A transcript's event is named and not opened, its notes that
  speak of Semp are left out, and the space's recordings router opens no event, notes or task.

## Alternatives considered

- *A `space` parameter on `RecordingsSDK`.* It would also need the meeting repository and the item repository of the
  page of an event, which a space does not serve, so the unused parts would have to be stubbed.
- *Hiding the controls in Swift from the role.* The decision would be made twice, and the screen model would still
  send the write.

## Consequences

- A new write of the recorder or the transcript must be listed in `RecorderAction.writes()` or
  `TranscriptAction.writes()`; both `when`s are exhaustive, so a new action fails the build until it is decided.
- A space's transcript can carry an event the person cannot open until the meeting page of a space exists.
