---
status: superseded
date: 2026-12-31
area: [mobile]
supersedes: []
superseded-by: 2027-01-01-mobile-a-write-goes-out-only-for-the-account-that-made-it
---

# A page is written only for the account that wrote it

## Context

[[2026-12-31-mobile-a-page-save-outlives-its-item-viewmodel]] and [[2026-11-21-a-note-write-outlives-its-editor-viewmodel]]
let a write of a page go on after its screen closed. Such a write can wait behind another one, and the person can sign
out while it waits. Another person who signs in on the same device would then send the text, or keep it on the device,
as their own.

## Decision

- A write of a page names its author: the account signed in when the person tapped "Save" on an item's page, or when
  typing began in the note editor on a page with nothing unwritten. A step of undo or redo keeps the author of its
  change.
- The write is made only while that account is signed in. This is checked again once its turn comes; for anybody else
  the write is neither sent nor kept, and fails as unauthorized.
- Every sign-in is an author of its own, also of the same person, because signing out removes what the device kept.
- The rule lives below the screens: in the repositories for the text of a page, and in `writtenBy` of the domain for
  the other writes of the note editor. A screen only remembers the author.

This adds to the two decisions above and reverses neither.

## Consequences

- A text that still waited at the sign-out is gone once its screen is closed, as is everything else signing out
  removes.
- While the screen stays open, it still shows the text, and its save fails.
