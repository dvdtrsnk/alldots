---
status: accepted
date: 2026-12-29
area: [mobile]
supersedes: []
superseded-by: null
---

# The read of a created task follows it

## Context

`2026-12-26-mobile-a-waiting-change-keeps-its-address-and-its-text-is-listed` lets only undo and redo follow a moved
item (`FollowsMovedItems`), so that a screen learns of a move and replaces itself. The server makes a task in the space
of its project, so the read that follows a create sent to the personal tenant can be answered `410 item_moved`. No screen
shows that task yet, and a create reported as failed is sent again.

## Decision

The read of a just-created task follows the item, beside the steps of undo and redo. This narrows the rule of that
record; its other decisions stand, and every other read of a screen still fails on a moved item.

## Alternatives

- Reporting the create as done without reading the task: the caller would have no item to show or open.
