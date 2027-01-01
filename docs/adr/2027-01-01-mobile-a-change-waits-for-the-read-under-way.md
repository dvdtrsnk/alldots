---
status: accepted
date: 2027-01-01
area: [mobile]
supersedes: []
superseded-by: null
---

# A change waits for the read a screen has under way

## Context

[[2026-11-16-open-mobile-screens-reload-after-any-write-of-their-window]] and
[[2026-12-05-mobile-screens-that-follow-their-window-follow-item-changes-elsewhere]] make every open screen that follows
its window reload after each change. A load of most screens replaces the one under way, so a change that came during a
read cancelled it and started it over. On an account whose data changes all the time the reads took longer than the
pauses between the changes: a screen kept loading for as long as they came, and the server answered requests nobody
waited for. Several screens that follow the same change also asked for the same lists at once.

Gathering changes for a longer time was the alternative. It delays every reload, also on a quiet account, and still
restarts a read that takes longer than the pause.

## Decision

- A screen whose reload replaces its read names that read to `reloadOnChanges` as `reading` (a flow of a screen calls
  `reloadAfterReads`). A change waits for it, its answer is shown, and one reload follows for all the changes told of
  meanwhile. A reload the person asks for still replaces the read at once.
- A screen names no `reading` when its reload does not replace a read, or when waiting is wrong for it. The Journal, the
  list of calendars and the invitations leave a change out while they load. The sleep sheet restarts its reread
  (`SleepSession.reread`), since a write may need it to stop. The sharing of a project restarts its quiet read, as the
  job it would wait for is also its poll, which ends only with the move of the project.
- The offline layer sends identical reads that wait for the server once (`KeptReads.shared`) and gives all who asked the
  same answer. Reads are identical when the account, the request and everything known when they were asked for (the
  change signals, the clears, the acknowledged writes) are equal, so a read asked for after a change never gets an
  answer asked for before it. The request runs in the scope of the layer and goes on when the screen that asked first
  closes; its answer is kept for the next.

## Consequences

- A screen shows an answer after one read however often its data changes, and what it shows may be older than the last
  change by one more read.
- A new screen that follows its window passes `reading`, unless its reload leaves a running read alone.
- A closed screen no longer stops its request, so the answer may be read and kept with nobody waiting for it.
