---
status: accepted
date: 2027-01-01
area: [mobile]
supersedes: []
superseded-by: null
---

# What a window remembers in memory belongs to one sign-in

## Context

A window keeps some things of its person only in memory, for as long as its SDK lives: the recent searches, what is
staged for the next message to Semp, the notices of Semp they closed. The SDK outlives a sign-out, so the next person on
the device saw them. [[2027-01-01-mobile-a-write-goes-out-only-for-the-account-that-made-it]] settles whose requests are
sent, not what a window keeps and shows.

`sessionEnded` runs only in the window whose session ended. Another window over the same stored session may not learn of
the end at all.

## Decision

**What is kept carries the name of its sign-in.** `KeptForSignIn` in the shared domain keeps a value with the name
`AuthenticatedApi.account()` gives the sign-in, and compares it at each use. For any other sign-in, also of the same
person, and with nobody signed in, the value is empty and what was kept is dropped.

**A screen works with the part of the sign-in it was opened in.** It takes `opened()` once. When that sign-in is over the
part is empty for good and takes no change, so a screen that is still open neither shows the old values nor adds to what
the next sign-in keeps. The changes of the session state only tell an open screen to read again; the rule does not
depend on them.

Rejected: clearing the values in `sessionEnded`. It misses every other window over the same session, and a screen that is
still open would put its values back.

## Consequences

- New state that a window keeps in memory about its person goes into a `KeptForSignIn`.
- The same person who signs in again starts empty, as with everything else a sign-out removes.
- In a window that was not told of the end, an open screen shows what it already drew until it next reads.
- A notice closed in a chat that is still open shows again there once its session ended.
