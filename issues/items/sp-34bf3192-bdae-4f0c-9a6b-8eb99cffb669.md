---
schemaVersion: 1
id: "sp-34bf3192-bdae-4f0c-9a6b-8eb99cffb669"
title: "[shared-spaces-5 03/08] Serve a member's calendar feed of a space"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-d67c6628-1b53-4d47-a4a0-fd6185c67c39"
assignees: []
milestone: null
createdAt: "2026-12-20T02:42:49.370Z"
updatedAt: "2026-12-20T04:33:00.892Z"
closedAt: "2026-12-20T04:33:00.892Z"
source: null
approval: {"specSha256":"9574af25dad6e88d21978a59a70120846bb2e56cc190197e47dc605b05157935","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-20T02:53:43.323Z"}
resolution: {"pullRequests":[],"commit":"4229ec061e09512c873fa23073158c0c88b0b966","at":"2026-12-20T04:33:00.892Z"}
---
**Blocked by:** none

## Context

Part of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6), epic sp-d67c6628-1b53-4d47-a4a0-fd6185c67c39. The program's specification
says that every member can follow a space project as a read-only ICS feed through a secret link of their own. This epic
decided (delegated): one link per member and space, for every member including viewers; the feed holds, as iCalendar,
the space's events that the member's own day keeps, from 30 days back to 365 days ahead, one `VEVENT` per occurrence,
with no personal value, alarm, private note or participant; the member creates, replaces and revokes their link, and
leaving the space or being removed ends it; the token is in the URL path and lives until it is replaced or revoked, an
explicit exception to the single-use fragment tokens of other secret links; only its hash is stored, in a global table;
the server answers the link's path and each client prefixes its own server address. Issue sp-b28b5cc5-5689-45a4-909a-b74998723439 adds the clients.

The server today:

- A space has one calendar (the seeded default calendar of kind `own`), and its Events and Tasks.
  `readCalendarTimeline` (`backend/packages/data/src/calendar/timelineRead.ts`) serves a space's timeline as the
  requesting member's own day (`applyMemberDay`, `calendar/timelineMemberDay.ts`): an Event entry is dropped when the
  member's `timelineVisibility` is `hidden` (an occurrence's own value, else its series'), and entries carry the member's
  personal values. It covers stored events, stored occurrences and virtual occurrences of series. An Event stores its
  iCalendar UID in the system property `icalUid` when it has one.
- `runInSpace(tenantId, member, fn)` (`backend/packages/shared/src/tenantScope.ts`) enters a space as a member.
- `backend/packages/data/src/calendar/icalendarWriter.ts` writes iTIP messages with escaping and 75-octet folding;
  nothing renders a feed.
- Global token tables keep only a hash: `sessions`, `password_reset_tokens`, `email_change_tokens`; `auth/token.ts` has
  `generateOpaqueToken`, `hashToken` and `secureCompare`. Global tables added by the program hold ids, roles, states and
  token hashes only. A space's membership ends by leaving, removal, the space's deletion or the member's account purge
  (`backend/packages/data/src/tenancy/`).
- Public routes declare `public: true` with a `publicReason` in `backend/services/alldots-api/src/routeMatrix/`
  (for example the calendar webhooks in `routeMatrix/calendar.ts`); handlers throw `RateLimitedError` for a refused
  rate-limit acquisition (`accountHandler.ts`). A route serves a space when its `routeMatrix/` entry and manifest route
  declare `space: "read"` or `"write"`; `PUT /api/items/:id/personal`, a member's own write, declares `space: "read"`.
  `services/alldots-api/src/__tests__/tenantIsolationRoutes.test.ts` holds one `SPACE_CASES` entry per space route.
- `docs/architecture/tenancy-and-security.md` has "Requests in a space", "Secret links" and the global tables;
  `docs/architecture/domain-calendar-tasks-and-media.md` has "Calendar timeline".

## Task

1. **The table.** A global table `space_calendar_feeds` (baseline and seed edited in place, no migration): the member's
   user id, the space's tenant id, the token's hash (unique) and the creation time; at most one row per member and
   space. It holds no content.
2. **The member's link.** In the space form only (`/api/spaces/<id>/api/...`, `space: "read"`, so a viewer may use
   them; the personal form answers 404):
   - `GET /api/calendar/feed-link` answers `{ "active": boolean, "createdAt": string | null }`;
   - `POST /api/calendar/feed-link` replaces the member's row with a new token and answers
     `{ "path": "/api/calendar/feeds/<token>", "createdAt": string }`, the only time the token is shown;
   - `DELETE /api/calendar/feed-link` deletes the member's row (204, also when none exists).
3. **The feed.** `GET /api/calendar/feeds/:token`, public with a `publicReason`, rate-limited per token hash: an unknown
   token, a revoked or replaced one, or one whose member is no longer an active member of the space answers 404 with
   the same body; otherwise it enters the space as that member and answers `text/calendar; charset=utf-8`, a `VCALENDAR`
   (`PRODID`, `VERSION:2.0`, the space's name as `X-WR-CALNAME`) with one `VEVENT` per Event entry of the member's
   timeline from 30 days before to 365 days after the request: `UID` the Event's `icalUid`, else its item id with
   `@alldots`; an occurrence of a series carries its series Event's `UID` and a `RECURRENCE-ID` of its original start;
   `DTSTART` and `DTEND` in UTC, or as dates for an all-day event; `SUMMARY`, `LOCATION`, `DESCRIPTION`; `STATUS:CANCELLED`
   for a cancelled event; `DTSTAMP`. No Task entry, `VALARM`, attendee, organizer or personal value. Text is escaped
   and folded as `icalendarWriter.ts` does.
4. **The end of a membership.** Leaving, removal, the space's deletion and the account purge delete the member's rows of
   that space in the transaction that ends the membership.
5. **Documents.** `tenancy-and-security.md`: the routes in "Requests in a space", the table among the global tables,
   and the feed's exception in "Secret links"; `domain-calendar-tasks-and-media.md`: the feed under the calendar.
6. **Tests.** Integration tests: create, replace and revoke a link as an editor and as a viewer; the feed of a member
   lists the space's events and occurrences and leaves out an event the member hid and every task; an old token after a
   replace, a revoked token, an unknown token and the token of a member who left or was removed answer the same 404; a
   second member's link reads that member's day; the space's deletion and the account purge leave no row of the
   member; reads past the rate limit are refused; the personal form of the link routes answers 404; `SPACE_CASES` entries
   for the three link routes; a parsed feed has the escaped fields and `RECURRENCE-ID` of a series' occurrence.

## Touches

- backend/packages/data/src/db/migrations/0001_baseline.sql (the new table space_calendar_feeds) and the seed if it lists
  global tables
- backend/packages/data/src/calendar/ (a new feed module and its tests), calendar/calendarModuleManifest.ts
- backend/packages/data/src/tenancy/ (the membership-ending operations)
- backend/packages/data/src/index.ts (exports)
- backend/services/alldots-api/src/routeMatrix/calendar.ts, the API wiring of the public route,
  src/__tests__/tenantIsolationRoutes.test.ts
- docs/architecture/tenancy-and-security.md, docs/architecture/domain-calendar-tasks-and-media.md

## Scope

### In scope

- The feed table, the member's link routes, the public feed, the end of a link with the membership, tests and
  documents.

### Out of scope

- A feed of a personal tenant, of a project inside a space, or of tasks.
- The web and Apple clients of the link (issue sp-b28b5cc5-5689-45a4-909a-b74998723439).
- A CalDAV server or any write through the feed.
- Calendar bindings and events from members' calendars (a later epic).

## Acceptance criteria

- A viewer and an editor each create a link; `GET .../feed-link` reports it active; reading each link answers
  `text/calendar` with the space's events in that member's day and no task, alarm or personal value.
- After `POST` replaces a link, the old token answers 404; after `DELETE`, the token answers 404; after the member leaves
  or is removed, their token answers 404; the 404 bodies are identical to an unknown token's; after the space's deletion
  or the member's account purge no `space_calendar_feeds` row of that member and space remains.
- Repeated reads of one token past the limit are refused as rate-limited.
- An occurrence of a repeating space event appears with its series' `UID` and its `RECURRENCE-ID`; an event the member
  set to `hidden` is absent from their feed and present in another member's.
- The personal form of the three link routes answers 404, and `tenantIsolationRoutes.test.ts` covers their space form.

## Execution

- Model: `claude-sonnet-5-5`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Load `implement-issue` first, then the topic skills the Task touches.
- Independent parts of the Task may be split across subagents or a workflow. This issue's thread
  integrates their work, runs the checks of `implement-issue` §4 and owns the pull request.
- Land with the `finish` skill, reading every `develop` in it as `feature/shared-spaces` (rebase, comparisons,
  pull request base, up-to-date check). That branch has no branch protection, so merge only when every
  check `docs/operations/required-checks.md` requires on `develop` is green on the head commit and the
  review bot's verdict has no blocking finding. The owner authorized finishing and merging program
  issues on these terms (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process).
- When the Task cannot be delivered as written, stop as `implement-issue` §6 says and report BLOCKED
  with the reason and the smallest specification correction; the controller decides it under the
  Autonomy section of `issues/README.md` and retries. Never ask the owner.
