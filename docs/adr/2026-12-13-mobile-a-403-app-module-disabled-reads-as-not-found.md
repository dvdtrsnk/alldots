---
status: accepted
date: 2026-12-13
area: [mobile]
supersedes: []
superseded-by: null
---

# A refusal naming a switched-off app module reads as not found, not as a lost session

## Context

[[2026-11-15-mobile-http-client-is-ktor-and-the-session-lives-in-the-keychain]] maps every `401` and `403` to
`FailureKind.UNAUTHORIZED`. A switched-off app module adds a `403` that has nothing to do with the session: a write to
a database the module closed (an upload of a recording while Transcripts is off, a change to an item of Books) is
refused with `403` and the error code `app_module_disabled`
([[2026-12-10-a-disabled-app-module-closes-its-databases-to-every-reader]]). The Apple recorder rendered that as "You
are signed out. Sign in again." although the session is fine and signing in again changes nothing.

## Decision

This refines "401 and 403 are `UNAUTHORIZED`" of the earlier decision for this one error code and changes nothing else
of it.

- **The client reads the code of the refusal.** A `403` whose error code is `app_module_disabled` is returned as
  `FailureKind.NOT_FOUND`, for a JSON request and for an upload alike, because the answer to a write has the same
  meaning as the `404` the server gives to a read of the same thing: what the screen asked for is not there. A screen
  shows what it already shows for a thing that no longer exists.
- **The status and the body stay as the server sent them.** `ApiResponse.Failure.status` is still `403` and its body
  the error body, so the code that keys on a status reads what it read before: the replay of the offline queue
  (`replayOutcome`: a `401` is a refused session, a `404` of a `DELETE` is done, any other status is refused with the
  kind) and the offline layer's handling of a `404`.
- **Any other `403` and every `401` stay `UNAUTHORIZED`.** Only a `401` ends the session
  (`AuthenticatedApi.onSessionRejected`); this change never makes a `403` end it or keeps a `401` from ending it.
- **`failureKind(status)` is not changed.** It maps a status alone and stays that way; the code is read where the body
  is already read, in `ApiClient.send` and `ApiClient.upload`, which now keeps the error body of a refused upload too.

## Alternatives considered

- **A new `FailureKind` for a closed app module.** Every `when` over `FailureKind` in the shared layer and in both
  native apps would need a new branch and a new string in each catalog, for a message the app already has ("that no
  longer exists"), which is what the person is told by a read of the same thing.
- **Mapping every `403` to `NOT_FOUND`.** A `403` the server gives for another reason (a role that may not do
  something) is a refusal of the person, not an absence, and "signed out" is what the apps said for it before.
- **Mapping it where the screen shows it.** The recorder, the queue replay and each later caller would each read the
  body; the client already has the body and the error code at hand, so one place decides.
- **Changing the status to `404`.** The status is what the replay and the offline layer key on; rewriting it would change
  what they decide for the same answer.

## Consequences

- A refused write to a closed app module shows "That no longer exists." and not "You are signed out", and the session
  is untouched.
- The status-keyed code sees the same status as before: the queue replay still treats such a write as refused and drops
  it, and the kind it drops it with is `NOT_FOUND` (it was `UNAUTHORIZED`). It was never a refused session, because
  only a `401` is one.
- A `403` with another error code, or with a body that has none, is `UNAUTHORIZED` as before. The other refusals of the
  server that are not about an app module (`owner_violation`, `forbidden`, `calendar_read_only`, `database_archived`,
  `computed_readonly`, `schema_locked`, `property_locked`, `approval_required`) are a separate class that this decision
  does not touch: they still read as "signed out" although the session is valid, and whether `REJECTED` fits them better
  is for a change of their own.
- The rule of the earlier decision that `401` and `403` are `UNAUTHORIZED` holds for every `403` except this one.
