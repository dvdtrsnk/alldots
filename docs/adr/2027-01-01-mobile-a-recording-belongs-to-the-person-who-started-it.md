---
status: accepted
date: 2027-01-01
area: [mobile]
supersedes: []
superseded-by: null
---

# A recording belongs to the person who started it

## Context

A recorder can outlive the session it was opened in: a window of the iPad in the background keeps its recorder while
the person signs out in another window and somebody else signs in there. A recording takes minutes, and the recorder
sends its first request only after Stop. Bound to the account of its first request, as every screen is, the recorder
sends the recording of one person with the session of the next, or sends nothing at all for the one who uses it now.
A recording exists once, so refusing to send it is not enough.

Two decisions stay accepted. This one adds to both, with the exceptions named below:

- [[2026-12-30-mobile-a-recording-outlives-an-event-that-moved-or-went]] says how the device keeps a recording of a
  shared project and hands it over.
- [[2027-01-01-mobile-a-write-goes-out-only-for-the-account-that-made-it]] says that the work of a screen belongs to
  the account of its first request.

## Decision

**Whose it is.** A recording belongs to the person signed in as the microphone opens, or as an imported file is taken,
each recording anew. The recorder takes the session of that moment and reads from it the name under which the device
keeps the person's recordings, since it cannot be read after a sign-out. That requests nothing and does not settle the
account of the screen. In a shared project the upload waits for the name.

**Who sends it.** Only a session of that person. Who is signed in is asked before each upload, a retry included, and
again when one did not succeed. The session the recording began with is the same person, also when the device has no
name for them. Another session belongs to the same person only when the device has a name for both and the names are
equal. An upload is the exception to the rule that a screen works for the account of its first request: its requests,
and the questions for the person's role while the recording is in hand, name the account of the session that was asked
about. An upload under way is waited for, and one that succeeds is done whoever is signed in by then.

**What comes first.** While the screen is open, this question comes before the rules for a lost or read-only project
and for an event that is gone: those are about the person of the recording, and the answers for anybody else say nothing
of it. `nextTakeStep` is the one rule for both.

**Somebody else, or nobody, is signed in.** The device keeps the file among the own recordings of its person in
`RecordingOutbox`, without its event and its project, and sends it when they are signed in on the device again. The
recorder ends and says that the recording belongs to the person who was signed in when it began, that the device keeps
it, and that it is sent when they sign in there again. It names nobody. The Mac says the same and counts no upload.

**It cannot be kept.** When the disk is full or the name is not known, the file stays in the recorder as a failed
upload. Retry tries to keep it again and sends nothing while its person is not signed in. That is the exception to the
rule that the recorder of a viewer drops `Retry`: where the project can only be read, a file whose person is not signed
in can still be kept by it, and nothing else is retried. A copy the device has, whose note it cannot rewrite, is left to
the outbox as the screen goes.

**The session ends with the microphone open.** A recording of a shared project whose screen goes is kept for the one
who started it, also when nobody or somebody else is signed in by then. The Mac is the exception: its one recording
belongs to the app, which throws it away at the end of a session and says so.

## Consequences

- A recording that nobody was signed in for, or whose person's name was not read before the session ended, is sent for
  nobody and is lost with its screen.
- A recording can be both in the shared project and among its person's own: the server took the upload, no success
  reached the recorder, and its person was not signed in any more. Two copies are accepted, for the other choice is none.
- A recording at an event reaches its person without the event when it had to be kept.
- It waits on the device for as long as its person does not sign in there again.
- A new way for a recording to move on is a row of `nextTakeStep`, and a new request about one names the account of its
  person's session.
