---
status: accepted
date: 2026-12-22
area: [mobile]
supersedes: []
superseded-by: null
---

# The Habits screen opens offline from what the warm-up read ahead

## Context

[[2026-12-20-mobile-every-target-of-the-overview-opens-offline-from-the-warm-up]] made every target of the Overview
open without a connection, but `GET /api/habits` was not part of the offline set. Without a connection the Habits
screen showed only that the server could not be reached, while the same occurrence could still be completed from the
task list, whose answers the device keeps.

## Decision

This adds to [[2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect]]; what it does not name
stands.

- **`GET /api/habits` joins the offline set**, and the warm-up reads it with the history the screen loads
  (`HABITS_HISTORY_DAYS`), so the kept answer is the one the screen asks for. It sums up many items, so every change
  makes it stale.
- **A queued completion shows on the habit.** An occurrence write of a series (`done` or `wontDo`) that waits in the
  queue sets the state of that day on the habit of the series, and its state of today when the day is the answer's
  today, as the other answers show a queued write. Streaks and rates stay as the server last computed them until the
  write is sent.

## Consequences

- One request more in a warm-up.
- The detail of a habit reads `GET /api/habits/:id` for whether a series is tracked; that read is not kept and still
  needs a connection.
