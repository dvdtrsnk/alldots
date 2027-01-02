---
status: accepted
date: 2027-01-01
area: [mobile]
supersedes: [2026-12-30-mobile-a-recording-outlives-an-event-that-moved-or-went]
superseded-by: null
---

# Only the person throws a recording away

## Context

A recording exists once, on the device that made it, until the server has it. The app closes screens that the person did
not ask it to close: a notification or a link opens another one, the event of a sheet is deleted or merged, a page is
opened from the Semp chat over a sheet, the session ends. A screen that takes its recording along loses it, and so does
an app that ends between the stop and the upload.

`POST /api/recordings` takes no idempotency key. Within one tenant it needs none: the server finds the same bytes by
their hash and keeps the one recording. Between two tenants nothing recognizes them.

The page of an event is asked for before an upload. The server answers that question "not found" for an event that is
not where it was asked for, or is in the trash, while it takes the upload itself wherever the event is.

## Decision

This record replaces [[2026-12-30-mobile-a-recording-outlives-an-event-that-moved-or-went]] and restates what of it
stands. Two of its rules end: that a take of the person's own tenant is dropped with its screen, and that a take of an
earlier run is deleted when the person may still write in its space. Its sentence on the microphone ended with
[[2027-01-01-mobile-a-recorder-acts-only-on-its-own-recording]].

[[2027-01-01-mobile-a-recording-belongs-to-the-person-who-started-it]] stays accepted: whose a recording is does not
change. One sentence of it no longer holds: "The Mac is the exception: its one recording belongs to the app, which
throws it away at the end of a session and says so." Its consequence that a recording which had to be kept reaches its
person without the event holds for one whose open recorder found that its person is not signed in; what a screen that
goes leaves follows the table below.

**Who deletes.** A take and its kept copy are deleted once the server has the recording, or when the person throws the
take away (`RecorderAction.Discard`). A screen that goes deletes nothing the device keeps.

**Keeping a take, in every tenant:**

- From the moment the device answers the file of a take or an import, before its upload starts, the device keeps the
  bytes, with a note (space and its project, event, name, media type, time) in the same atomically written file, and
  then the note alone, which a hand-over or a refusal rewrites, in `<directory>/recordings/<owner>/`, beside the captures
  and, like them, outside what a lost project or a sign-out removes
  ([[2026-11-27-inbox-captures-wait-in-a-device-outbox-that-outlives-the-session]], `CaptureOutbox`).
- The owner is the person the recorder took as the recording began, not whoever is signed in as it is kept. Only a
  session of theirs sends it.
- A file the device cannot keep is uploaded all the same while its person is signed in, and goes with its screen.

**A screen that goes**, whatever closed it, and the end of a session among it:

| The take in hand | The person's own tenant | A shared project |
| --- | --- | --- |
| recording or paused | stopped, kept, left to the outbox with its event | stopped, kept and handed over to the person's own recordings, whatever the role |
| on its way or failed | left to the outbox with its event | left to the outbox with its project and event, unless a rule below makes it the person's own |

`RecorderAction.Leave` does the same at once for a recorder that has no screen or is still held by one. The state then
says `keptForItsPerson` when the device has the take and the session it began with is over, a failed upload when it could
not be kept, and a failed capture when the microphone left no file. The Mac's `TakeCenter` sends it at the end of a session
and tells what the state says, once. Nothing asks before the app closes a screen by itself.

**When a take of a shared project becomes the person's own.** Asked in this order, the note then loses the space and the
event, and nothing of the project goes with it:

- The recorder found that its person is not signed in.
- The person lost the space, or can only read it when the take is stopped or an upload did not succeed. A shared project
  that came back to the person is not lost: its take goes to their own recordings with the event of the same id.
- The event is gone: an upload with it was answered "not found" or refused, or it is a day of a repeating event with no
  item yet.

A question for the page answered "not found" alone does not stop the upload. An event that is an item's own id is sent
with the file, and the server puts it where the event is. A page that was had is not asked for again, and is asked about
when its upload is refused. In the person's own tenant a gone event is left out and the file is uploaded without it. A
retry starts with the event again.

A take of a shared project that is to be the person's own, but whose hand-over the device could not write, stays with the
open screen as a failed upload. The screen tries the hand-over once more as it goes, and then leaves the take to the
outbox as one that is to be handed over.

**The outbox** (`RecordingOutbox`) sends the kept takes of the person signed in, one after the other, each to where its
note says and by the rules of `RecordingUpload`:

- A screen of this process holds the takes it made until it is done with them, and no round touches one meanwhile.
- Takes of an earlier run and takes a screen left are decided alike. One of a space is decided only after the server's
  list of spaces was read, and stays while nobody can say.
- A take at an event the device made waits while the creation of that event waits, and then goes with the server's id.
- `recording_linked_elsewhere` means that the server has the recording.
- No answer, an unavailable server, a `401` and a request held back because the session changed end the round. They say
  nothing of the event, and the note stays as it is.
- `recording_busy` means that another request holds the recording or its event for a moment. The take stays as it is and
  goes with the next round, without a wait; the answer itself starts none, and the round goes on with the next one.
- Any other refusal, such as a file that is too large, keeps the take on the device for an hour before it is sent again
  (`REFUSED_CAPTURE_WAIT`), and the round goes on with the next one.
- A take that is to be the person's own although its note could not be written so is remembered in the process, and each
  round tries that again in place of sending it to the space.

**The screens of a space:**

- `SpaceContentSDK` makes a space's recordings, recorder and transcript ViewModels through
  `SpaceRecordingsViewModelFactory`, over the repositories made from the space's api, so every request goes to the
  space's path. The speaker is the window's.
- `AuthenticatedApi.playbackSource(path)` puts the path of the tenant into the playback URL; no repository builds one.
- `RecordingsViewModel` and `TranscriptViewModel` carry `readOnly`, kept from the space's `SpaceAccess`. The recorder of
  a viewer drops `Start`, `Retry` and `Import`, but for a `Retry` that keeps a file whose person is not signed in
  ([[2027-01-01-mobile-a-recording-belongs-to-the-person-who-started-it]]), keeps `Stop`, so a take they have goes on,
  and lets them throw a take away; a transcript drops naming a speaker, taking up an action item and taking one back. A write refused as read-only
  turns the screens read-only.
- The app treats Transcripts as on in a space.
- Native screens decide nothing: a viewer has no recorder, import, assign hint or action button, and a recorder that
  still holds a take stays so the screen can be left.
- Where the recordings and events of a shared project are offered is as
  [[2026-12-28-mobile-a-project-is-shared-and-its-space-is-never-shown]] says.
- A new write of the recorder or the transcript is listed in `RecorderAction.writes()` or `TranscriptAction.writes()`.

## Consequences

- A take the app was still writing when it died is not recovered. Deleting removes the bytes before the note, so bytes
  without a note are a take the app died while keeping, and a note without bytes is one already sent or thrown away.
- A recording can appear among the person's recordings although they closed the screen on purpose; they can delete it,
  and a lost one could not be had back. Nothing tells them that the device kept it, but for the end of a session.
- A file that reached a shared project without the answer reaching the device can exist twice when it then becomes the
  person's own.
- A take the server refuses for good stays on the device, is asked about every hour while the app runs and is shown
  nowhere.
- A hand-over the disk refused is forgotten when the app ends before one succeeds, and the take then goes to its space
  if the person may still write there.
- A recording whose person's name was not read from the device yet cannot be kept and is lost with its screen.
