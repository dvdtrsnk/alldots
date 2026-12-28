---
status: accepted
date: 2026-12-26
area: [mobile]
supersedes: []
superseded-by: null
---

# An Apple screen with unsent text is not replaced until its views let it go

## Context

An open item may move to another tenant. Its address changes, so the screen that shows it has to be made anew. A screen
made anew loses what somebody typed in it and did not send.

The alternatives were to have whoever replaces screens ask each screen about its fields, which needs it to know every
screen, or to release a field's claim when its view disappears, which also happens to a screen that a later one covers
and that still holds its text.

## Decision

- A view with unsent text, or a sheet of its own that holds some, says so with DesignSystem's `holdsScreen(_:)`.
- Whoever replaces screens puts a `ScreenHold` into the environment of each screen it may replace, and replaces one
  only when `isHeld` is false. It asks again when `changes` is raised and at the time of the replacement.
- A claim ends when the view lets go of it or is gone with its state, not when it disappears. A view that is gone
  raises nothing.
- The iPhone app and the Mac app follow the same rule, each with its own owner of the hold.

## Consequences

- A new field that takes text on a screen that can be replaced needs its mark, or a move discards what was typed in it.
- Without a `ScreenHold` in the environment a mark does nothing.
