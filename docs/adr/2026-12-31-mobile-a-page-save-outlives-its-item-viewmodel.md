---
status: accepted
date: 2026-12-31
area: [mobile]
supersedes: []
superseded-by: null
---

# A page save outlives its item ViewModel

## Context

[[2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting]] has `close()` cancel what a shared screen ViewModel
started. The "Edit" sheet of an item's page hands its draft to `ItemViewModel` and closes, so nothing else holds the
text. A save cancelled with the screen, or by the next action of the page, loses it.

## Decision

The saves of an item's page run in a scope of `ItemPageFlow` of its own, not in `viewModelScope`:

- Closing or clearing the ViewModel does not cancel them. Saves run one at a time, each with the version and the
  Markdown its draft was opened with, through the kept pages ([[2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device]]).
- Only the write outlives the screen. Once the ViewModel is closed, the answer changes no state and starts no read.
- Everything else, reading and rereading the page included, keeps running in `viewModelScope` and ends with it.

This narrows the lifecycle decision for this one case, as [[2026-11-21-a-note-write-outlives-its-editor-viewmodel]]
does for the note editor.

## Consequences

- Leaving an item right after "Save" keeps the draft.
- A save that fails after the screen closed shows nothing on a screen of the item. Where the device keeps the offline
  set, it holds the text of a save the server could not take, and lists the text of an item that is gone or that the
  person may only read among the refused changes; otherwise, or when the device could not keep it, the text is gone.
- A save can wait past a sign-out. It names the account signed in when it was given, and a write of a page is made only
  while that account is signed in: for the next one it is neither sent nor kept. The same holds for what is typed in
  the note editor.
  A text that waited is gone then once its screen is closed, as is everything else signing out removes, also when the
  same person signs in again.
