---
status: accepted
date: 2027-01-01
area: [mobile]
supersedes: []
superseded-by: null
---

# A refusal ends only the session it was given for

## Context

[[2026-11-15-mobile-http-client-is-ktor-and-the-session-lives-in-the-keychain]] says that a `401` signs the device out.
A request can still be on its way when its person signs out and another one signs in on the same device. Its late `401`
then signed the next person out and deleted what they had not sent yet. Every window of the iPad has its own
`HttpAuthRepository` and its own storage object over the one stored session, so the sign-in may be that of another
window. A refusal is also how a window learns that its person signed out in another one.

## Decision

- A refusal names the session its request went out with, or its socket was opened with.
- It ends the session of the device only when that session is the one stored now.
- When it is not, but the window that was refused shows it, that window is signed out, without anything being deleted,
  and then reads what is stored now, as a restore does.
- The comparison, the storing and the ending, with the clearing that belongs to it, are one step of the process. A
  sign-in waits for it. No request is sent in it.
- The session state numbers the sign-ins of the process. The iPhone and iPad app makes its tabs anew for each, after
  it cleared up after the one before, because the stream of states keeps only the newest and a signed-out state can be
  skipped. The numbers also tell a window that shows an older sign-in from one that shows the latest.
- An SDK without a window, which has nothing to clear or show, ends no session.

## Alternatives

- Only ignoring the refusal of another session leaves a second window showing the person who signed out.
- Comparing in each window leaves a gap in which another window signs in between the comparison and the emptying.

## Consequences

- A window that none of its requests or its socket told of a sign-out elsewhere still shows its person. Its open
  screens send nothing for the next one ([[2027-01-01-mobile-a-write-goes-out-only-for-the-account-that-made-it]]).
- A sign-in can wait for the removal of what the device kept, which is work on its files only.
