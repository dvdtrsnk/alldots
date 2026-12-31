---
status: accepted
date: 2026-12-31
area: [mobile]
supersedes: []
superseded-by: null
---

# The Mac app's Vim mode reads every key before the app

## Context

The Mac app's Vim mode has to edit any text and move a cursor over any element of a window, on every page, including
pages added later. Shortcuts declared page by page would leave a page or a field out as soon as somebody forgot it.

## Decision

`NSApplication.sendEvent` of the Mac app hands every key press to MacKit's `MacVimController` before the responder
chain sees it. With the mode on, a text view gets Vim's editing (`MacVimEngine`), and elsewhere a cursor moves over what
the accessibility tree and the view hierarchy of the window show. A page does not register anything for it.

What the controller cannot find out by itself, a view says by conforming to a MacKit protocol:

- `MacVimScope` — a part with moves of its own;
- `MacVimGuardedText` — a text view that takes the keyboard only when asked;
- `MacVimTextHost` — an editor of a document, which is entered in normal mode and brings its own blocks and undo.

## Consequences

- A new control is reachable when it is an accessibility element or an editable text view; one that is neither is
  invisible to the cursor and has to be made accessible.
- Key handlers of views and local event monitors do not see a key the Vim mode has used.
- With the mode off, the controller leaves every event untouched.
