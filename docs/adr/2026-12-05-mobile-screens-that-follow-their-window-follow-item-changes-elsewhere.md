---
status: accepted
date: 2026-12-05
area: [mobile]
supersedes: []
superseded-by: null
---

# Mobile screens that follow their window follow item changes made elsewhere

## Context

[[2026-11-16-open-mobile-screens-reload-after-any-write-of-their-window]] made every open screen reload quietly after
a write of its own window, through `ItemChanges`, and left changes made elsewhere to a later decision.
[[2026-11-20-mobile-screens-follow-the-sync-socket]] then connected each window to `WS /api/sync`, but raised topics
only for the calendar, the invitations and the mail screens. A task, project, person, Journal day or page changed on
another device, or by Semp, therefore showed on the tasks, projects, people, Journal, overview and item screens only
when they were opened again, and an open note did not show a page changed elsewhere until it was closed. Testing two
devices side by side found that every one of these screens stayed stale.

Giving each of those screens its own topic and its own set of database keys would repeat for the socket the contract
the 2026-11-16 decision avoided for writes: every new screen would have to name what concerns it, and missing one is
invisible.

## Decision

- The socket raises one more topic, `SyncTopic.ITEMS`, for an `item` or `relation` frame of any database except the
  mail databases (`mailboxes`, `folders`, `emails`, `threads`), whose rows change all the time while a mailbox syncs
  and which the mail topics already cover, and for the `invalidate` frames of scope `doc`, `inboxCards`, `overview`
  and `badgeCounts`. Frames within 300 ms of each other still raise once, and every topic is raised after each
  connect.
- `HomeSDK` merges `ITEMS` into the window's `ItemChanges` as its `elsewhere` flow, beside the changes of the offline
  layer. Every screen that reloads after a write of its window therefore also reloads, quietly and by the rules its
  `Refresh` already has, after a change the server reports. A screen that should not read back its own writes (the
  Podrobnosti sheet, which reconciles them itself) follows `elsewhere` alone.
- An open item screen reads its page again in place (`ItemPageFlow.reread`), keeping what it shows when the read
  fails, and closes when the item no longer exists. An open note reads its page again in place
  (`NotePageStore.reread`) on any item change as well as on a `doc` frame of its page; it skips a version it already
  holds (the echo of its own write) and drops an answer that arrives after a change, a write or another read, so it
  never replaces typing it has not written yet. The blocks the new version leaves unchanged, and the blocks changed in
  place between unchanged neighbours, keep their ids, so the caret of the block being typed in stays
  ([[2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device]] governs how a write meets a change made
  elsewhere).

## Consequences

- A change made by anyone outside the window reaches every open screen that follows its window within the socket's
  300 ms gathering and one read, with no code per screen; a screen added later that follows `ItemChanges` gets it too.
- One change elsewhere causes one quiet reload per open screen, the screens under the top of a stack included, as a
  write of the window already did. A mailbox syncing raises no `ITEMS`.
- A window in the background is still not told; the read of everything after the reconnect brings it up to date.
- A note open on two devices shows the other device's typing a moment after each of its writes; two devices typing in
  the same block at once still meet in the three-way merge of the write.
