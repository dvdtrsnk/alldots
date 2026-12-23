---
status: accepted
date: 2026-12-23
area: [mobile]
supersedes: []
superseded-by: null
---

# An open note editor undoes its own edits, beside the session's undo center

## Context

[[2026-12-17-mobile-one-session-undo-center-bridged-to-the-native-undo-manager]] keeps one stack for the session. A
change enters it once the server has it, so typing is one step for each write of the page, and nothing can be taken back
in the pause before that write. That is enough for a shake of the phone. In an editor on a Mac ⌘Z is pressed right
after the key it takes back, several times in a row, and is expected to undo formatting, a move of a block or a
Markdown prefix one by one, with the caret where the edit was.

Storing every edit in the center would fill its 50 steps with one paragraph and make each of them a request. Leaving the
steps to the text view's own undo manager would undo text behind the shared model, which owns the blocks.

## Decision

- **`NoteHistory` belongs to one open editor.** It holds the edits as block lists before and after, typing in one block
  without a pause as one step. It takes them back at once, before they are written as well as after, by a three-way
  merge over the note as it is now, so what came from elsewhere since stays. It ends with the editor's ViewModel.
- **⌘Z in the Mac's note editor drives that history**, through `NoteEditorAction.Undo` and `Redo`. The session's center
  takes ⌘Z anywhere else, also for the note once its editor is closed. A shake of the phone goes on driving the center;
  the iPhone editor does not use the history.
- **An edit is stored in the center as before**, when its write is done. A replay is not: a write that only carries
  edits taken back or repeated in the editor adds no step to the center, so the center never offers to undo an undo.
- **A step that cannot be carried out is taken back as a whole.** When a subpage it brings back does not come out of the
  trash, the note and the history go back to how they were and the reason is shown, so the same undo can be tried again.

## Consequences

- An edit made and taken back in the editor can still be in the center from its write. Taking that one back merges as
  well and changes nothing that is not there any more.
- Another native editor that wants steps finer than a write uses this history, not an undo manager of its own.
