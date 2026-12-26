---
status: accepted
date: 2026-12-26
area: [mobile]
supersedes: []
superseded-by: null
---

# Both apps share the question before a move of an item in a core module

## Context

Tasks, collections and recordings on the iPhone and their areas of the Mac app ask the same question before a move of an
item: whether others start or stop seeing it, and what goes with it. The words and the alert that shows them are the same
on both apps. Features do not import each other, and a Mac area imports neither another area nor an iPhone feature.

The alternative was to write the wording and the alert in every module that asks, each with its own copy of the same
catalog, which would let the answers to one question drift apart.

## Decision

- `apple/Modules/Core/ItemMoves` builds for iPhone, iPad and Mac. It holds the wording of the question, its alert and
  their String Catalog, over CoreKit's Swift values.
- iPhone features and Mac areas may depend on it, each as `mobile/scripts/architecture-policy.json` allows. This amends
  [[2026-12-21-mobile-the-mac-app-is-a-target-of-its-own-over-the-shared-core]], whose list of modules that build for both
  apps and of modules a Mac area depends on gains `ItemMoves`.
- The rest of each screen stays the app's own.

## Consequences

- A change of the question's words or buttons reaches both apps.
- A screen still decides when it can show the alert, for example not while it shows a sheet of its own.
