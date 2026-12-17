---
status: accepted
date: 2026-12-17
area: [mobile]
supersedes: []
superseded-by: null
---

# One session undo center, bridged to the native undo manager

## Context

A shake of the phone, and ⌘Z on a Mac, take back the last change on Apple platforms. A change is made by screens that
come and go (a task row, the item sheet, the note editor, the calendar, a mailbox), and a person expects the shake to
take back the newest change of the session whichever screen they are on, also after the screen that made it closed.
The shared ViewModels own the writes, so the decision of what a change is and how it is taken back belongs in Kotlin
(`docs/adr/2026-10-24-kotlin-multiplatform-below-native-mobile-ui.md`).

UIKit gives a shake to the undo manager of the first responder. A SwiftUI screen has no first responder, and a text
field or text view that has the keyboard has an undo manager of its own, which is not the window's.

## Decision

- **One `UndoCenter` per session in `:shared:presentation`.** `HomeSDK` owns it and hands it to every ViewModel
  factory. It is not tied to a ViewModel: it runs its own `SupervisorJob` scope on `Dispatchers.Main.immediate`, so an
  undo outlives the screen that made the change. A screen stores a change only once the server has it, as a pair of
  writes (undo and redo) that read the item as it is then, so a change made since is kept. `UNDO_LIMIT` (50) changes are
  kept, as many as the system's undo manager keeps by default on a phone.
- **A new change ends the redo.** Storing a change clears the redo stack, and an undo that finishes after a change was
  stored does not put its step on the redo stack.
- **Only a write that happened makes screens read again.** `replays` counts finished undos and redos that wrote; a
  refused or unreachable one does not.
- **The bridge registers what the center stores.** `UndoBridge` in the app target registers one entry per stored
  change with `UndoRegistrar`, whose handler calls the center's `undo()` or `redo()` and then registers the opposite
  entry. The undo manager's own entries are the system's menu and alert; their text names the kind of change in the
  app's own words.
- **The registrar follows the manager that receives the shake.** It keeps mirrors of what it registered and moves them
  into the first responder's manager (`follow`). When a text view changes, the registrar clears that manager's own
  typing and registers its steps again, so only the center's steps remain. Registration is never disabled: undoing
  while it is disabled raises an exception in `NSUndoManager`.
- **UIKit only where SwiftUI has no API.** `shakesToUndo()` (DesignSystem, `View+ShakeToUndo.swift`) keeps an invisible
  first responder behind the screen on iOS; on macOS it does nothing, because the Edit menu and ⌘Z reach the window's
  undo manager.

## Consequences

- Every new undoable change goes through `UndoCenter.record` (through `ItemUndo`, `CalendarUndo`, `MailUndo`,
  `CollectionUndo` or `NoteUndo`), never through a native undo registration of its own.
- A change is stored after the write finishes; a shake before the note editor's write pause finds nothing to take back.
- Not every change has an inverse as one write: series deletes, repeating events, sleep nights and restoring mail from
  the trash or archive are not undoable yet.
