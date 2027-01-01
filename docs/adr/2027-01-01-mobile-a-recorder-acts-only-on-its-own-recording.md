---
status: accepted
date: 2027-01-01
area: [mobile]
supersedes: []
superseded-by: null
---

# A recorder acts only on its own recording, and none begins without an owner

## Context

Several recorders can be open at once: on the page Recordings and at an event in another tab, in the person's own
things and in a shared project, and in each window of the iPad. The device has one microphone and the app one audio
session. When all a recorder can say to the microphone is "start", "stop" and "cancel", it acts on whatever recording
the microphone holds: a second start deletes the first recording, and Stop on one screen sends the recording of another
one to a place, or keeps it for a person, it does not belong to.

Three decisions stay accepted, and this one adds to them:

- [[2026-11-16-recording-and-playback-use-avfoundation-behind-kotlin-facing-ports]] puts the microphone behind the port
  `AudioRecorder`. `HomeSDK` takes the owner of the microphone described below in place of that adapter.
- [[2026-12-30-mobile-a-recording-outlives-an-event-that-moved-or-went]] says that the microphone and the speaker are
  the window's. That holds for the speaker only.
- [[2027-01-01-mobile-a-recording-belongs-to-the-person-who-started-it]] says whose a recording is, and what becomes of
  one that nobody was signed in for. That case does not arise any more; the one of a name that was not read does.

## Decision

**One owner of the microphone.** `Microphone` in `:shared:presentation` is the only caller of `AudioRecorder`. The
process has one over its one `DeviceAudioRecorder`; `DeviceServices` holds it, and the `HomeSDK` of every window is given
it and passes it to the recorders of every tenant. An SDK without screens has one that never opens. Opening it answers a recording, and pausing, resuming, ending, throwing away, the
clock and the loudness are calls on that recording. Once it ended they do nothing. Nothing acts on "whatever the
microphone holds". The owner knows no recorder, so it keeps none alive; a question for the permission keeps its
recorder until it is answered.

**A second start is refused.** While a recording is open or paused, a start of any other recorder begins nothing,
changes nothing about the running one and says that another recording runs (`RecorderProblem.ANOTHER_RECORDING`). It
names neither the person nor the place. The microphone is free as soon as the recording ended in any way, also by its
screen going; a file on its way or one that failed does not hold it, and neither does a question for the permission: the
first answer that opens the microphone has it.

**The person comes first.** As the permission is answered, in the same step, the recorder asks in this order: is the
microphone allowed, is it free, who is signed in. Only then it opens it. With nobody signed in, or a session that cannot
be read, nothing is recorded and the recorder says that the recording could not start. An imported file is taken under
the same rule, and otherwise stays where it is.

## Consequences

- A person who forgot a recording in another tab or window has to end it there before they can record again. The
  sentence does not lead to it.
- The next person on the device can end the recording of the one before, which is kept for its person, and cannot record
  until somebody does.
- A recorder that is not released after its screen went holds the microphone for the whole app. What keeps a recorder is
  therefore only its screen, on the Mac `TakeCenter`, and an unanswered question for the permission.
- A new call that acts on a recording goes on `Microphone.Recording`, never on the port from elsewhere.
- What becomes of a recording whose own screen goes stays as the decisions above say.
