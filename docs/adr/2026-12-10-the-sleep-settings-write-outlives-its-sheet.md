---
status: accepted
date: 2026-12-10
area: [mobile]
supersedes: []
superseded-by: null
---

# The sleep settings write outlives its sheet

## Context

[[2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting]] runs a shared screen ViewModel's work in
`viewModelScope` and has releasing the Apple bridge close it, so nothing a ViewModel started outlives its screen.
The sleep sheet holds the settings and shortcut triggers the person changes and writes them once, when the done button
is tapped or the sheet is pulled down. At that moment the sheet is already going away, so releasing its ViewModel would
cancel the write before its answer arrives.

## Decision

The sheet's commit keeps its ViewModel alive until the write is over:

- Committing starts a task that holds the sheet's ViewModel adapter and polls the shared state until `saving` clears.
  The bridge is therefore released, and the shared ViewModel closed, only after the write and the overview read that
  follows it.
- The wait is bounded and longer than the two requests it covers, the write and the read after it, each of which can
  take the full request timeout.
- A commit asked for while another write runs is not dropped: it compares the settings with the server's again once
  that write is over and writes what still differs.
- A failure after the sheet is gone is shown to no one; the next time the sheet opens, it shows what the server holds.

This narrows the lifecycle decision for this one case: persisting what the person already changed. A new ViewModel
whose work must survive its screen needs a decision of its own.

## Consequences

- Leaving the sheet right after a change keeps the change, also while a plan write is still running.
- The sheet's ViewModel can outlive its screen by the length of that write, never longer than the wait limit.
- A write that is still running when the wait limit ends is cancelled with the ViewModel; the server may or may not
  have applied it.
