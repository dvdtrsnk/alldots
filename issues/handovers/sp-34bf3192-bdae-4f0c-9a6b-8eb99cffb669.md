# Handover: serve a member's calendar feed of a space

Implementation commit: `4229ec061`.

## Deliverables

**Schema.** `public.space_calendar_feeds (tenant_id, user_id, token_hash, created_at)` in `0001_baseline.sql`: a `global` table, primary key `(tenant_id, user_id)` (one link per member and space), unique `token_hash`, FKs to `users` and to `tenant_memberships (tenant_id, user_id)` without cascade. `alldots_data` can read and write it; the side roles have no access.

**Store (`packages/data/src/tenancy/spaceCalendarFeedsStore.ts`).** `replaceMemberCalendarFeed` (upsert, returns `created_at`), `readMemberCalendarFeedCreatedAt`, `deleteMemberCalendarFeed`, `deleteSpaceCalendarFeeds`, `findCalendarFeedOwner` (by hash). Only the sha256 hash of the token is stored; the token (43 base64url characters) is shown once by the replace route.

**Link routes (`calendar/spaceCalendarFeedLinkRouteHandlers.ts`, `calendarModuleManifest.ts`, `routeMatrix/calendar.ts`).** `GET|POST|DELETE /api/calendar/feed-link`, all `space: "read"` (a viewer may keep a feed). Status answers 200 `{active, createdAt}`, replace 200 `{path, createdAt}`, revoke 204. The personal form of the path answers 404.

**Feed (`calendar/spaceCalendarFeed.ts`, `spaceCalendarFeedIcs.ts`, `services/alldots-api/src/calendarFeedHandler.ts`, `app.ts`).** `GET /api/calendar/feeds/<token>` is a public bespoke listener: it answers `text/calendar; charset=utf-8` with `Cache-Control: no-store`. A malformed, unknown, revoked or no-longer-member token answers one identical 404. The feed is the member's own day (`readCalendarTimeline` with `applyMemberDay`, so an event hidden for that member is absent) from 30 days back to 365 days ahead: events only, occurrences as `RECURRENCE-ID` overrides of the series UID, no tasks. The rate limit is 30 reads per 15 minutes per token hash (`ClientIpThrottle` action `calendarFeed`).

**Lifecycle.** `endMembership` (leave, removal, account deletion through `removeUserFromSpaces`) deletes the member's feed row; the space purge deletes the space's rows before the memberships. A rejoin does not revive a link.

**Docs.** `tenancy-and-security.md` (the table, the link routes, the secret-link exception), `domain-calendar-tasks-and-media.md` (new "Space calendar feed" section), `database-roles.md`.

## Existing tests changed

`tenancyCatalog`, `leastPrivilegeRoles`, `identityTablePrivileges`, `tenantMemberships` (sixteen keys), `publicSurface`, `spaceDeletion` and `clientIpThrottle.unit` list the new table, key, export and limit. `tenantIsolationRoutes` has cases for the three link routes and the public feed.

## Conflict with the data model

The Task asks for `STATUS:CANCELLED` for a cancelled event. An Event has no status property: a timeline Event entry always has `status: null`, and a cancelled occurrence is a trashed item that is absent from the timeline. The renderer writes `STATUS:CANCELLED` when an entry's `status` is `cancelled` (unit-tested), which current data never produces.

## For the next issues

- The throttle of the feed listener is its own `ClientIpThrottle` instance: it holds only `calendarFeed` keys and its eviction cannot reach another listener's keys.
- `hashToken` was already exported from `@alldots/data`.
