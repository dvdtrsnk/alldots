# Handover: the last pass of the isolation review and the program summary

Repository-Issue: sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff

## What was done

- **The last pass.** What `feature/shared-spaces` merged between `a0f2af8fc` and `433e73624` was read by 14 reviewers, two for each area; other agents
  tried to refute what they found, with temporary integration tests. The record is `issues/decisions/sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff.md`, the tests are in
  `issues/decisions/sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff-proofs.md`. The full tenant isolation suite passed on `433e73624`, 1,205 of 1,205 cases.
- **The final isolation review has not passed yet.** Nobody reaches a tenant that is not theirs, but six findings lose something a member or a guest relies on. They
  and the name in a notification (below) became three approved issues, which block the epic's planning issue sp-67069851-d27d-47bf-bc7d-8823a0b392a8:

| Issue | What it repairs |
| --- | --- |
| 16 sp-7b803ed9-35d0-42cf-a6eb-51600b16d028 | what happens to a member's calendar copy when it joins or follows a space event: guests and answers by e-mail, a UID in two spaces, a day trashed after a move |
| 17 sp-365b935d-d77d-4987-a797-f7148b433a72 | one day of a CalDAV series: it keeps its guests, and it does not replace a change nobody has read |
| 18 sp-fa92731a-de55-40f7-8182-12ac093a0189 | the erasure of an account finds the notifications that name it |

- **The two limits of sp-834a0337-dc61-419c-af42-313f9a49e05f are violations of the specification** and are repaired in sp-7b803ed9-35d0-42cf-a6eb-51600b16d028. The smallest correction: an
  event with guests who were invited by e-mail, or whose own answer by e-mail still waits, stays personal as an event with linked content or a
  waiting answer does, and the deletion that a binding makes mails nobody.
- **The name in a notification after a purge**: the promise about an erased account covers `task_assigned`, which lies in the space (sp-fa92731a-de55-40f7-8182-12ac093a0189). It does not cover
  the invitation, which lies in the invited person's own tenant; that is a known limit.
- **The program summary** below. No code, test, document or skill was changed.

## For the implementers of 16 to 18

- The proofs of 16 and 17 assert the defect as it is, so they fail once it is fixed: turn the marked expectations round and take the cases over into
  the suites the issue names. 18 has no proof; its defect was read in the code.
- The three can run beside each other. 16 and 17 change different paragraphs of `docs/architecture/domain-calendar-tasks-and-media.md`.
- Each issue contains the pass over its own change: two reviewers, one that refutes, the full isolation suite on the commit read last, and a record. When the
  three records say that nothing stands, the final isolation review has passed.
- Build `backend/` before the isolation suite (`pnpm run build`): `tenantIsolationJobs` of `alldots-api` starts a built fixture of `alldots-transcribe`.
- Your handover names the sentences of the summary below that your change makes untrue. The table at the start of *Known limits* lists what the three repair.

## For 09

- Read the summary together with the handovers of 16 to 18.
- The final pull request cannot be reviewed by the bot in one piece; see *How to verify and to revert*.
- Records and documents found wrong are listed at the end.

## Program summary

For a reader who knows `develop` and not the program. State of the code: `433e73624`, with `develop` at `2a53d4479` merged in.

### What the program adds, by area

A shared space is a tenant of its own that several users enter through a membership. Row-level security and the tenant keys are not weakened, and no query reads two tenants. A route serves a space only if its entry in `backend/services/alldots-api/src/routeMatrix/` declares `space`: 48 entries say `read` (every member), 63 `write` (owner and editors), 16 `owner`. The request form is `/api/spaces/<id>/api/<rest>`.

#### Spaces and members

- Architecture: `docs/architecture/tenancy-and-security.md`, *Tenant kinds and memberships*, *Space provisioning*, *Requests in a space*, *Membership notifications*.
- `tenants.kind` is `personal` or `space`. A user row belongs to a personal tenant only, and every user has an owner membership in their own.
- Global tables: `tenant_memberships` (role, state, the calendar switch; at most one active owner) and `space_invitations` (open for 14 days). Tenant table: `space_profiles` (name, locale, color, icon).
- Routes: `routeMatrix/spaces.ts` (create, list, delete) and `routeMatrix/spaceMembers.ts` (profile, invitations, members, roles, ownership, leave, `/api/space-invitations`). Code: `backend/packages/data/src/tenancy/`.
- An invitation gets the same answer whether or not the address has an account; mail goes out only to an existing account.
- The membership is read at the edge and again, locked, in every transaction. A stranger gets 404, a viewer who writes 403 `space_read_only`, a non-owner on an owner route 403 `space_owner_required`.
- Invitations, role changes, removals and deletions are notifications in the recipient's personal tenant. Open sockets follow the memberships.
- **Differs:** a viewer is not fully read-only. They write their own personal values, manage their own feed link, and can leave.

#### What lives in a space

- Architecture: `tenancy-and-security.md` *Space provisioning*; `data-model-and-writes.md`; `domain-calendar-tasks-and-media.md` *Transcription in a space*.
- `seedSpaceInTransaction` in `seed/seedSystem.ts` creates Projects, Tasks, People, Files, Events, Companies, Transcripts, settings, one calendar, MCP servers and the needed heartbeats.
- A space has no Journal, Health, Sleep, mail, Inbox, Invitations, Library or Recipes. Only the `transcripts` module is on.
- The generic routes serve it: items, relations, databases, properties, views, queries, search, pages, trash, files, blobs, schema, sync, recordings, transcriptions, task and event series.
- The owner and editors record and transcribe; viewers read and play. The owner's personal AI budget pays.
- **Differs:** transcription makes no cards in a space. A transcript is linked only when exactly one stored event overlaps it, and speakers are named by hand.
- **Differs:** habits, an event's invitations and attendance, and mail to participants work only in the personal tenant.

#### Shared content and the personal layer

- Architecture: `data-model-and-writes.md` *Items, properties and relations*; `tenancy-and-security.md` *Notifications in a space*.
- Attribution: `items.created_by`, `items.last_edited_by`, `docs.last_edited_by_user`. A write by an agent or a job names nobody.
- New property type `member`. Tasks of a space have `assignees`; a new assignee gets a `task_assigned` notification.
- `properties.personal` marks a property with one value per member. The values are in `member_property_values` and are written by `PUT /api/items/:id/personal`, for viewers too.
- Personal in a space: pin and its order, manual task order, reminders and alarm, alert and travel time, a calendar's notify and hidden, own response, private note, `timelineVisibility`. `flagged` is shared.
- Reminders: `GET /api/calendar/reminders` for each tenant. The notification list and badge are merged by the server with one transaction per tenant.
- **Differs:** attribution is the creator and the last editor only; there is no history of who changed what.
- **Differs:** the people of a space's event are links to the space's own People. The participant, invitation and attendance routes are personal only.

#### Reading across a member's tenants

- Architecture: `domain-calendar-tasks-and-media.md` *Calendar timeline*; `mobile/docs/architecture.md` *Kept data*, *Live updates*, *Notifications*.
- No server route merges tenants for Today, the calendar or search. The Apple app asks each tenant and merges on the device (`MergedCalendars.kt`, `TasksSpaces.kt`, `SearchViewModel`).
- Routes: `GET /api/calendar/timeline`, `/agenda` and `/reminders`, `/api/search`, `/api/databases/:id/query`, each in the space form.
- The server applies the member's own day in a space (`calendar/timelineMemberDay.ts`): every event unless hidden, tasks assigned to the member or set to shown.
- A space that cannot be read is left out and named. The data of a lost space is removed from the device.
- **Differs:** a space's task is not in a member's day unless it is assigned to them or they set it to be shown.
- **Differs:** the merged views exist only in the Apple app.

#### Events

- Architecture: `domain-calendar-tasks-and-media.md` *Tenancy*, *Calendar bindings*, *Space calendar feed*, *Internet account calendar sync*; lock order in `transactions-and-side-effects.md`.
- Tables: global `space_event_bindings` and `space_calendar_feeds`; tenant tables `bound_event_remote_state`, `bound_event_push_state`, `event_merge_proposals`.
- Situation 0: an event made in a space has no binding; the space is its source.
- Situation 1: `POST /api/events/:id/attach-to-space` moves an account event into a space (`calendar/calendarBinding.ts`). Other members change it only if the source member's switch is on (`/api/calendar/write-through`, off by default); job `calendarBoundEventPush` writes to the provider.
- Situations 2 and 3: other members' copies pair by UID in the sync (`sync/boundEventPairing.ts`, job `calendarSpaceEventPairing`) as `observer` or `attendee`. An attendee's answer goes out by `calendarBoundEventReply`.
- Same name, day and start with another UID gives a merge proposal (job `calendarMergeProposals`, `/api/calendar/merge-proposals/:id/accept` and `/dismiss`).
- A deletion at the source cancels the event for all; its content stays. When the source member leaves, the oldest writable calendar of an owner or editor takes over, else the event has no source.
- **Differs:** the feed is one secret link per member and space, not per project (`/api/calendar/feed-link`, public `GET /api/calendar/feeds/<token>`).
- **Differs:** any owner or editor can attach their event, and the switch belongs to the member whose calendar is the source, not to the space's owner.
- **Differs:** the specification says an observer never writes content. Here a writable copy of an owner or editor with the event's UID can change the space's event when the source member's switch is on, when it is the source member's own copy, or when there is no source. Nothing is written to an observer's calendar.
- **Differs:** a copy with content of its own or an unsent change stays personal, so that member can see the meeting twice.
- **Differs:** description and link stay private together, not part by part.

#### Agents, Semp, mail and Inbox through the owner

- Architecture: `agents-approvals-and-ai.md` *Agents of a space project*, *Handing work to a space*, *Servers of a space*, *Budgets and accounting*; `domain-mail-and-inbox.md` *Links to a space project*, *Confirming a card into a space*.
- The active owner is the actor of every run. Editors write heartbeats and agent instructions; all members see runs and results. Steps, approvals, database and MCP grants are `owner` routes.
- A transfer moves runs and open approvals to the new owner, deletes MCP credentials and addresses, and turns grants off (`tenancy/spaceAgentHandover.ts`).
- MCP servers are copied from the owner's own by `POST /api/mcp-servers/:id/copy-to-space`; only the owner sees the address.
- Semp has three tools (`space.project.list`, `space.agentRun.start`, `space.agentRun.get`). Table `semp_space_handoffs`; job `sempSpaceHandoffReport` brings the result back.
- The AI gateway charges the owner's personal tenant through the SQL function `ai_space_owner_tenant()`.
- Mail: `PUT` and `DELETE /api/mail/threads/:id/space-project` (table `mail_thread_space_links`, in the owner's tenant), a task from a mail, a copy of an attachment. Members see nothing of the mail.
- Inbox: `POST /api/proposals/:id/confirm` takes a `space`; job `inboxSpaceConfirmSettle` finishes an interrupted one.
- **Differs:** only cards that create a task, event, person or company can go into a space, and nothing suggests one.
- **Differs:** a heartbeat cannot be deleted, only switched off.
- **Known limit:** an AI call reserved just before a transfer is still charged to the former owner.

#### Export and deletion

- Architecture: `tenancy-and-security.md` *Data export*, *Account deletion and purge*, *Backup restore*.
- Export: `/api/account/exports` in the space form, for the owner alone. Job `tenantExport`; `tenantExportExpirySweep` removes files after 7 days. A transfer ends older exports.
- `tenancy/spaceExportTables.ts` puts every tenant table into a class, and a test fails for a table without one.
- The archive holds shared content, the member list and the owner's own personal values. It holds no other member's values, no notifications and no credentials.
- `DELETE /api/spaces/:id` needs the typed name. The `tenantPurge` job erases the data.
- Deleting an account is refused with 409 `space_ownership_pending` while an owned space has other active members. Spaces that the person owns alone are deleted with the account.
- In other people's spaces the content stays; the person's own values and their name in the attribution are removed, and their calendar bindings stay, ended and without a member (`spaceMemberErasure.ts`).
- **Differs:** a member's own values in someone else's space are in no export.
- **Differs:** a deleted account's id can stay in decided approvals and recorded results, and a name in the text of sent notifications.

#### Clients

- Architecture: `mobile/docs/architecture.md` (*Navigation*, *Kept data*, *Live updates*, *The Mac app*) and eleven mobile ADRs in `docs/adr/` dated 2026-12-19 to 2026-12-23. The web part has no document of its own.
- Web: `?page=spaces` and `?page=space-invitations` (`web/src/views/spaces/`): create, profile, members, invitations, transfer, feed link, export, delete, leave. The web shows no content of a space.
- Apple app, new module `Modules/Features/Spaces`: manage spaces, with the feed link and the calendar switch.
- Apple app, content: a space has a row and an overview of its own with tasks, collections, pages, recordings and events; calendar, Today, search and reminders are merged.
- Apple app, owner's work: agent page, approvals, Semp hand-off, linked mail and the target of an Inbox card.
- Content of a space is kept offline apart per tenant (`SpaceMembership.kt`, `SpaceRoutes.kt`). Managing works online only. Export and account deletion are in the web only.
- Android: nothing; no file under `mobile/android` changes.
- Mac: no screens of spaces (`offersSpaces` is false on macOS). It shows only text where the person's own Inbox or Semp refers to a space.
- **Note:** 90 files under `mobile/apple/Modules/Mac` still change: that text, the shared CoreKit protocols, and fixes made while `develop` was merged in.

### Differences from `develop`

Compared: `git diff origin/develop 433e73624`. "Personal too" means the change also holds for a person with only a personal tenant.

#### 1. Schema

File: `backend/packages/data/src/db/migrations/0001_baseline.sql` (edited in place; there are no migrations).

##### Changed existing tables

- `tenants`: new column `kind`, `personal` (default) or `space`, with the check `tenants_kind_check`.
- `tenants`: `alldots_router` may now read the columns `id` and `kind`.
- `users`: the unique index `users_tenant_id_id_uq (tenant_id, id)` is gone; the key of `tenant_memberships` does its job.
- `users`: the new trigger `users_personal_tenant_trigger` refuses a user bound to a tenant that is not personal.
- `users`: the new trigger `users_personal_membership_trigger` creates an active owner membership for each new user, so test and dev code that inserts a user gets that row too.
- `users`: `alldots_router` may now read the columns `id` and `tenant_id`.
- `items`: new nullable columns `created_by` and `last_edited_by`, with foreign keys to `users` and `tenant_memberships`.
- `items`: new partial index `items_ical_uid_idx` on the tenant and `icalUid`.
- `docs`: new nullable column `last_edited_by_user`, with the same two foreign keys.
- `agent_runs`: new nullable column `handoff_id` and the unique index `agent_runs_handoff_uq (tenant_id, handoff_id)`.
- `properties`: new column `personal`, `false` by default.
- `notifications`: `notifications_kind_check` also allows `calendar_merge_proposed`, `space_invitation`, `space_member_removed`, `space_role_changed`, `space_deleted` and `task_assigned`.
- Ten composite user keys now point to `tenant_memberships (tenant_id, user_id)` instead of `users (tenant_id, id)`: `agent_guidance_drift_findings.resolved_by`, `agent_runs.actor_user_id`, `app_preferences.user_id`, `approval_requests.decided_by`, `mail_oauth_states.user_id`, `notification_preferences.user_id`, `notifications.user_id`, `project_agent_guidance.owner_user_id`, `semp_problems.user_id`, `tenant_exports.requested_by`.
- No policy and no function body that exists in `develop` changed.

##### New functions

- `ai_space_owner_tenant()`: gives the side role the personal tenant of the owner of the space in scope, so that the AI gateway knows who pays.
- `create_personal_membership()`, `enforce_personal_user_tenant()`, `enforce_space_profile_tenant()`: the bodies of the new triggers.

##### New tables

- `tenant_memberships` (global): who belongs to which tenant, with role, state and the member's calendar switch; at most one active owner per tenant.
- `space_invitations` (global): invitations to a space by email.
- `space_calendar_feeds` (global): the hash of each member's calendar feed token.
- `space_event_bindings` (global): which member's calendar Event a space Event is tied to, and in which role.
- `space_profiles` (tenant): name, language, color and icon of a space.
- `member_property_values` (tenant): a member's own value of a personal property of an item.
- `bound_event_remote_state` (tenant): provider id, etag and last seen version of a calendar Event attached to a space.
- `bound_event_push_state` (tenant): a change of a space Event that waits to go to the provider.
- `event_merge_proposals` (tenant): "this personal Event looks like that space Event".
- `mail_thread_space_links` (tenant): the link of a mail thread to a project of a space.
- `semp_space_handoffs` (tenant): work that a Semp chat handed to a space.
- The seven tenant tables have the usual `tenant_isolation` and `tenant_rows` policies. The four global ones are listed in `docs/operations/database-roles.md`; only `alldots_data` has full access to them, and `alldots_router` reads four columns of `tenant_memberships`.

##### Seed and provisioning

- `backend/packages/data/src/tenancy/tenantsStore.ts`: `createTenant` now needs the tenant kind.
- `backend/packages/data/src/tenancy/provisionTenant.ts`, `backend/packages/data/src/seed/seedSystem.ts`: take options, such as the time zone of a new space; a space gets a smaller seed.
- `backend/packages/data/src/seed/seedTenDatabases.ts`, `backend/packages/data/src/seed/seedCalendars.ts`: take the tenant kind and seed some properties only in a space.
- Personal too: these seeded properties now carry `personal`: Projects `pinned` and `pinnedOrder`; Tasks `manualOrder`, `notifications` and `alarm`; Events `alertMinutes` and `travelMinutes`; Calendars `notify` and `hidden`. In a personal tenant they stay normal item values.
- Personal too: Events get a new system checkbox `cancelled`, written by the calendar sync.
- Personal too: the Processing proposals database gets a new system property `spaceConfirm` (`backend/packages/data/src/seed/seedInboxPipeline.ts`).
- `backend/packages/data/src/seed/seedMcpModule.ts`: the MCP servers database is seeded by its own function, so a space can have it alone.
- `backend/packages/data/src/db/tenancyInvariants.ts`: the check also fails for a user bound to a tenant that is not personal, and for a personal tenant whose user has no active owner membership.

#### 2. Changed rules of existing backend code

##### Tenant scope and user lookup

- `backend/packages/shared/src/tenantScope.ts`: a scope can name the acting user; `runInTenant` takes an optional user id, and entering the same tenant again for another user throws `TenantScopeConflictError`.
- `backend/packages/data/src/db/pool.ts`: a scope with a member reads the membership again in every transaction; a scope without one works as before.
- `backend/packages/data/src/db/pool.ts`: new `isCommitOutcomeUnknown(error)` tells that a `COMMIT` failed and nobody knows whether it took effect.
- `backend/packages/data/src/auth/usersStore.ts`: `getTenantUserId` and `getTenantUserLocale` throw in a space. New code must choose: these for personal work, `getTenantOwnerUserId` and `getTenantLocale` for work of both kinds.
- Problems, mail stall notices and failed heartbeats now go to the tenant's owner; in a personal tenant that is the same person.
- `backend/packages/data/src/chokePoint/writerKind.ts`: two new system writers, `calendarBinding` and `taskSeries`.
- `backend/packages/data/src/domainWriteHooks.ts`: new hook kinds for a member's own values and for refusing an agent's relation delete before an approval is stored.

##### API layer

- `backend/services/alldots-api/src/adapter/routeTable.ts`, `routeMatrix.ts`, `routeMatrix/`: a route can declare `space: "read" | "write" | "owner"`. A route without it is personal only, and its space form answers 404.
- `backend/services/alldots-api/src/__tests__/routeMatrixCoverage.unit.test.ts`: the `ROUTE_MATRIX` entry must declare the same `space` as the mounted route.
- `backend/packages/module-registry/src/manifest.ts`: a module's custom route can declare `space` too.
- A route can declare `crossTenant: true`; its handler then runs in system scope for any signed-in caller. Account deletion uses it.
- `backend/services/alldots-api/src/app.ts`: the content routes (page Markdown, files, recordings, blobs, schema, approvals, agent runs, MCP tools, export download) moved from a chain of `if`s into one table.
- `backend/services/alldots-api/src/app.ts`: the logged path goes through `loggablePath`, which hides the token of a calendar feed.
- `backend/services/alldots-api/src/clientIpThrottle.ts`: three new limits: creating a space, inviting to a space, reading a calendar feed.

##### Items, pages and search (personal too)

- `backend/services/alldots-api/src/adapter/itemEnvelope.ts`: every item answer has `createdBy` and `lastEditedBy`; they are `null` when an agent or a job wrote.
- `backend/packages/shared/src/genericOperations/port.ts`: the page summary has `lastEditedByUserId`.
- `backend/services/alldots-api/src/schemaHandler.ts`: `GET /api/schema` gives `personal` for every property.
- `backend/packages/shared/src/genericOperations/rows.ts`: new property type `member`, a list of user ids; it can be filtered, but not sorted, counted as a facet or converted.
- `backend/services/alldots-api/src/itemsHandler.ts`: new route `PUT /api/items/:id/personal` for a member's own values.
- `backend/packages/data/src/people/lastContact.ts`: the computed `lastContact` no longer changes a person's `version` and `updatedAt`, so an open edit or an undo of that person stays valid.
- `backend/packages/data/src/chokePoint/databasesStore.ts`, `viewsStore.ts`, `backend/packages/data/src/scheduler/schedulerStore.ts`, `backend/packages/data/src/agentRuns/agentRunsStore.ts` and the stores of approval requests, grants and MCP tools: lists ordered by time or position now also order by id, so equal rows keep one order.
- `backend/packages/data/src/chokePoint/databasesStore.ts`: creating a database under an item holds that item, so it cannot be purged at the same time.
- `backend/packages/data/src/chokePoint/itemTrash.ts`: a purge takes a module's own locks before the item row.
- `backend/packages/data/src/search/itemSearchIndexer.ts`: the titles of linked items are read from the item's own edges; the query is faster and does not count a link to itself twice.

##### Files and uploads (personal too)

- `backend/packages/data/src/blobs/fileUploadStore.ts`, `backend/packages/data/src/mail/mailAttachmentSave.ts`, `mailSyncPass.ts`: when the `COMMIT` after an upload has no known outcome, the stored bytes stay; every other failed upload still deletes them.

##### Calendar: series and occurrences (personal too)

- `backend/packages/data/src/calendar/eventOccurrences.ts`, `nextOccurrenceDate.ts`: a series with the app's own repeat rule now also respects `exceptionDates`; before, only a provider's raw rule did.
- `backend/packages/data/src/calendar/eventOccurrences.ts`: an occurrence item stands in for its day, whatever start time it names.
- `backend/packages/data/src/calendar/cancelledOccurrences.ts`: when the trashed item of a cancelled occurrence is purged, its day goes to the `exceptionDates` of the series, so the day stays cancelled.
- `backend/packages/data/src/calendar/syncedEventFields.ts`: a new start time of a series also moves the times of its `exceptionDates`; the list holds at most 1000 days and drops the oldest.
- `backend/packages/data/src/calendar/materializeEventOccurrence.ts`: a stored occurrence takes the time zone of its series, and a day in `exceptionDates` cannot be stored (400).
- `backend/packages/data/src/calendar/eventOccurrenceFollow.ts`: when the zone of a series changes, an occurrence takes the two times and the zone together, or none of them.
- `backend/packages/data/src/calendar/eventSeriesFuture.ts`: a split of a series takes along its zone and its cancelled days; a cancelled series cannot be split (409).
- `backend/packages/data/src/calendar/timelineRead.ts`, `remindersFeedRouteHandler.ts`: an Event the provider cancelled has the status `cancelled` and no alert or travel minutes, and `cancelled` in the reminders feed can now be true.
- `backend/packages/data/src/calendar/eventAttendanceRouteHandlers.ts`: an answer to an invitation names an occurrence by its original start.
- `backend/packages/data/src/calendar/accountCalendarWriteGuard.ts`: an agent that asks to take an Event out of a read-only account calendar is refused at once; before, an approval was stored first.

##### Calendar: sync with Google, Outlook and CalDAV (personal too)

- `backend/packages/data/src/calendar/sync/calendarAccountSyncJob.ts`: a full fetch no longer deletes an Event just because it is not listed. The pass asks the provider for each such Event, at most 100 per calendar, and deletes only one the provider says is gone.
- `backend/packages/data/src/calendar/sync/calendarAccountSyncJob.ts`: a "gone" answer counts only while the account still lists the calendar; when Events were left unread and one was gone, the next pass fetches in full again.
- `backend/packages/data/src/calendar/sync/personalOccurrenceReset.ts`: when the provider deletes a changed occurrence but its series still has the day, the occurrence goes back to the values of the series; it is not cancelled.
- `backend/packages/data/src/calendar/sync/personalSeriesDays.ts`: when a series loses days at the provider, its stored occurrences of those days go to the trash; a change that still waited there is reported as overwritten.
- `backend/packages/data/src/calendar/sync/remoteEventPatch.ts`: an Event whose details the calendar hides from the person keeps the stored title, place and text; a change of details nobody has seen is not sent.
- `backend/packages/data/src/calendar/sync/adapters/google/googleCalendarAdapter.ts`, `adapters/graph/graphCalendarAdapter.ts`: a write sends only the changed properties; when nothing changed, nothing is sent.
- `backend/packages/data/src/calendar/sync/adapters/graph/graphCalendarAdapter.ts`: a new change of one day of an Outlook series is sent; before, it was refused.
- `backend/packages/data/src/calendar/sync/adapters/caldav/`: an Event with `STATUS:CANCELLED` counts as gone, a cancelled day as an exception date, and only 404 or 410 means that a resource is gone.
- `backend/packages/data/src/calendar/sync/eventPushJob.ts`: when the provider refuses a change of one day of a series, the push waits for the next sync pass (up to 5 refusals) and only then becomes a conflict.
- `backend/packages/data/src/calendar/sync/eventMerge.ts`: exception dates changed here and at the provider are merged day by day; one side no longer overwrites the other.
- `backend/packages/data/src/calendar/sync/calendarSyncApply.ts`: a sync batch locks its series rows first and runs again after a deadlock.

##### Tasks (personal too)

- `backend/packages/data/src/tasks/advanceTaskRecurrenceWithClient.ts`, `closeMissedOccurrences.ts`, `taskOccurrenceRoutes.ts`: the next occurrence of a repeating task is written by the system writer `taskSeries`, not as the user's own change.

##### Mail and Inbox (personal too)

- `backend/packages/data/src/mail/mailThreadRoutes.ts`: a thread has `spaceProject`, `null` without a link; the list takes the filters `spaceId` and `spaceProjectId`, which only work together.
- `backend/packages/data/src/inbox/undoConfirmedProposal.ts`: the undo of a confirmed card that made a company also removes that company from projects the card did not make, so that the next confirmation is not refused.
- The Inbox card list has `space` for each card; an undo result can name the new keep reason `spaceNotOwned`.

##### Notifications and push (personal too)

- `backend/packages/data/src/notifications/`: a notification that is already resolved when its push job runs is no longer pushed.
- `backend/services/alldots-api/src/notificationsHandler.ts`: the lists of unread and resolved notifications and "mark all read" cover the personal tenant and all spaces; each notification has `spaceId`, `null` for a personal one.
- `backend/packages/data/src/notifications/badgeCount.ts`: the badge is the sum over all tenants of the person; `loadBadgeCounts` and `computeBadgeForUser` now take a pool, not a client.

##### Automations, agents, AI and MCP

- `backend/packages/data/src/scheduler/setHeartbeatEnabledRoute.ts` (personal too): `PATCH /api/heartbeats/:id` can also change `name`, `rule` and `task`, and answers them; before, it only took `enabled`.
- `backend/packages/data/src/scheduler/createHeartbeatRoute.ts` (personal too): new route `POST /api/projects/:id/heartbeats`.
- `backend/packages/data/src/scheduler/projectHeartbeatsRoute.ts` (personal too): the list also gives `task`.
- `backend/packages/data/src/scheduler/heartbeatRouteInput.ts` (personal too): a refused body names the field that was wrong; before, it always named `enabled`.
- `backend/packages/data/src/scheduler/actions.ts` and the code that closes failed runs (personal too): the transaction is repeated when Postgres reports a deadlock.
- `backend/services/alldots-agents/src/sempMessageTask.ts` (personal too): a run that an approval woke stores the fixed text "Automatic follow-up" as its task.
- `backend/packages/data/src/semp/sempMessagesStore.ts`: a Semp answer that handed work to a space cannot be generated again.
- `backend/packages/data/src/agentTools/moduleAgentTools.ts` (personal too): every Semp chat of a personal tenant now has three more tools, `space.project.list`, `space.agentRun.start` and `space.agentRun.get`; they answer only spaces the person owns.
- `backend/packages/ai-gateway/src/gateway.ts`: a call made in a space is charged to the owner's personal tenant; personal calls are charged as before.
- `GET /api/mcp-servers` is new and works in a personal tenant too.
- `backend/packages/data/src/mcp/mcpServerWriteHook.ts`: the new rules (only the owner writes, no switching on without a connection) hold in a space only.
- `backend/packages/realtime/src/agentRunWatch.ts` (personal too): a voice run watch that is cancelled or fails gives the real reason, not "Voice run cursor unavailable".

##### Realtime and queue

- `backend/packages/data/src/realtimeHook.ts` (personal too): `item`, `relation` and `schema` messages no longer carry the writer's `userId` and go to every socket of the tenant.
- `backend/packages/realtime/`: one socket receives the personal tenant and all active spaces of its user; a frame of a space carries `spaceId`, a personal one does not.
- `backend/packages/queue/src/index.ts`: six new tasks: `sempSpaceHandoffReport`, `inboxSpaceConfirmSettle`, `calendarBoundEventPush`, `calendarBoundEventReply`, `calendarSpaceEventPairing`, `calendarMergeProposals`.
- `docs/architecture/transactions-and-side-effects.md`: names the new advisory locks and the new lock order around a series and its occurrences.

##### Account, export and deletion

- `backend/packages/data/src/tenancy/tenantExportsStore.ts` (personal too): the export list shows only the exports the reader asked for.
- `backend/packages/data/src/tenancy/tenantExportJob.ts` (personal too): the cleanup deletes the leftover archive of every failed export; an export that was ended meanwhile stores nothing and is not retried.
- `backend/packages/data/src/tenancy/deleteAccount.ts`: an account that owns a space with other active members cannot be deleted (409 `space_ownership_pending`); spaces it owns alone are deleted with it.

##### Moved exports

- `backend/packages/data/src/index.ts`: the manifests of the app modules, provisioning and the MCP grant routes are exported through `export *` from smaller files (`moduleManifestExports.ts`, `tenancy/provisioning.ts`, `mcp/mcpAgentPageGrants.ts`).
- `backend/packages/data/src/calendar/sync/`: `calendarSyncApply.ts` and `eventPushJob.ts` were split; schemas, the sync window, push state and push endpoints are now in `calendarSyncSchemas.ts`, `calendarSyncPass.ts`, `eventPushStore.ts` and `eventPushEndpoint.ts`.

#### 3. CI, scripts, tests and deployment

##### CI and repository scripts

- `.github/workflows/ci.yml`: only a comment changed; it says why the checkout needs depth 2.
- `.github/scripts/issues/check-pr-completion.mjs`: compares a completion with the first parent of the merge commit, not with the base the event names, so it stays right when the base branch moved.
- `.github/scripts/issues/lifecycle.test.mjs`: new cases for a moved base and a clone of depth 2.
- `.github/scripts/write-safety-baseline.json`: new hashes for four statements of `itemsStore.ts`, and new entries for the writes that an ownership transfer makes in runs, approvals, grants, guidance and exports.
- `backend/packages/data/package.json`: new export path `./testSupport/accountCalendarFixture`.
- `backend/services/alldots-agents/package.json`, `backend/pnpm-lock.yaml`: `@alldots/application` is a new dev dependency; there is no new outside package.

##### Backend tests

- `backend/services/alldots-api/src/__tests__/tenantIsolationRoutes.test.ts`: split into `tenantIsolationHarness*.ts`, `tenantIsolationMcpOperations.test.ts` and `tenantIsolationSpaceRoutes1.test.ts` to `3.test.ts`.
- A new route with `space` needs a case in `SPACE_CASES` of that harness, or the suite fails.
- `backend/packages/data/src/__tests__/appModulesLeakMatrix.test.ts`: is now a harness with one test file per app module; `appModulesLeakMatrixFiles.unit.test.ts` fails when a module has no file.
- `docs/architecture/testing.md`: new rule: an integration file that takes over 600 s on CI is split.
- `backend/packages/data/src/testSupport/leftoverWork.ts`, `workerDatabase.ts`: after a failed test, database work that still runs is ended before the next test.
- `backend/packages/data/src/__tests__/spaceMemberScope.test.ts`: lists every entry of the choke point; a new entry has to be classed there as a read or a write.
- `backend/packages/data/src/__tests__/tenantExport.test.ts`: fails for a tenant table without a class in `spaceExportTables.ts`.
- `backend/packages/data/src/__tests__/spaceDeletion.test.ts`: lists every foreign key to `tenant_memberships`.
- `backend/packages/data/src/testSupport/integrationFileDurations.json`: has the durations of the split files.

##### Mobile scripts and project files

- `mobile/scripts/ui-test-server.mjs`: new; starts a throwaway Postgres and the API with one user, one space and some content for the Apple UI tests. The backend must be built first.
- `mobile/scripts/check-changed.mjs`, `mobile/scripts/verify`: start that server for the Apple UI tests only and stop it after them; when it does not start, the UI tests fail.
- `mobile/scripts/check-changed.test.mjs`, `toolchain.test.mjs`, `ui-test-server.test.mjs`: cover this.
- `mobile/scripts/architecture-policy.json`: allows the new module `SpacesFeature` and lists the new Apple copy keys.
- `mobile/docs/verify.md`: new section on the test server; `mobile/docs/architecture.md`: new section on the launch variables of Debug builds.
- `mobile/apple/Workspace.swift`: adds the Spaces module and its tests; the unit tests now run with the session, server choice and offline data in memory (`ALLDOTS_UNIT_TEST_HOST`).
- `mobile/apple/Tuist/ProjectDescriptionHelpers/AlldotsProject.swift`: a Debug build of the iPhone and Mac app allows plain HTTP on the local network; a Release build does not.
- `mobile/apple/Projects/App/Project.swift`, `mobile/apple/Projects/MacApp/Project.swift`: use that build step; the iPhone app also links the Spaces module.

##### Deployment

- `deploy/Caddyfile`, `deploy/docker/Caddyfile`: one log filter now covers access and error entries. It removes the query, the token of a calendar feed, any long random text in a path, and the headers `Referer`, `X-Goog-Channel-Token` and `Location`.
- `deploy/Caddyfile.test.sh`: tests both files. `deploy/docker/README.md`: describes the filter.

#### 4. Skills, review rules and ADRs

- `.bb/skills/io-hardening/SKILL.md`, `.bb/skills/state-writes/SKILL.md`: name the three cases in which a space id from a request may be used, each only after the server has read the membership.
- `.bb/skills/io-hardening/SKILL.md`: stored bytes stay when the `COMMIT` failed with an unknown outcome.
- `backend/review-rules/rules.md`: the same three cases are not a review finding.
- `mobile/apple/review-rules/tasks/apple-multiplatform.md`: allows the pasteboard in `FeedLinkPasteboard.swift` of the Spaces feature.
- `docs/architecture/`: nine existing documents changed; `tenancy-and-security.md` and `domain-calendar-tasks-and-media.md` hold most of the new rules.

Eleven new files in `docs/adr/`; no existing ADR changed:

- `2026-12-19-mobile-a-spaces-content-is-kept-apart-and-deleted-when-the-space-is-lost.md`: a device keeps a space's content apart and deletes it when the person loses the space.
- `2026-12-19-mobile-plans-the-reminders-of-every-tenant-the-person-belongs-to.md`: the phone plans the reminders of all tenants.
- `2026-12-19-mobile-the-calendar-merges-a-persons-tenants-on-the-device.md`: the calendars are merged on the device, not on the server.
- `2026-12-19-the-apple-tests-run-against-a-server-and-a-session-they-own.md`: the Apple tests do not use a stored session.
- `2026-12-20-mobile-a-spaces-recordings-and-transcripts-are-served-from-the-space.md`: recordings and transcripts of a space use the space's routes.
- `2026-12-21-mobile-a-personal-event-is-shared-into-a-space-from-its-details.md`: where a personal event is shared from.
- `2026-12-22-mobile-a-text-refused-for-a-viewer-leaves-the-page.md`: what happens to a text the server refuses because the person may only read.
- `2026-12-22-mobile-the-calendar-shows-a-spaces-times-on-the-persons-clock.md`: times of a space are shown in the person's zone.
- `2026-12-23-mobile-a-window-that-follows-changes-reads-its-approvals-again.md`: when the approvals are read again.
- `2026-12-23-mobile-an-inbox-decision-about-a-space-outlives-its-screen.md`: such a decision goes on after the Inbox is closed.
- `2026-12-23-mobile-the-approvals-of-every-owned-space-are-one-list-merged-on-the-device.md`: one list of approvals over all owned spaces.

#### 5. Web and mobile apps

##### Web

- `web/src/App.tsx`, `web/src/main.tsx`: a new link to the spaces page for every signed-in user, and the routes `?page=spaces` and `?page=space-invitations`.
- `web/src/views/account/AccountPage.tsx`: before an account is deleted, the page says what happens to the person's spaces; a refusal names the spaces that stand in the way.
- `web/src/views/account/ExportSection.tsx`: the export part moved out of the account page unchanged, so that a space can use it.
- `web/src/api/accountOperations.ts`: new error `SpaceOwnershipPendingError`; the export calls have their own interface.
- `web/src/views/admin/AccountsPanel.tsx`: explains in words why an account that owns a shared space cannot be deleted.
- `web/src/i18n/messages.ts`: only new texts for the above.

##### Android

- `mobile/android/`: no file changed. The Android app has none of the space screens; it only gets the changed shared code.

##### Shared Kotlin and Apple code: main changed files

- `mobile/shared/`: 293 existing files changed. Most changed: `AuthenticatedApi.kt`, `OfflineLayer.kt`, `OfflineStore.kt`, `WriteQueue.kt`, `QueueReplay.kt`, `KeptPages.kt`, `SyncSocket.kt` (all in `data`), `ItemDetailsViewModel.kt`, `SempProjectAgentViewModel.kt`, `SempApprovalsViewModel.kt`, `InboxDecisionFlow.kt`, `MailThreadViewModel.kt`, `TasksViewModel.kt` (in `presentation`), `HomeSDK.kt` (in `umbrella`).
- `mobile/apple/`: 420 existing files changed. Most changed: `ItemDetailsScreenModel.swift`, `SempProjectAgentScreen.swift`, `SempSectionEditor.swift`, `InboxNotices.swift`, `ItemDetailsScreen+Sections.swift`, `EventSheet.swift`, `AppOverviewRouter.swift`, `NavigationContext.swift`, `AppComposition.swift` and the text catalogs of Tasks, Semp, Mail and Inbox.
- Personal too: a decision on a Semp approval is now sent only after the changes that wait on the device; when those cannot go out, the decision fails and is not queued.
- `mobile/apple/Projects/MacApp/`: the Mac app has no screens for spaces and offers none; it only says in words when something ended up in a space.

#### Changes made while `develop` was merged in

Where a merge had to change the behavior or the shape of `develop`'s own code. Each pull request lists its own in full, with the reason.

- **#2359** (`develop` to `05b1c6963`): `ItemChange.OfEvent` is gone, an event's alert and travel are `OwnValue`; `NoteDocument.withoutSubpages` is new; `NoteUndo` makes its change in the
  page as it is now, and a write the server refuses answers `PageWrite.Refused` and keeps the text, except for a viewer; one `PlayerSeats` for each `HomeSDK`; actions of the Inbox and of the item sheet are sealed groups
  with flows of their own (`InboxResultFlow`, `InboxProposalFlow`, `InboxUndoFlow`). Personal too: Semp's decisions are never queued offline; a
  waiting card keeps its place in the Inbox list; `NotePageStore.reread`. ADR of 2026-12-23 on approvals.
- **#2365** (to `68b43213a`): the flag `offersSpaces` in `HomeSDK` and `DevicePushSDK`, false on the Mac (`OfferedSpaces.kt`, `SpacesOffer.swift`), so the
  native Mac app shows the personal tenant only; a retry in the calendar list does not cancel a write that runs; `NoteRanges.move`,
  the title typed ahead in the Mac's notes and `MacProjectEdits.reached` are repaired; local networking in debug builds has one script for both apps.
- **#2387** (to `b0116c443`): `ItemDetailsViewModel.readBeside`; without `offersSpaces` no sharing and no merge suggestions; the Mac's event editor closes
  for an event that moved into a space; `InboxCaptureViewModel.editText`; two test files that did not compile on `feature/shared-spaces` (`SpacesNavigationTests`,
  `SharedSempScreenModelTests`) compile again.
- **#2389** (to `e8b9f1f51`): `SempAgentGuidanceFlow` replaces `SempInstructions.kt`; words that the server refused are kept, and typed instructions are
  saved before a finding is answered.
- **#2391** (to `d9a3ad1ea`): `CaptureFile` of the Mac refuses the file types the server would refuse; a recipient typed while the accounts still load is
  kept; editing a capture forgets an earlier refusal. The rule for splitting a large sync.
- **#2392** (to `2a53d4479`): the view models of items, collections, details and tasks have the behavior of both sides; the Mac's upload queue and page
  work stop when the session ends; days are written in the Gregorian calendar whatever the device uses; unsaved tasks (`UnsavedTasks`)
  and fixes in `CollectionViewModel`, `ItemViewModel`, `RepeatRuleEditor`, `TypedValue`, `RepeatRuleParsing`, `InviteePicker`, `TimeField` and
  `ItemDetailsSession`; an event over midnight no longer has a negative length on the iPhone (`ScheduleRules.lengthMinutes`); on the Mac an address
  typed into an otherwise empty mail counts as unsaved writing (`MailComposition`).
- **Before them**: #2249 (App blocking beside spaces in the overview; statistics stop at 50 pages of `queryAll`; `AppPausePresenter.begin` ends
  a pause that an overtaking one left recorded), #2270 (project page), #2287 (a page read that takes over the kept list of app modules offline tells the windows; `ApiClient` answers
  the debug network block before its `try`), #2299 (pin of the review bot, equal to `develop`), #2338 (`LaunchCoverTests`). #2230 merged without a conflict.
- **Left there and known**: the Mac's Dock badge counts requests of spaces the app does not show; links in Semp's replies open in the
  personal tenant; a dismissed alert about a subproject may come back.

### Decisions

One line per decision, with the path of its record. The program epic is `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`, section *Decisions*. "Correction" marks a line that changed the text of an approved issue record. **Narrows** and **Replaces** mark a later decision that changes an earlier one; the earlier line names the later one too.

#### Owner decisions

- 2026-12-17: Build shared projects; this ends the earlier rule "no sharing between users", and tenant isolation stays as it is. `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md` (*Context*)
- 2026-12-17: A space has one owner, editors and viewers. `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`
- 2026-12-17: Only existing accounts can be invited, and the answer is the same whether or not the address has an account. `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`
- 2026-12-17: The owner's personal AI budget pays for AI work in a space. `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`
- 2026-12-17: Events and Transcripts live in the space. `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`
- 2026-12-17: Agents, Semp, mail and Inbox reach a space only through its owner; editors edit heartbeats and agent instructions only. `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`
- 2026-12-17: An event that is in several calendars is one space event with calendar bindings, one source of truth, paired by UID. `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`
- 2026-12-17: The program integrates on `feature/shared-spaces`, so that it can be reverted as one merge, and the open decisions go to the planning issues. `issues/decisions/sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a.md`
- 2026-12-17: Issues of the program are merged into the integration branch without asking again, once the required checks are green and the review bot has no blocking finding. `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md` (*Landing*)
- 2026-12-17: The merge of the final pull request into `develop` stays with the owner. `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md` (*Landing*)
- 2026-12-21: Apple work is verified by builds only; Apple tests, UI flows and Android instrumented tests are not run and block nothing; the owner tests after the program. **Replaces** the whole-UI-scheme rule of epic 6. `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`
- 2026-12-21: Planning runs on `claude-opus-5-6`, implementation on `claude-sonnet-5-6`. **Replaced** on 2026-12-22 by the next line. `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`
- 2026-12-22: Every thread of the program runs on `claude-opus-5-6`; a record that names another model is read as this one. `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`

#### Delegated decisions

Decided by `claude-delegated-by-david` under the owner's delegation of 2026-12-17.

##### Whole program

- The base model is a space tenant entered through a verified membership; mirrored copies and access control on single objects were rejected (the epic marks this one neither as owner nor as delegated). `issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`
- 2026-12-23: Since the native Mac app exists, "build-only" means the schemes `Alldots` (iOS Simulator) and `AlldotsMac` (macOS); the Mac app is no part of the criteria, and shared spaces there are follow-up work. Reads the owner's build-only decision, does not change it. `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`
- 2026-12-24: A sync of `develop` that is over the review size limit is split at `develop`'s own merge commits; the limit is not raised. `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`

##### Epic 1: space tenants, memberships and the request edge (2026-12-17)

- The first epic's issues are approved after an audit that corrected six blocking defects and two more in its second round. `issues/decisions/sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a.md`
- A request names its space in the path: `/api/spaces/<id>/api/<rest>` is the space form of `/api/<rest>`. `issues/items/sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a.md`
- The space id is a claim: the membership is read at the edge and again `FOR SHARE` in every transaction of the request. `issues/items/sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a.md`
- References to users point to `tenant_memberships (tenant_id, user_id)`; a membership row stays when a member leaves. `issues/items/sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a.md`
- Epic 1 serves only the generic resource routes in a space; later epics open the others. `issues/items/sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a.md`
- A new space holds the core databases, settings, one calendar and their heartbeats, and none of the personal modules. `issues/items/sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a.md`

##### Epic 2: working inside a space (2026-12-18)

- Items record their creator and last editor, pages their last editor; writes without a member record none; the purge of an account clears the names. `issues/decisions/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md`
- Tasks of a space get `assignees`, a property of the new type `member`; a former member stays assigned until someone changes it. `issues/decisions/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md`
- Properties marked `personal` hold one value per member in a space; `flagged` stays shared; viewers set their own values too. `issues/decisions/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md`
- Invitations and membership changes are announced in the recipient's personal tenant, an assignment in the space, always under the recipient's own preferences. `issues/decisions/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md`
- One socket per session follows all memberships of its user, and a removal ends delivery at once. `issues/items/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md`
- A space's notification lives in the space; list and badge merge the person's tenants with one query per tenant. `issues/items/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md`
- Epic 2 opens the content routes that epic 1 left personal; time zone and locale need no more work; the Today switch moves to epic 4. `issues/decisions/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md`
- Correction: two issues that changed the same document wait for each other. `issues/decisions/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md`

##### Epic 3: spaces in the clients (2026-12-18)

- The web manages spaces and invitations, the Apple app manages spaces and shows their content, Android builds nothing. `issues/decisions/sp-b78c0c97-aa59-446a-b327-2555d4e80c60.md`
- In the Apple app a space is a row of the overview with an overview of its own; there is no tenant switch. `issues/decisions/sp-b78c0c97-aa59-446a-b327-2555d4e80c60.md`
- A space's content is kept offline, apart per tenant, and deleted from the device when the space is lost; managing spaces works online only. `issues/decisions/sp-b78c0c97-aa59-446a-b327-2555d4e80c60.md`
- `GET /api/schema` publishes `personal`, and the client writes those values through `PUT /api/items/:id/personal`. `issues/decisions/sp-b78c0c97-aa59-446a-b327-2555d4e80c60.md`
- Names come from the space's member list, former members included; no route resolves an arbitrary user. `issues/decisions/sp-b78c0c97-aa59-446a-b327-2555d4e80c60.md`
- The `/api/tasks/*` features wait for epic 4. `issues/decisions/sp-b78c0c97-aa59-446a-b327-2555d4e80c60.md`

##### Epic 4: a space's calendar and tasks in a member's day (2026-12-19)

- Roadmap entry 4 is split; transcripts and the calendar feed become epic 5. `issues/decisions/sp-63df3d36-babe-435b-8689-93c1b0eafe51.md`
- The client merges the tenants, with one request per tenant; no server route reads two. `issues/decisions/sp-63df3d36-babe-435b-8689-93c1b0eafe51.md`
- A member's day shows the tasks assigned to them and every event of the space; `timelineVisibility` overrides this for one item. `issues/decisions/sp-63df3d36-babe-435b-8689-93c1b0eafe51.md`
- The server applies that rule in the space's timeline and agenda; the Today list is a generic query with the rule as its filter. `issues/decisions/sp-63df3d36-babe-435b-8689-93c1b0eafe51.md`
- Recurrence, series, occurrences, day time, host events and duplicates work in a space; habits, participants, invitations and attendance stay personal. `issues/decisions/sp-63df3d36-babe-435b-8689-93c1b0eafe51.md`
- The Calendar tab, the search and the device's reminders include every space; a space that cannot be read is left out with a notice. `issues/decisions/sp-63df3d36-babe-435b-8689-93c1b0eafe51.md`
- The Apple test bundles run against a throwaway local server with a known owner and space. `issues/decisions/sp-63df3d36-babe-435b-8689-93c1b0eafe51.md`

##### Epic 5: transcripts, meeting pages and the calendar feed (2026-12-20)

- Epic 5 also takes the event's page and the owner's AI budget for a space. `issues/decisions/sp-d67c6628-1b53-4d47-a4a0-fd6185c67c39.md`
- The owner and every editor may record and transcribe; viewers read and play. `issues/decisions/sp-d67c6628-1b53-4d47-a4a0-fd6185c67c39.md`
- Every AI call of a space is checked and recorded in the personal tenant of its active owner; a space has no budget of its own. `issues/decisions/sp-d67c6628-1b53-4d47-a4a0-fd6185c67c39.md`
- A space has no "self" person; speaker candidates are the space's People, and a failure is told to the recording member, else to the owner. `issues/decisions/sp-d67c6628-1b53-4d47-a4a0-fd6185c67c39.md`
- An event's page works in a space with its tasks, action items and recordings, without people, invitations and attendance. `issues/decisions/sp-d67c6628-1b53-4d47-a4a0-fd6185c67c39.md`
- The calendar feed is one secret link per member and space, with the member's own day and no personal value. `issues/decisions/sp-d67c6628-1b53-4d47-a4a0-fd6185c67c39.md`
- Recordings are a row of the space's overview in the Apple app; its screens are read-only for a viewer. `issues/decisions/sp-d67c6628-1b53-4d47-a4a0-fd6185c67c39.md`
- Correction: the pipeline makes no card in a space; it links the one event that overlaps, and members name the speakers. **Narrows** the transcription rule of this epic. `issues/decisions/sp-19f3e265-f8c6-4d83-aa1b-28e707aef7b6.md`

##### Epic 6: attach a member's calendar event to a space (2026-12-20)

- Roadmap entry 6 is split; other members' calendars become epic 7. `issues/decisions/sp-9aeab274-0999-48d3-81ae-5dc8f91a896f.md`
- An owner or editor attaches an event of their own account calendar, a series as a whole; invitations and events with linked content are refused. **Narrowed** by `sp-7e8a63d9` for days that were only opened. `issues/decisions/sp-9aeab274-0999-48d3-81ae-5dc8f91a896f.md`
- The shared content moves; alert and travel time become personal values; description and link may stay private; people, company, project and Journal links stay behind. `issues/decisions/sp-9aeab274-0999-48d3-81ae-5dc8f91a896f.md`
- The binding is a row in a global table, and the provider's identity stays in the member's personal tenant. `issues/decisions/sp-9aeab274-0999-48d3-81ae-5dc8f91a896f.md`
- Other members change a bound event only while the source member's switch is on; it is off by default. `issues/decisions/sp-9aeab274-0999-48d3-81ae-5dc8f91a896f.md`
- A provider's deletion marks the event `cancelled`; losing the account, the calendar or the membership ends the binding and keeps the event. **Narrowed** by `sp-0b0d3493`, `sp-2085b71e` and `sp-dc56e57f`. `issues/decisions/sp-9aeab274-0999-48d3-81ae-5dc8f91a896f.md`
- Only the Apple app shows bindings and the share action. `issues/decisions/sp-9aeab274-0999-48d3-81ae-5dc8f91a896f.md`
- The first issue makes the whole Apple UI scheme independent of its order, and later issues run all of it. **Replaced** by the owner's build-only decision of 2026-12-21. `issues/decisions/sp-9aeab274-0999-48d3-81ae-5dc8f91a896f.md`
- Correction: an Apple test command whose runner starts no test on the host is recorded as not run. `issues/decisions/sp-9aeab274-0999-48d3-81ae-5dc8f91a896f.md`

##### Epic 7: other members' calendars of a space's event (2026-12-21)

- One binding row per event, member and calendar, with a role; at most one active source of truth per event. `issues/decisions/sp-0b0d3493-4777-4609-95c4-58d68e62d518.md`
- A member's sync pairs a remote event by UID, and its exceptions by RECURRENCE-ID, whatever the member's role; a copy with content of its own stays personal. `issues/decisions/sp-0b0d3493-4777-4609-95c4-58d68e62d518.md`
- The source of truth and the observers of owners and editors apply provider changes, each change once. **Narrowed** by `sp-35b9d46a` and `sp-7164d8b8`. `issues/decisions/sp-0b0d3493-4777-4609-95c4-58d68e62d518.md`
- A deletion through the source cancels the event; when the source ends otherwise, the oldest writable observer takes over and inherits the private details. **Narrowed** by `sp-0ab21926` and `sp-7164d8b8`. `issues/decisions/sp-0b0d3493-4777-4609-95c4-58d68e62d518.md`
- An attendee's own answer is sent with their own account. `issues/decisions/sp-0b0d3493-4777-4609-95c4-58d68e62d518.md`
- An event with the same name, day and start but another UID gets a merge proposal, and nothing merges by itself. `issues/decisions/sp-0b0d3493-4777-4609-95c4-58d68e62d518.md`
- The Apple app shows the bindings, where an answer goes and the proposal; the web and Android get nothing. `issues/decisions/sp-0b0d3493-4777-4609-95c4-58d68e62d518.md`
- The route isolation suite is split into several files with the same cases; no CI time limit is raised. Correction: the merge proposal issue waits for it. `issues/decisions/sp-7b88f371-3020-474a-b487-912ff913f9cd.md`

##### Epic 8: agents and Semp through a space's owner (2026-12-22, later dates named)

- The space's active owner is the actor of every run, and a transfer moves runs, open approvals and instructions to the new owner. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md`
- Members see results only; steps, approvals, retry, database grants and MCP tools are the owner's. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md`
- Owners and editors create, change and start heartbeats; a heartbeat is switched off, not deleted. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md`
- Routes for the owner alone declare `space: "owner"`. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md`
- A space has its own `mcpServers` database, filled by a copy of the owner's server; members may read the address. **Narrowed** by `sp-2085b71e`: the address is the owner's alone. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md`
- Semp hands work over with three tools in chats only; a start needs no approval. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md`
- A run in a space shows no cost. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md`
- Findings of epic 7 decided here: a merged proposal is deleted, proposals get a job of their own, and a later observer can still take over. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md`
- The isolation findings of an independent review are fixed first; the open issues wait for them. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md` (second decision)
- The review of the merged code found 65 confirmed defects of medium severity or higher; ten more issues fix what the first five do not, and low findings go to epic 10. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md` (third decision)
- An observer writes only while its calendar is writable and its copy has the event's own UID, and a move between the source member's own calendars cancels nothing. **Narrows** `sp-0b0d3493`. `issues/decisions/sp-0ab21926-948a-400e-a70d-c16a7554ead6.md` (third decision)
- A transfer also takes back the grants and the hand-set classes of the space's MCP tools. Correction. **Extends** the MCP rule of this epic. `issues/decisions/sp-e8f23b67-3d00-4503-b786-224c975e52b6.md`
- The realtime isolation test failed on a late frame of the socket's own tenant, not on a leak; only the test changes. `issues/decisions/sp-50f9aac6-c37e-4dc8-8cd6-5363cb455661.md`
- One lock order for bindings: memberships, source rows, other bindings, items. Correction of four issues. `issues/decisions/sp-a695ce89-0f74-4d63-9e69-ac2fa237bcbf.md`
- An older attach never writes over one that has finished. `issues/decisions/sp-d8c9a0b5-6712-473d-8f73-0fe959400d5d.md` (decision 1)
- The zone of a series stays with its stored days and with a split. `issues/decisions/sp-d8c9a0b5-6712-473d-8f73-0fe959400d5d.md` (decision 2)
- A new request after the space event was trashed is a new attach with a new event. Correction. `issues/decisions/sp-d8c9a0b5-6712-473d-8f73-0fe959400d5d.md` (decision 3)
- An independent review confirms the three and corrects the issue text. **Replaces** point 4 of decision 2. `issues/decisions/sp-d8c9a0b5-6712-473d-8f73-0fe959400d5d.md` (decision 4)
- Zone and times follow together when the provider moves a series to another zone. Correction. `issues/decisions/sp-35b9d46a-0b26-45fe-a2b7-b25cadad2a10.md`
- Undo of a note takes back a change by a rule of its own, `NoteStep`, not by the merge of saves. Correction. `issues/decisions/sp-c0447e14-de7f-4956-926c-4f76d2abc3a9.md` (decision 1)
- An independent review keeps that rule and adds that joined lines come back in their order. Correction. **Extends** decision 1. `issues/decisions/sp-c0447e14-de7f-4956-926c-4f76d2abc3a9.md` (decision 2)
- The slow search query is rewritten, and a timed-out test ends its leftover work. `issues/decisions/sp-8a133a52-784c-457c-ae9c-9ad7975c40d8.md`
- The app module leak matrix is split into one test file per module. `issues/decisions/sp-0755a864-71b3-4158-a274-0f8c92cc986a.md`
- The completion check takes the first parent of the merge commit as its base. `issues/decisions/sp-bb8aacf3-7924-4212-85ef-7fbaf385dd48.md`
- 2026-12-23: A sync batch locks its series before it looks for bound events, a waiting change keeps its count of failed attempts, and any member's pass may settle a trash without a source. Correction of two issues. `issues/decisions/sp-197efb98-a596-4332-9cb8-2b6b0615c957.md`
- 2026-12-23: An event counts as deleted only when the provider says so; adapters no longer answer "gone" for what they cannot read. `issues/decisions/sp-4e4b4139-1891-4a47-8d50-1659896a49a2.md`
- 2026-12-23: An event that a full fetch did not list is asked for by its id before it is deleted. `issues/decisions/sp-be3bee8e-822b-487f-8d0b-c0837089791d.md`
- 2026-12-23: Correction: the architecture paragraphs that contradicted this are in scope, and an exception waits until its series could be read. `issues/decisions/sp-be3bee8e-822b-487f-8d0b-c0837089791d.md` (two corrections)

##### Epic 9: mail and Inbox through a space's owner (2026-12-23)

- Epic 9 takes only those open defects that lose or expose data, cancel something for others or break roles; the rest are known limits. `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`
- Members see nothing of the owner's linked mail; the owner shares by making a task or by copying an attachment. `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`
- The link is one row per thread in the owner's tenant, next to the thread's own project, and is hidden while they do not own the space. `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`
- The owner chooses a space when they confirm a card that creates a task, an event, a person or a company; nothing suggests one. `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`
- A confirmation closes the card first and writes the items second; undo goes the other way round. `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`
- The address of an MCP server is a secret of the owner, and a transfer removes it. **Narrows** `sp-0ab21926`. `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`
- One day is cancelled only when the series lost it or the provider cancelled it; an exception that only disappeared goes back to its series. **Narrows** `sp-9aeab274`. `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`
- Only the Apple app shows linked mail and the space of a card. `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`
- Correction: the mail link issue waits for the issue that adds its tenant source to the rules. `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`
- Correction: a split, a purge and a changed start time keep the cancelled days, and the lists of both sides are merged by day. `issues/decisions/sp-f210aaf8-9ead-4465-8301-5ac8863c7efd.md`
- Correction: an agent's call that a transfer overtakes is refused and not repeated for the new owner. `issues/decisions/sp-56d1a266-df7a-4002-ba23-d79e27dccd02.md`
- Correction: the stored answer of the space task lives in the space and belongs to the account that asked; more refusal codes are named. `issues/decisions/sp-2b70e0b9-bfb3-4d7b-a508-bc5ea8756193.md`
- Correction: how an attempt to confirm is recognized, what the undo compares, and that times keep their moment in another zone. `issues/decisions/sp-b53c9bf1-d37f-46c2-9fe9-33d71cde2666.md`

##### Epic 10: lifecycle and security gate (2026-12-23, later dates named)

- Epic 10 takes the export, the deletion, the final review and the proven defects; other observations are known limits. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- Only the owner exports a space; the archive holds the shared content, the member list and the owner's own values. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- An ownership transfer ends every export made before it. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- Export and account deletion are in the web only. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- A change of one day of a shared series is written to the source member's calendar. **Replaces** the limit of epic 6 that it stays in the space. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- A stored day that its series lost is cancelled with it, unless it is past. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- A series whose days were only opened can be shared and paired. **Narrows** the refusals of `sp-9aeab274`. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- A task or file made from a mail goes to the target the request names, or is refused. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- A push that meets a deleted event waits for one sync before the meeting is cancelled. **Narrows** `sp-9aeab274`. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- The final isolation review covers the program's difference early, with a short last pass; the one-call window of the AI payer stays a known limit. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- An unmet exit criterion becomes an issue of epic 10, because no epic follows. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- Two issues may change one architecture document when each names its own paragraphs. **Extended** by `sp-da947f17`. `issues/decisions/sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.md`
- Correction: the undo of a card may remove a company's link to a project that a disabled app module hides. `issues/decisions/sp-42b8b244-9648-446c-aec4-0e90a125d3ec.md`
- Correction: the sweep deletes the file of every failed export, and recorded results keep a purged member's id. `issues/decisions/sp-7ad9873d-16aa-49f8-b5ce-2f2ca152f8b3.md`
- Correction: a restored day is sent whoever took it out of the series, and a cancellation that meets a new exception of the provider ends as a conflict. `issues/decisions/sp-da947f17-ffba-4161-a46f-5656ba6844d7.md`
- A file in which one of two issues changes only import lines is no overlap. **Extends** `sp-dc56e57f`. `issues/decisions/sp-da947f17-ffba-4161-a46f-5656ba6844d7.md`
- Correction: a day in another calendar, or with a link its series does not have, is not a plain day and is not shared silently. **Narrows** `sp-9aeab274` on what stays behind, for opened days only. `issues/decisions/sp-7e8a63d9-19d4-4403-83da-302dfb37aacd.md`
- Correction: a repeated attach sets a day back to its series instead of trashing it. `issues/decisions/sp-7e8a63d9-19d4-4403-83da-302dfb37aacd.md`
- Correction: every restore of a day is sent; a changed day that a former source held waits for one sync; an observer's sync also cancels lost days. **Narrowed** by `sp-d8c4d874` for the source member's own copy. `issues/decisions/sp-641c0741-5afd-4121-aee9-d22844e15528.md`
- Correction: a day changed at the provider that no sync has read is not written over; the change waits for one sync. `issues/decisions/sp-641c0741-5afd-4121-aee9-d22844e15528-unread-changes.md`
- The final review of the merged code found no defect in row-level security and no query that reads a wrong tenant; eleven findings became six issues. `issues/decisions/sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68.md`
- An observer's change applies only with the source member's switch on, for the source member's own copy, or when there is no source. **Narrows** `sp-0b0d3493` and `sp-35b9d46a`. `issues/decisions/sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68.md`
- A successor that is another member does not inherit open details. **Narrows** `sp-0b0d3493`. `issues/decisions/sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68.md`
- A copy with something unsent stays personal until it is sent. **Narrows** the pairing rule of `sp-0b0d3493`. `issues/decisions/sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68.md`
- A waiting change is no longer dropped when the source moves to the member's own other copy. **Replaces**, for that case only, the rule of `sp-da947f17` and `sp-641c0741`. `issues/decisions/sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68.md`
- Correction: the source of the proofs may be copied as text, findings may share an issue, and only approved issues block. `issues/decisions/sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68-correction.md`
- Correction: files and blockers of the new issues. **Replaces** the point *Blocking* of `sp-7164d8b8` for three of them. `issues/decisions/sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68-touches.md`
- 2026-12-24: Correction: while any change of an item waits, every field in which the space differs from the old copy counts as waiting. `issues/decisions/sp-d8c4d874-c8de-4f6d-a3ee-6b1547cfe128.md`
- 2026-12-24: Correction: details seen for the first time are applied only where the space still has the stored value. `issues/decisions/sp-3120eedf-cf3f-4b66-8093-482ad268fe21.md`
- 2026-12-24: Correction: days the provider excluded meanwhile are added to the space's own. **Replaces** the wording of `sp-3120eedf` on excluded days. `issues/decisions/sp-3120eedf-cf3f-4b66-8093-482ad268fe21-excluded-days.md`
- 2026-12-24: Correction: while nobody has seen the details, a push writes nothing over them. **Replaces** the rule of `sp-3120eedf` that a push ends the mark. `issues/decisions/sp-3120eedf-cf3f-4b66-8093-482ad268fe21-still-hidden.md`
- 2026-12-24: Correction: the view model of the agent page returns the section's text, so that a left field shows it. `issues/decisions/sp-a91333e5-a3ca-440f-88ae-434c6c8c617f.md`
- 2026-12-24: Correction: a sheet over a lost space closes only when nothing of the person's own covers it; the event sheet and the Semp chat follow the same rule. `issues/decisions/sp-cc4a834c-2124-484f-b42d-65e9fdf01c7f.md`

`issues/decisions/sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68-proofs.md` holds the text of the proofs of the final review and decides nothing.
- 2026-12-24: The last pass found six defects that become issues, all where a member's own calendar meets a space; four go together and the two of CalDAV together. `issues/decisions/sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff.md`
- 2026-12-24: An event with guests invited by e-mail stays personal, rather than joining a space with the mail to the guests suppressed. The same record.
- 2026-12-24: The promise about an erased account covers the name in `task_assigned`, which lies in the space. **Replaces** the scope that sp-5c296bba-e8c5-4546-9ec0-e3b8f1cdc469, sp-7ad9873d-16aa-49f8-b5ce-2f2ca152f8b3 and sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 gave it. The same record.

### Known limits

Each was checked in the code at `433e73624`.

The open issues of the last pass repair these; until they are merged they hold as written:

| Issue | What holds today |
| --- | --- |
| sp-7b803ed9-35d0-42cf-a6eb-51600b16d028 | Attaching, pairing or merging an event whose guests were invited by e-mail before it was moved to an account calendar mails them a cancellation, and they hear of no later change |
| sp-7b803ed9-35d0-42cf-a6eb-51600b16d028 | An answer to an invitation by e-mail that still waits for the mail server is lost when its event is merged into a space's event |
| sp-7b803ed9-35d0-42cf-a6eb-51600b16d028 | A member of two spaces that hold an event with the same UID can cancel one of them for its space by moving their copy between their own calendars |
| sp-7b803ed9-35d0-42cf-a6eb-51600b16d028 | After such a move, trashing a day can delete a version of it that the provider changed and nobody here has seen |
| sp-365b935d-d77d-4987-a797-f7148b433a72 | The first change of one day of a CalDAV series writes that day without its guests, organizer, second alarm and unknown properties |
| sp-365b935d-d77d-4987-a797-f7148b433a72 | On CalDAV a change of a day that no pass has read is replaced, or never read, when a push of the series merged before |
| sp-fa92731a-de55-40f7-8182-12ac093a0189 | The name of an erased person, or their e-mail address, stays in the `task_assigned` notifications they caused |

#### Spaces, members and roles

- An invitation to an address without an account sends no mail, because only existing accounts can join a space, and the owner is not told, so that nobody can find out which addresses have an account. A person who registers with that address within 14 days finds the invitation on the invitations page.
- If an invitation mail or a notification about a membership fails, the failure is only logged and it is not sent again. It goes out after the change is stored, so that its failure cannot undo the change, and it is sent directly and not as a job of the queue, so nothing repeats it.
- The owner gets no notification when somebody accepts or declines an invitation or leaves the space; the members list shows it. This was decided: only the person a change is about is notified.
- A user can create 20 spaces and send 50 invitations per day, because each space is a whole seeded tenant and each invitation may send a mail. The limits are fixed in the code.
- The color and icon of a space can be set through the API, but no client shows or sets them, because the web and app pages for spaces were planned with the name, time zone and language only.
- A space whose creation fails halfway stays unfinished and nobody sees it, because a space is created in several transactions and only finished spaces are listed. The seed of the next deploy completes it, so it can appear later in the person's list. It then has the default time zone, because the owner's zone was not stored before the failure.
- Deleting a space cannot be undone, because it is closed and its key is destroyed at once; a job that runs every minute then erases the rows. The other members are told only afterwards, because the message is written to each member's own tenant once the deletion is stored. An account is deleted in the same way, but after a sign-in with Apple its key stays until the Apple tokens are revoked.
- Deleting an account that owns spaces alone takes several transactions, because each space is deleted in its own scope and one transaction works in one tenant only. If the confirmation expires between them, those spaces are already being deleted while the account stays active; repeating the request finishes it.
- A space whose creation is not finished is deleted with the account, but the page that lists what will be deleted does not name it, because it lists active spaces.
- A space has no Inbox, mailbox, Semp chat, Journal, Sleep, Habits, Health records, Books, Movies or Recipes. The specification of the program shares projects and what belongs to them and keeps these with the person. Transcripts is the only app module that is on in a space, and the routes of the others answer 404 there.
- Only a signed-in session can send a request to a space path. The run credential of an agent gets 404 there, because it belongs to the tenant of its run.
- An invitation stays open for up to 14 days also after a transfer, because it belongs to the space and to an address, not to the owner who sent it. For the same reason a removed member can come back through an open invitation to a second address of theirs. The owner sees open invitations and can revoke them.
- Ownership can be transferred to a member whose account is suspended, because a suspension does not end memberships and the transfer checks only the membership. It was accepted, because the space is then in the same state as after a later suspension.
- The space of a suspended owner stays open, because a suspension closes only the person's own tenant: the members go on working and the regular checks run. Its calls to AI models are refused, because the account that pays for them is not active. An administrator cannot delete that account before every space it shares has another owner, because no space may lose its owner.
- A viewer who becomes an editor again finds the switch that lets others change their calendar as they left it, because a change of role keeps the membership and only a new start of the membership resets the switch. It is their own consent.
- A transfer or an invitation can deadlock with the deletion of the affected account, because the first two lock the space before the account and the deletion locks the account first. The nightly task rollover can deadlock with a removal or a role change, because it locks the memberships in two steps. Postgres ends one of the two and nothing is stored halfway. The server runs the request up to three times and the job is repeated; only if all attempts fail does the person have to try again.
- An item created while the owner changes the language of the space can keep search labels in the old language until it is indexed again, because its transaction still reads the old language and the rebuild of the search does not see the item yet. The personal language change has the same gap.
- An editor can add a page to the settings item of a space and rename its database and fields, because only the values, the trash and the restore of that item are kept to the owner. No setting changes with that.
- The limits on new spaces, invitations and feed reads are counted in the memory of the API process, because they use the limiter the API already had, which stores nothing. So a restart clears them and several processes would count separately.

#### Shared content, attribution and the personal layer

- A `member` property (such as the assignees of a task) can only be filtered by "is one of", "empty" and "not empty". It has no sort, no facet, no grouping and no conversion to another type, because its value is a list of user ids and the queries do not read the names behind them.
- A new `member` property cannot be named when a database is created, because that request takes only a fixed list of simple types; it is added afterwards like the other types. The app's collection table has no column for one, because an item holds only the ids and a collection does not read the members' names.
- A former member stays an assignee of the tasks they had, because they still did or owned the work and removing them silently would lose that. The server checks every name in a changed list and accepts only active members, so it refuses a change that still names them. The app's picker keeps them marked, so they must be unmarked first.
- Content written by a job or an agent names no author, because no member wrote it. When an account is erased, its name disappears from what it wrote and from its assignments; the content stays.
- The seed decides which properties are personal to each member, because the specification names them (reminders, pins, order, answers, private notes) and no change of a property can set the mark. Nobody can make a property of their own personal.
- A personal property of a space cannot group a count and is left out of facets, because it has one value per member.
- Agents and jobs in a space do not read personal values (pins, alerts, own answers, private notes) and cannot set them, because they act for no member.
- A project that becomes done or archived loses the pin of every member, because such a project cannot be pinned and the stored pins are deleted. Nothing remembers them, so opening the project again does not bring them back.
- The app shows who created and last edited an item, but not who last edited a page, although the server stores it. The app work on names covered items and tasks only and left pages out, so the app does not read that value.
- An option removed from a personal select stays in the values members stored, because the removal cleans only the shared values of the items and not the values kept for each member. It is the member's own value and only built-in properties have such options.
- The answer to a split of a repeating event leaves out the caller's own values, because the route returns the stored event and does not add them. The next read has them, and nothing wrong is stored.

#### Notifications, realtime and logs

- The server lists a person's notifications over all their spaces, but no client shows such a list, because no client has a page for notifications, personal ones included, and the program left it out. A missed push about an assignment cannot be read again; an invitation can be found on the invitations page.
- A role change is stored as a notification but sends no push, because this kind of notification was specified without one. As no client lists notifications, the member sees it only as their new role in the space. A removal and a deleted space do send a push.
- An assignment made by an agent or a job notifies nobody, because the notification names the person who assigned.
- The notification of an invitation stays in the invited person's list after the space is deleted or the invitation expired, because it is stored in that person's own tenant, which the erasure of a space does not touch, and nothing runs at the moment an invitation expires. Only an answer or a revocation closes it.
- A notification that proposes a merge of two events stays in the list after the member left the space, and one about an overwritten change that was held back for the night is still sent. Both are stored in the member's own tenant, and the end of a membership does not look for them there. This was accepted, because they name only what the member had seen.
- A problem with a transcription in a space can stay under the name of a member who left, because a stored problem keeps the person it was raised for and only problems of agents are handed on, at a transfer. No page shows the problems of a space.
- The live stream of an agent's run works in the personal tenant only, because the server looks for a watched run only in the person's own tenant; the change that opened the live connection to spaces left runs out. The app asks repeatedly for the state of a running run of a space.
- When the server cannot read a person's memberships after a change, it closes that person's sockets, and the clients connect again. Sending on a possibly outdated membership was not acceptable.
- One slow read of a membership after a change holds back the realtime messages of everybody for a while, because messages are sent in order.
- The request log hides the secret of a calendar feed link by its shape of 43 characters, because a misspelled path can carry a working secret and does not show that it is a feed. So a shortened or damaged secret under a misspelled path is logged. Other long parts of a path are hidden too; only the log line loses them.
- The log of the calendar job holds a member's answer to an invitation (accepted, tentative, declined) with ids, because the job notes which answer was sent or did not reach the calendar provider. It was left so, because only the operators of the server read the log.
- A member can learn from a count of filled values that an MCP server has an address, but not which one, because the address is taken out when an item is read, while a count is calculated from the stored values for all readers alike.

#### Calendar: a space’s own events and series

- A space has the one calendar from its seed, because the program gives a space one calendar of its own. The app cannot add, rename, recolor or delete a calendar of a space, because its calendar list was planned to change only what is the member's own there: they can hide or mute it for themselves.
- The people, invitations and attendance routes of an event serve the personal tenant only, because invitations need a mailbox and a space has none. So the event page of a space shows none of them.
- The tasks listed inside an event of a space are the same for all members and do not follow that rule, because they are shared content of the event.
- A task of a space appears in a member's day only when it is assigned to them or they took it into their day, because every dated task of a busy project would crowd each member's day. A task assigned to nobody is on nobody's day until somebody takes it.
- A task assigned to a member is not in their day while it sits in an event they hid and that event has not ended, because until then the day shows the task inside the event and not on its own. It stays in Tasks.
- A viewer cannot open the page of a day of a repeating event before an editor has opened it, because the first opening stores the day and a viewer may not write. The details of the day still open.
- A space cannot subscribe to a calendar by address, because no code creates such a calendar there and members cannot change the kind of a calendar. The timeline and the feed of a space could not show a recurring event of one, because they expect the id of a stored item for each entry.
- An agent can ask for approval to delete a whole space calendar that holds an event it may not delete. The approval then fails when it is carried out, and nothing is deleted. This is so because the check before an approval looks only at the item to be deleted, and one for the events inside a calendar was not built.
- "This and all future events" is refused for a space series that is synced with a member's calendar, whatever that member's switch says. One series would become two, and the calendar knows only one.
- When a member changes their own alert of a series twice at the same moment, a stored occurrence can keep the older value, because both changes read the previous value without waiting for each other. Only that member's own reminder is affected.
- Purging one day while its series is in the trash leaves no mark, because the purge notes the day only on a series that is not in the trash. So the day is there again when the series is restored.
- A recording made in a space is matched to an event with a time zone of its own as if the event were in the space's zone, because the matching reads the event's date and time but not its zone. It can be linked by hand. Personal events have the same limit in `develop`.
- The calendar feed is read-only, because the program builds no calendar server that takes changes. It holds events only, no tasks, because it was decided as a feed of the space's calendar. It reaches from 30 days back to 365 days ahead, because every occurrence is written out and an endless series needs an end. A link can be read 30 times in 15 minutes, because a calendar app reads it every few minutes at most.
- The secret of the feed is in its link, since calendar apps cannot sign in. Whoever has the link can read the events until the member replaces or revokes it or loses the membership; the link is shown once, because only its hash is stored.

#### Calendar: sharing an event and pairing copies

- Only an event of a writable internet-account calendar can be shared into a space. An event of a local calendar is refused because it has no calendar at a provider to stay connected to, a received invitation and an event of a read-only calendar because only the owner of a calendar may share its event, and an event with a transcript, tasks, files or page content because moving that content would publish or lose it.
- Sharing moves the event, because an event of a space is one object and the program allows no personal duplicate of it. The personal event is deleted for good with the move, so nothing is left to give back and no route takes a shared event out of the space. Trashing it in the space also deletes it in the calendar of the member it is synced with, because a change in the space is written to that calendar.
- Private details of a shared event are chosen once. Sharing the same event again answers success and keeps the first choice, because nothing may write over a finished share: an older request that arrives late could otherwise show details that a newer one keeps private.
- An edit made in the space at the very moment an event is being shared can stay in the space unsent, because the space and the personal calendar are written in separate transactions, and between them the push finds no connected event at the provider. It reaches the calendar with the next change of the event. An unsent personal edit is lost for the calendar in the same way when the process dies right after the move, because it is handed over in one more transaction.
- A share that failed halfway and is repeated writes over an edit made in the space between the two attempts, because until the move is finished the personal event is the one that counts, and the repeat copies its content anew.
- Sharing a series is refused while one of its days holds a change that the calendar has no exception for yet, also when the push of it failed, because the share would drop that change. A waiting change of a day the calendar has as an exception goes along, because its push is handed on, and so does a waiting cancelled day, because it becomes an excluded day of the space's series.
- A day that was opened before its series got another project, company or person keeps the old link, because opening a day copies the links of its series once. The link then counts as the day's own, and the series cannot be shared or paired, because a link of one day cannot go into the space and would be lost without a word.
- Sharing an event with private details while a change of its description or link still waits to be sent keeps the new text as the member's private note only. It does not reach their provider, because a private binding never sends the two fields.
- A member's personal event with the same calendar UID as an event of the space is taken for a copy of it without asking, also when it is a separate meeting, because the UID is what identifies an event and the program allows no personal duplicate of a space's event. The personal event disappears from the app and stays at the provider.
- What the owner or an editor changes at the provider in the title, place or time of such a copy becomes the space's, so all members read it, while the source member lets others change the calendar, because these three are the shared content of the event. The description and the link stay out, because only the member who shared the event was asked about them.
- Sharing or pairing removes the personal copy with the project, people, company, type and Journal links set on it, because a link joins two items of the same tenant and cannot lead from the space to personal items, and keeping the copy would leave a duplicate. A copy with a transcript, action items, tasks, files or page content stays personal instead, because that content may not leave the personal tenant without a word.
- A series joins as a whole or not at all, because a day left out would be lost or would have no event in the space to belong to. A copy with its own linked content, with something not yet sent to the provider, or with an exception the space series lacks stays in the member's personal calendar as a second event, because joining would lose these.
- Joining a copy writes nothing into the space event, because the sync applies only what a provider changes after the joining, and a difference that is there when a copy is first seen is no such change. It stays until one side changes that value.
- Of two copies in one calendar the second is paired while the first waits for something unsent. The first then stays personal, because an event has only one copy per calendar: two could not be told apart, and the deletion of one would count as the deletion of the event.
- A changed or cancelled day whose push ended in conflict or as failed keeps its series personal until a later change of that day is sent, also when the provider removed the day, because the provider never got the change and it would be lost with the personal event. Such a push is not repeated by itself.
- A change of guests whose job used up its attempts was not sent, and the copy is paired all the same, because the pairing waits only for jobs that can still run, and a change of guests is stored nowhere but in its job.
- A pairing that is refused after its step in the space leaves the answer, alert and travel time it wrote there, because the space and the personal calendar are written in separate transactions and the refusal undoes only the second. An alert changed between a failed attempt and its retry is not taken over, because the retry writes only where the member has no value yet, so that it never replaces one the member set.
- The answer in the member's invitation replaces one they set in the space, also a newer one, because it is the answer the organizer has.
- A member with invitations to one space event in several of their calendars answers through the oldest binding only, because the job that sends an answer reads one invitation binding per member and event.
- A merge proposal sends no push, because its notification is declared as one for the list only; nothing is merged before the member decides. A pair the member dismissed is not proposed again, because the dismissal is stored as the decision to keep the two apart.
- When a personal event moves into a space while its details are open, the details close, and a title or place typed and not yet saved is dropped. They belong to the personal event, which is gone; after a share from there the space's event opens instead.

#### Calendar: bindings, pushes and sync

- A change made in the space goes to one calendar only, that of the source member, because an event has exactly one source and Alldots does not write to a member's calendar without an act or a permission of that member. The other members' own copies are not written. A change of participants in the space is not sent to the provider, because the people of a space are not the people of the member's own calendar.
- A space event that its provider cancelled stays cancelled, also when the provider restores it. Its binding ended with the cancellation, so nothing connects the two any more.
- When the source member leaves, another member's calendar can become the source without a notification to that member, because the handover only changes the binding, in the transaction that ends the old one, and writes no notification. A copy that a member holds as an invited guest never becomes the source, because the organizer owns that event.
- When another member becomes the source, the next change in the space replaces the title, place and time in that member's own calendar, because these are shared content and a push sends the event as the space has it.
- A member whose account is suspended can stay or become the source of an event, because the choice of the source looks at the membership and the role, not at the account. While their calendar switch is off, the edits of others are refused until they are active again, removed or made a viewer, because only the member's own switch lets others write to their calendar.
- A member's answer to an invitation can fail to reach the organizer while the space shows it as given, because the answer is stored first as the member's own value and a later job sends it; the value stays whatever the provider does. After the last attempt, or when the provider no longer has the event, the failure is only logged.
- When the source member turns the calendar switch on after it kept a new time from another member's calendar out of the space, the next change of the time at that other member's provider brings the whole schedule, because date, start, end and zone are taken together: a mix of two schedules would stand in no calendar.
- A change that another member made while the source member's switch was on is still sent after the switch goes off, however long it waited, because the right is checked when the change is made, and the push checks only that the calendar is still the source.
- The message that a member's change was overwritten can be lost when the job stops between its two transactions, because the value lies in the space and the message in the member's personal tenant, and no transaction covers both. This holds for a conflict, a move and a single exception; the retry finds the value already merged and does not repeat the message.
- The notification of a merge conflict, or of one cancelled day, is lost when the process stops between the transaction of the space and the one of the member, because the two tenants cannot be written in one transaction and the retry sees nothing left to merge. The values are right.
- When a member's change of a shared event loses to a newer value from the source member's calendar, in the merge of a push or in a move between that member's calendars, only the source member is told, because every merge tells the member whose calendar replaced the value, whoever made the change. The member whose value was replaced is not told.
- A day that comes back to a series at the provider after it was cancelled stays cancelled in the space. Nothing stores whether the sync or a person cancelled it; the day can be made again.
- A cancelled day of a shared series that is restored goes to the calendar as an exception while the series there still excludes it, because nothing records who took the day out, so every restore is sent as the member's own act. A provider that has no such day to change refuses it: the change shows as failed and only the space has the day.
- A restored day whose push ended failed or in conflict is no longer known as a restored one, because the mark of a restore is kept only while its push waits. A later change of the day is told as lost and stays only in the app.
- On CalDAV only one of several days changed in a row goes out per sync pass, because all days of a series share one version. The others follow in later passes.
- On a CalDAV server without ETags an exception that somebody made there and no pass has read yet can be overwritten by a change of the same day here, because only the series can be compared.
- A CalDAV resource that the server never answers makes every pass read that calendar in full, because the cursor cannot move past it.
- When the process stops after the provider took a changed day and before the answer is stored, the next pass sees that day as new, because the write at the provider and the record of it here cannot be one transaction. A day changed back meanwhile gets the sent change again; a day edited or trashed meanwhile can come back as a second item, because only an exception with the same content is recognized as our own.
- When a push that merged a provider's change of a day ends as failed, a later pass writes the provider's value of a field both sides changed, without a notification, because only a push compares the two sides and tells of a loss, and after the failure no change waits any more.
- A change of a day that the provider removes between a failed attempt and its retry ends as failed without a notification, because a push waits for a sync pass only once to learn what became of a missing day; refused again after that, it ends as failed, and a failed push writes no notification.
- A past day that the series lost keeps its item, because it took place. A second edit of it reaches no calendar, because the series no longer has the day, and is not told again until the series changes, because a loss is told once per version of the series.
- A waiting change of one day's times keeps its clock time and its zone when the provider moves the whole series to another zone meanwhile, because the push sends the date, the times and the zone that the day itself has, and a day with times of its own no longer follows those of its series.
- An exception that the calendar of a former source brought, with no day of the series stored on it, stays when the provider takes that day off the series, because the sync finds the items of lost days by that stored day.
- In a personal calendar a day trashed while a pass brings the provider's version of it becomes an item of its own, because a pass gives the provider's version only to an item that is not in the trash. The trash ends in conflict, because sending it would delete a version the member has not cancelled.
- A push that is queued again because the binding or the series changed under it can meet the lease of the run that queued it and then waits up to ten minutes, because a lease keeps two pushes of one event from running at once and lasts for the deadline of the provider calls and a margin of eight minutes.
- When a series loses a day whose change had already ended as failed or in conflict, nobody is told that the change is lost, because the sync looks only for changes whose push still waits.
- A day of a personal series that went to the trash because the provider's series lost it, and is restored without content of its own, is not sent and stays in the app only, because a day the provider never held is sent only when it differs from its series. A later change of the series' days trashes it again, unless the day is past, because the series still does not have it. A day that differs from its series is queued for the provider.
- Trashing a day in the seconds after a sync cancelled it, before the push of the lost change ran, leaves that change untold, because an event has one record of its waiting change, and the trash replaces the one that was to tell the loss.
- A provider's 404 on a delete counts as "already deleted", also when the account only lost access to the calendar, because the providers give the same answer for both. It was left so because nothing is cancelled wrongly by it. Reads and full fetches, which could cancel an event, check first that the calendar is still listed.
- A full fetch asks the provider about at most 100 missing events per calendar, because each costs one request and the pass has five minutes. When all of those still exist, the rest wait for the next full fetch. So does an event the provider answered with an unreadable body, because one such event would otherwise stop the sync of the whole account.
- A series that ended before the sync window is never asked about, because a provider lists a series only while it has a day in the window, so its absence says nothing, and the check after a full fetch covers only the window. One deleted at Microsoft or in a CalDAV calendar therefore stays in Alldots.
- When a CalDAV resource that held an event now holds only a task, a full fetch on a server with sync tokens keeps the old event, because reading the resource as an event fails, and a failed read never counts as a deletion.

#### Calendar: moves between a member’s own calendars

- Because a waiting change stores no field names and its push sends the whole event, every field in which the space differs from the old copy counts as waiting during the move, also one that another member's calendar wrote. Where the new copy differs too, its value wins and the member is told, as in every merge of a push.
- When the member has two other copies, the oldest becomes the source, because an event has one source and every handover takes the oldest copy. What differs in the other one is not carried over, because only the copy that becomes the source is compared.
- A copy whose newest version only a later pass of another account brings counts as a second copy and not as a move, because a move is recognized only while the old copy still has the version it had when the two were paired. The space then keeps its values and only waiting changes go over.
- When the process stops after the transaction of the space, the notifications of the move are lost, because they are written in a second transaction, in the member's personal tenant. When it stops before a refused move is repeated, a day the member took off can come back to its series, because the refused version is stored with the values it was compared with and no longer shows what the member changed.
- An event that is in the trash during the move and is restored before its push ran keeps the values of the space, because a trashed event is left to the push of its trash and the move carries nothing over for it.
- A changed day that only the old copy had goes back to its series, also when another member's calendar had changed that day, because the new source does not have the change.
- In a move between two providers, a description or place that the new provider only wrote in another form counts as the member's change, because the two copies are compared as plain text: it goes into the space and wins over a waiting change, with a notification.
- When a version of an event was left for a merge and its binding ends before the merge, the personal event that comes back shows the older fields until the provider changes it or a full fetch runs, because it is made from the stored version, which holds the fields of the old copy until the merge.

#### Calendar: hidden details

- Events of CalDAV are never treated as hidden, because no server documents what it shows of another person's private event. Microsoft roles that hide details of events that are not private are not recognized, because the calendar does not name the member's role. A Google reader who is also a guest may see details that the app treats as hidden, because the app decides by the event's visibility and the member's role alone.
- A title changed or a day removed at the provider while the details were hidden can be overwritten by the next push of the title or the time, without a notification, because the app never saw the change and the stored version of an event seen before does not say that its details were hidden since.
- When the account sees the details for the first time, nothing stored tells what changed at the provider before. Where the space has its own value it is kept, because taking the provider's would replace what members typed each time access comes back. Nobody is told, and the next push may write the space's value to the provider.
- A changed day first seen with hidden details shows the title of its series until its own title is seen, because the provider does not send the day's title and the app fills hidden details from the series.
- A deleted exception of a series whose rule nobody has seen counts as a cancelled day, also when it was only set back to the series, because without the rule the two cannot be told apart, a deleted exception is nearly always a cancelled day, and the other choice would show cancelled days as taking place.
- A cancelled exception of a series whose rule was seen before and is hidden now is set back to its series instead of cancelled. The day shows as taking place until a read names the rule again and cancels it; a title or place of its own in the space is replaced by the series' and does not come back. The provider's answer cannot tell the two apart.
- A change made in the app to an event whose details nobody has seen does not reach the provider, because the write could replace a title or a rule that nobody here knows and that could not be brought back. The push ends as failed and is not sent again when the details appear, because a failed push is not repeated by itself; only the next change is sent.
- A copy with hidden details names no guests, so an invited member is bound as an observer. They stay one when the details are seen, because the role is set when the copy is paired and no later pass changes it. That member cannot answer the invitation from the space.
- A personal single event with unseen details whose old calendar the account no longer lists is made again without them in the calendar it is moved to, because the old event can no longer be read or moved there and the app has only the version it stored. Nothing is deleted at the provider.
- Changing the guests of a personal event whose details are hidden sends back the guest list as it was read, and a hidden answer has none, because the providers' guest list is written as a whole and this older code does not check whether the details are hidden. If the provider accepts the write, the guests it had are removed there. Whether a provider accepts it was not tried; the code is `develop`'s.
- The app does not tell anybody that a calendar hides the details of an event, because the mark is kept only in the version the sync stores, and no route or notification carries it. Showing it was left out of the change that protects such events.
- A series first seen without its rule that started before the sync window counts as an old single event, because without the rule the app cannot know that it still has days in the window, and a full fetch asks only about events in the window. A deletion that only a full fetch would show goes unnoticed.

#### Transcripts, AI budget, agents and MCP servers

- A recording made in a space is linked to an event automatically only if exactly one stored event overlaps it. Otherwise a member links it by hand, because a space has no Inbox to ask in.
- A transcript of a space gets no suggestion of who a speaker is, because a suggestion is a card of the Inbox and a space has no Inbox. None of its action items is marked as one's own, because nothing in a space belongs to one member. The person to pick comes from the People of the space, not from the participants of the event, because an event's participants stay personal: they need a mailbox.
- AI calls of a space count against the personal limits of its owner, and all members share them, because the owner pays for the AI of a space and so their limits hold over everything they pay for. A space therefore has no limit of its own; when the owner's limit is reached, AI in the space is refused.
- The owner's usage report cannot tell which space spent the money, because the usage rows of a space's calls name no space, run or project. The rows lie in the owner's personal tenant, where a link to a run can only point to a run of that same tenant.
- An AI call that is running while the ownership moves or the owner is suspended still finishes and is charged to the previous owner, because the payer is read once, when the call starts. Preventing it needs a lock over two tenants during the call.
- Members see how an agent's run in a space ended and its result. The steps, the retry, the approvals, the database grants and the tool servers are for the owner only, because the agent works with the owner's rights and money.
- The cost of a run in a space is not shown to anybody, because its calls are recorded in the owner's personal tenant without the id of the run, and showing zero would be false. The owner's usage page counts the calls, but not by run.
- An automation can be switched off but not deleted, because its past runs point to it.
- Only an HTTP or SSE tool server without OAuth can be copied into a space. A local process is refused because it is a command on the server's machine, which only an administrator may set up, and only in their own tenant. An OAuth login is refused because it belongs to one person.
- An ownership transfer disconnects the tool servers of the space, because their credentials are the previous owner's. The new owner must connect their own.
- A call to an MCP server that starts just before a transfer can end up to 75 seconds after it (15 to connect, 60 for the call), because the credential is read when the call connects and a transfer does not stop a call that is running. For the same reason a sync that runs across the transfer writes its status and tool list on the disconnected server. No credential stays.
- What an MCP server says about its own tool decides whether the tool asks first, until a person sets the class of the tool, because a tool nobody has classified needs a default and these hints are what it is taken from. A tool that newly calls itself read-only runs without asking after the next sync. This is accepted because the server is the owner's own.
- A destructive call of an agent that waits for a transfer is refused once, because it was made for the previous owner. The person an agent acts for is read at every call, so its next call asks the new owner.
- When an editor restores several items from the trash at once and one is a tool server, the whole request is refused. Only the owner may write tool servers, and the restore is one transaction that skips single items only for a conflict or an archived database; any other refusal ends it.
- Semp can hand work only from a personal chat, because a hand-off is a record of that chat, where its end is told. It can hand work only to a project of a space the person owns, because the agent there works with the owner's rights and money. It cannot hand work to an agent of a personal project this way, because the tools look only into spaces; personal projects were left out of this work.
- The result of handed-over work arrives in the chat as a message, cut at 2000 characters; the whole result stays with the run in the space. It sends no push, and Semp does not go on by itself, because the job that reports the end only writes this message, which starts no turn and is not part of what the model is sent; a push and an own continuation were left out of this work. Semp reads the result when the person asks.
- Work still open when the space changes its owner is reported to nobody: the new owner became the actor of the run and has no such chat. Work that ends exactly at the transfer can still be reported to the previous owner, who started it.
- Work that Semp hands to a space may start twice when the answer to the first try was lost, because each try makes a new hand-off and nothing ties it to the earlier one.
- A long text from a space that Semp reads can push a chat over the 256 KiB that are sent to the model again. Later turns of that chat then fail, because the history of a chat is sent whole or not at all and is never cut; its messages stay readable and a new chat works. Any long tool result does the same.
- A run that continues after an approval has the fixed English task text "Automatic follow-up". It says nothing of the request, because every member can read it. It is English for everybody because it is stored with the run as one fixed text and stored task texts are not translated.
- An automation of a switched-off app module is hidden in the lists, but its name, task and switch can still be changed by its id, because this route looks the automation up by its id and checks the app module only for a change of the rule. It was left so because it is the person's own data.

#### Mail, Inbox and files

- Linking a mail thread checks the project in the space before the link is written, in another transaction, because the link lies in the person's own tenant and no transaction spans two tenants. A project trashed in between is linked all the same, as one trashed later stays linked.
- A task or an attachment copy made from a linked thread goes to the project that was linked when the request began, also when the link changes while it runs. The link is read in the person's own tenant before the space is entered, and no transaction spans the two, so nothing holds the link meanwhile.
- When three or more linked threads are merged, the link that stays may not be the one of the oldest thread, because threads are merged two at a time and each merge compares only the ages of these two threads, not the thread a link came from. It is one of the person's own links and it is shown.
- A thread shows only the tasks and copies made since it was opened, because the server keeps no list of them: what is made in the space names nothing of the mail, and the person's own tenant keeps no reference to it. A search inside "Linked mail" searches all mail, as in a personal project, because the mail search can be narrowed to a mailbox but not to a project.
- When a thread's link moves to another space while the sheet for a new task is open, the sheet follows it and "Create" goes to the new project, because the sheet keeps no project of its own and takes the link the thread has when "Create" is pressed. The notice names the space, not the project, because the app keeps only the name of the space with the new task.
- When the owner loses the space while an Inbox card is being confirmed into it, items already made stay in the space and the card does not name them, because the server enters a space only for its present owner and so can neither read nor remove them. A run that stalls while another run is refused can leave such items too, because it finds its attempt gone from the card and stores nothing there; they are visible in the project.
- When the server stops during a confirmation and the account is suspended before it is finished, the card stays confirmed without a result until the person confirms or reopens it, because the job that would finish it is skipped for a suspended account, as every job of its tenant is, and not repeated.
- An old confirmation request repeated without the version of the card confirms a reopened card again, because an answer is kept for a repeat only by the request that finished; when the job finished the work, the repeat looks like a new request. The app always sends the version.
- Undoing a confirmation checks only the version of each item, like every undo, and a change of the page or the links does not raise the version. So a member's change of the page or the links of a new item does not stop the undo. A repeating event is trashed with the days members changed, which is accepted because the owner may trash the series anyway. All of it can be restored for 30 days.
- A company restored from the trash after its card was undone comes back without its project, because the undo frees the project for the next company: a project has one company, and one in the trash counts. Other links that allow one holder are not freed and can refuse the next confirmation, because the undo was built for the company's project alone, the case that was found.
- A card that creates a task finished today is refused by a space whose time zone is still on the day before, because the day a task was finished may not lie in the future, and today is the day of the space. It works once the day starts there.
- The list of what members will read names a value only when the card does not show its field, because it compares fields, not the text in them. The card shows the stored day and start time as they are, so for an event stored with a time inside its date members can read a day or a start the card does not show.
- A timed event confirmed into a space of another time zone keeps the person's zone, because its times would otherwise be read in the zone of the space and move. Members can therefore see that zone. The card does not say it, because its text about sharing is made once for all spaces and does not know the zone of the chosen one.
- Bytes of an upload can stay on disk when the database never answered whether the transaction was stored, or when removing them fails. In the first case they are kept on purpose, because a stored row may name them and removing them would break a stored file. No row names the ones left over, so nobody can read them, and nothing cleans them up, because the clean-up goes by rows and not by the files on disk.
- Copying an attachment that only the mail provider holds writes its bytes twice: to the mail storage first and then to the space, because it is fetched the way a saved attachment is, with the same limits, and a file enters a space only as a copy through the space's own upload. If the first copy cannot be removed, only a log line says so, because a failed removal must not undo a copy that worked.
- Bytes of an upload that were a duplicate stay on disk also when the lost answer of the commit was a success, because a duplicate is removed only after a commit that is known to have worked, and after a lost answer nothing is removed. They go with the tenant.
- When the server stops while it copies an attachment that only the provider holds, the bytes can stay in the owner's own mail storage without a row, until the account is purged, because the same request removes them at its end and no later clean-up looks for files without a row.

#### Export and erasure

- After an account is erased, its id can stay in recorded documents of a space: the payload and result of approval requests, steps and inputs of runs, answers stored for a repeated request (24 hours), the filter of a saved view, values under a deleted `member` property, and calendar jobs that still wait. The records say what was asked and done at the time, and rewriting them would need every shape a tool can return; the erasure does not reach the other places. This is accepted because the id leads to nobody.
- The name of an erased person, or their e-mail address when they had no name, stays in the notification of an invitation they sent, because it is part of the text the invited person already received. It lies in that person's own tenant, not in the space, and the erasure goes through the spaces, not through other people's own tenants.
- A member's own values in a space they do not own (alerts, answers, private notes) are in no export, because the personal export reads the personal tenant only.
- An expired export is removed from the database before its file, because a file cannot be removed inside a database transaction and is deleted only after the commit. If the file cannot be deleted, that is only logged and no row leads to it any more.
- The erasure of a person reads the credential log of each space row by row, because the log has no index on the person. It is slow only for a very long log.
- The test that every column with a user's id is erased finds those columns by their name, because a column without a foreign key has nothing else in the database that says it holds a user's id. So a column with an unusual name is not checked.
- A new table that points to a membership must be added to `backend/packages/data/src/tenancy/spaceMemberErasure.ts`, or a former member cannot be erased, because its key holds the membership row. It is added by hand because each table needs a decision: delete the row, clear the name or give it to the owner. A test fails until it is done.
- When the answer to the commit that finishes an export is lost although it succeeded, the file is deleted and the export is shown as ready for up to seven days; its download fails. The job deletes the file after every error of that step and does not tell a lost answer from a failure. A new export can be requested at once.
- A crash between the two steps of the daily cleanup, or of a job whose export a transfer and a purge ended meanwhile, can leave an archive that no row names, because the row is deleted first, the file only after the commit, and the cleanup finds files by their rows. For a space it can hold the former owner's notes. No route reaches it, and it goes with the space.
- A file that storage lost is only listed inside the archive (`missingBlobIds`), because by the rule of the export a missing file is recorded and does not fail it. The web shows such an export as ready, because the list of exports has a state and a size but no field for missing files.
- The archive of a space holds two ids that no route shows (the hand-off and the thread of an agent run) and files that were uploaded and not attached to anything yet, because the tables of runs and files count as shared content and are exported whole, with every row and column.
- An archive made before a member's account was erased still names them in `members.json` until it expires, at most seven days, because an archive is a finished file of one moment and the erasure changes the database, not archives already made.
- The erasure of an account can lose a deadlock with a member who writes several items at once, because it changes all items of the person in a space in one transaction and locks them in no fixed order. It repeats within a minute.

#### Web

- The Spaces page of the web has no link to the invitations page, because the issue that built both asked only for a link to Spaces in the header; a link here was noted as a possible follow-up. One gets there from the mail or the notification.

#### Apple app and shared Kotlin

- Only the iPhone and iPad app shows the content of spaces. The web manages spaces and the calendar feed, the Mac app has no screens of spaces, and the Android app has only a home and a settings screen. The web and Android have no screens for such content at all, so showing it would have meant building those apps, which is not this program's work; the Mac app was built separately and gets spaces after the program. The shared Kotlin code already has the screen models of a space for both; for the Mac app it is told to offer no spaces.
- A member's own event leaves the Mac's calendar and reminders without a word once it is shared to a space or paired with one. It left the personal tenant, and the Mac app, which has no screens of spaces, may offer or name nothing that it cannot open. When its details are open on the Mac at that moment, an unsaved field is dropped, because the page closes with the event it belongs to.
- Creating a space, inviting, changing roles and leaving need a connection, because a membership change made offline and sent later would surprise everyone it affects. Offline the app keeps only the list of spaces, the members and one's own invitations.
- A change that touches both shared and own values, such as a new event with an alert, is sent as two requests, because the server takes a member's own values on a route of their own and refuses them in a shared write. If the second fails, the first stays stored; saving the same form again completes it.
- A change of a space's item made in the merged calendar, in the new-item sheet or in the personal Today cannot be undone, because the undo of these personal views writes in the personal tenant only. Undo works in the space's own screens.
- A space's task cannot be deleted from the personal Today list, because the delete of that list, with its undo, works on personal tasks only. The task has to be opened first and is deleted in its space.
- The calendar, Today and search name a space that did not answer, but the list of calendars leaves it out without a notice, because its sections are simply the spaces that answered. If the list of spaces itself cannot be read, all of them show personal data only, also without a notice, because the app treats that as having no spaces and so has none to name.
- Device reminders are planned for all spaces together. If one space cannot be read, the new plan is dropped and the device keeps the reminders it already has, also for personal items, because a plan without that space would remove its reminders from the device.
- Search is offered only in the personal overview, where it covers all spaces. The overview of a space has none, because one search that asks every space and names the space of each result was chosen; a search inside one space was left out of that work.
- The transcript of a space names its event but does not open it, because spaces had no event page when the transcript screen was made. The page came later in the same epic, and the transcript was left as it was.
- An offline device learns that its person lost a space only when it connects again, because only the server can tell it; until then the kept content stays on the device. Changes that wait to be sent are then listed as refused, except unsent text of a note, which is deleted with the space's pages.
- Nothing pushes a change of a member's role to the app: the server stores it as a notification without a push, and the app does not act on that kind. It learns of it at the next read of the spaces or after a refusal; the server checks every write. The list of mail threads does not reload when the person's spaces change, because it follows only changes of mail and of items.
- The calendar does not mark a cancelled space event, because the work that added this state covered the details of an event and left the calendar views out. The server sends the state, but the app reads it for tasks only; the open event says "Cancelled".
- When the space already has the event, sharing it fails in the app with a general error. The server got this reason later, in a change that left the text of the app out, and the app shows a reason it does not know as a general failure.
- Text still being typed in a field of an event is lost when the person accepts a merge and closes the sheet before the merge ends. The fields stay active while the merge runs, but the change is refused, because the event is about to leave the personal calendar, and the notice of the refusal is on the sheet that is closed.
- The message that an event cannot be shared names notes, recordings, files and tasks. It does not say that a day with its own project, person, company or Journal link is a reason too, because the server gives one reason for everything tied to an event, and the change that let such a day count did not touch the app.
- When two people split or join the same lines of a note at once, an undo can in rare cases repeat or drop a line, because it finds the lines again by their text, and lines that both changed cannot always be matched. It is built to keep what the other person wrote, and a redo brings the page back.
- When the server refuses a second text of the same page because the member is now a viewer, only the newest refused text can be sent again. The app keeps one refused text per page, because closing the editor sends the text once more and would list it twice.
- A viewer cannot open a subpage from its block in a note, because the editor drops every block action of a reader.
- A viewer's own value on an occurrence, such as an alert, applies to every occurrence that is not stored on its own. Storing one occurrence would be a write to the space. The app says so under the field.
- With two windows open, the message about a late refusal of a synced event appears only in the window opened last, because that window sends the waiting changes and so gets the refusal. The refused change is listed in both.
- Moving "all future events" of a monthly series over the end of a month, in a space in another time zone, can store a wrong day. The server moves the day of the rule and keeps it between 1 and 31, and the app cannot refuse the move, because an entry of its calendar does not carry the rule.
- A timed event over midnight, as the person's own zone shows it, cannot be dragged to another time, because a drag places an event inside one day. A personal event over midnight behaves the same.
- When a repetition cannot be written on the days of the space's zone, the form for a new event shows a general failure and not the reason, because the form has no text of its own for this refusal.
- The iPhone does not follow approvals and agent runs live; a screen reads them when it opens. Following approvals live was decided only for the Mac, whose window stays open for hours. After a transfer the previous owner can still see kept requests until the list of spaces is read again, because the app takes the owned spaces from the list the device keeps; the server refuses a decision on them.
- The tools of a newly connected server appear only after the server's first sync, because the list of tools comes from that server itself. "Run now" right after switching an automation on can be refused, because the app shows the switch at once while its change is still on the way, and the server runs only an automation that is on.
- When the answer to an Inbox confirmation into a space is lost, the app asks the server again. If that has no answer either, the card can be shown as confirmed for the person although it is in the space, because a personal approval is then queued and a queued one is shown as done. The card cannot be discarded offline, because only the server knows whether it is already confirmed, and it refuses to discard a confirmed card.
- When the Inbox is closed while a confirmation runs, nobody is told how it ended. The request goes on so that the approval is not lost, but the screen that would show the answer is gone. A refused card is simply back in the stack.
- A lost answer to an undo is shown as a failure although the card may be back, because without the answer the app cannot know; a second undo puts it right. An undo refused because an item was changed blocks the decisions before it in that visit, because the app takes back only the last decision and a refused one stays the last.
- When a space is lost, its first page in the chat or in a tab is closed with every page above it, also a personal chat between two pages of the space, because pages lie on a stack and one cannot be taken out from under the others.
- A page of a lost space that lies under a personal page stays open until it is in front, so that nothing a person is writing above it is lost. It can therefore stay after a new invitation, with its old content until it is read again. For the same reason a recording started in a space goes on under a personal page; nothing of it is uploaded.
- A mail reply is not saved as a draft while it is written, so it is lost when its screen is closed with a lost space. The app stores the text only when the person saves or sends it; saving while typing was left out of the change that decided which screens close. A personal reply in front stays open.
- An approval of a space that was opened from a notification stays on the screen of a former owner until they leave it. The page lists the approvals of the person and of all owned spaces, so it counts as personal and is not closed with one space. Deciding it is refused.
- With a hardware keyboard the answers to a finding about an agent's instructions stay disabled while a text field holds changed text, until that field loses the focus. A finding can be answered only when no text waits to be saved, because an answer also makes a new version of the instructions, and this screen ends the focus only by dragging the on-screen keyboard down.
- When the answer to a save of instructions is lost, the next save meets the person's own text as a newer version, because without the answer the app cannot tell that this version is its own. What they typed in that part since is set aside as not saved.
- Reminders planned on the device stay after a space is lost until the app reads again, because iOS holds them and only the app can take them back. The device plans at most seven days ahead. A notification that iOS already shows stays until the person clears it or signs out, because the app removes only the planned ones when a space is lost.
- The details of a task or an event that are told the item changed read it and send the same change again, so that the person's edit is not dropped. In a space this can replace what another member just wrote in the same property, without a notice; so can an edit on another item's page that waited behind an earlier one. This follows the app's rule for changes sent again: the last writer wins per property.
- On the iPhone two quick taps in a field with several values send the whole set twice, and the second can drop the first choice, because each tap sends the set as the screen shows it, and the screen shows the first choice only after its answer.
- A member who is made a viewer while they edit loses the waiting edit, because the server would refuse it, and the app does not send it. The text of a new task the server refused is not offered again, because the card for a new task opens only for a member who may edit.
- After a refused creation the iPhone's collection screen and event page do not offer the typed title of the new item or task again. The shared code reports the refusal, but only the screens of the Mac app use it to bring the text back. Both do the same in the personal tenant.
- The Mac app does not say that a mail thread is linked to a space, because it has no screens of spaces to open the link in. It keeps the person's list of spaces on the device without showing it, until they sign out, because the shared code, which the iPhone app uses too, reads that list at every connection.

#### Tests and CI

- From 2026-12-21, during the sixth epic, no Apple unit test, UI flow, native Kotlin test or Android device test was run, only builds. The owner decided this because the full runs had cost an issue in each of three epics and still failed on conditions of the test machine that no issue could fix; the owner tests after the program. Swift tests written since were compiled at best. Before that most were run; the shared Kotlin tests ran on the JVM throughout. The pull requests are listed under *Follow-up work*.
- The server of the UI flows has one person, who owns the space, because its setup makes one account and hands the flows one sign-in. No UI flow covers an invitation, an editor, a viewer or a second member.
- That a viewer gets no edit controls is tested mostly on the values that decide it, not on drawn screens, because the UI flows, which do draw them, can sign in only as the owner of the space.
- No UI flow covers sharing or merging an event. Both start from an event of an internet account's calendar, and the test server cannot create such a calendar: it consists of a database and the API only, without a provider to connect to.
- The server of the UI tests has no mail account, so no UI flow can show linked mail. Its setup starts a database and the API only, without a mail server that an account could connect to.
- In the last recorded full run of the UI flows two failed because of defects of the app outside the program: the page of a new person says that it does not exist, and the search field of a collection loses the keyboard after going back. One flow is always skipped, because it needs an Inbox item processed by an AI provider, which the test server does not have. They were not run again for this list, because the owner decided that Apple work is only built until the program ends.
- No real Google, Microsoft or CalDAV account was used, because the tests run against a fake provider and both isolation reviews had real accounts out of scope. How they answer was judged from their documentation and the fake provider.
- The test of the proxy rules that hide the feed secret, `deploy/Caddyfile.test.sh`, runs in no workflow, because Caddy is not installed there. It was run by hand.
- The check that a refused request changes nothing in a space does not look at notifications, stored credentials, the connection state of MCP servers, value links and the calendar switch, because it compares a fixed list of tables and these are not on it. The code behind each was read instead.
- The isolation suite has no successful sync of a space's MCP server; its case ends in a 502, because the suite has no MCP server to connect to. Copying a server as a non-owner and undoing a card are covered by tests outside the suite. The agent and transcription jobs of a space are covered only in part, because the suite's setup for these two services has no space.
- Load, query plans, Apple push and web push were not tested, because the last two reviews looked for ways data can reach the wrong person or be lost: load and query plans were out of their scope, and no push service was used.
- The isolation tests and the tests of switched-off app modules are slow, because they try every route or read with many callers and no case was dropped: this coverage is the program's security check. Single cases can pass their limit of 120 seconds on a busy machine. The files stay in separate CI shards only by their recorded durations, because CI spreads files by duration and nothing else keeps them apart.
- Some tests were seen to fail under load and were left alone, because they test nothing the program changes or failed once: `tenantIsolationRealtime`, `sempMessageTask`, `relationExpansion`, `lastContact`, `routeMatrix`, `databasesHandler`, `mailDraftBodyDelta`, `derivedInvalidations`, `genericOperationAgentToolsContract`, `accountHandler`, `PreviewSupportTests`.
- `tenantIsolationJobs` (alldots-api) can fail when the change log of its own setup is written after the first fingerprint, as `notifyInvalidation` writes it after the commit and nobody waits for it. Seen once in the runs of the last pass.
- The test that the personal export did not change computes its expected tables from the production list of excluded tables, so most tables added to that list by mistake would be missing from the export and the test would still pass. Several tables of a space's archive are compared with no rows on both sides, because the test's space has no content for them.

### Defects of `develop` found and not changed

Each is in code that `develop` has today, and the program left them alone. The first group is worth looking at before or right after the
final pull request.

**Loss or leak**

- **A capture can go out with the next person's session.** The senders behind `CaptureOutbox` and the write queue
  (`mobile/shared/data`: `CaptureOutbox.kt`, `QueueReplay.kt`, `queueSender` in `AuthenticatedApi.kt`) read the session anew for every request. A
  captures a photo or a recording; while it uploads, A signs out and B signs in on the same device. The capture lands in B's
  Inbox and is deleted for A. The ADR of 2026-11-27 on the capture outbox says this never happens. Traced, not run. Fix this first.
- **The first change of one day of a CalDAV series removes its guests**, its organizer, its second alarm and what the sync does not know from that day
  (`caldavIcal.ts`, `updateResource`). Repaired by sp-365b935d-d77d-4987-a797-f7148b433a72.
- **On CalDAV a change the person made to one day in their calendar app is lost** when a renamed or changed series is pushed in between: the merge
  stores the version of the whole resource after reading the series only (`mergeWithRemote` in `eventPushJob.ts`). A push of that day then
  replaces the change without a word, and on a server without a sync token no pass reads it at all. Repaired by sp-365b935d-d77d-4987-a797-f7148b433a72 too.
- Switching an account's calendars off mails a cancellation to guests who were invited by e-mail, though the meeting goes on
  (`eventInvitationItemDeleteHook`). Not planned.
- Changing the guests of an event whose details the calendar hides sends back the list as it was read, without them (Google and
  Microsoft adapters). Not tried with a real provider.
- What was typed last can be lost without a word: on the Mac when the app quits and the server does not answer for 20 seconds
  (`CalendarDesk.swift`), when a write is refused while another area still asks its question (`MacPageWork.swift`), when
  a new task with notes and no title is closed (`TasksPage+Actions.swift`, the iPhone too) or when the page is left before a new
  task is refused (`TasksPage.swift`); on the iPhone when a mail is swiped away while its address is being typed
  (`MailComposeScreen.swift`, `holdsUnsent`).
- A capture with two files, or a slow one, may go out with the other file or without it (`JournalCaptureRow.swift`,
  `CaptureFilePickers`).
- Leaving a meeting while a task is being created can leave the task outside the event (`HttpMeetingRepository.addTask`); an item
  added to a section of a collection on the Mac can end up without the section (`CollectionWork.swift`).
- On the iPhone, agent instructions typed just before their page is left are lost on a slow or missing connection; the Mac app keeps
  them and tries again. A failed note save that the
  device could not keep either is followed by the server's text.
- A Drafts folder is read up to 200 messages, and older drafts are missing without a word (`HttpMailDraftRepository.unsent`).

**Other**

- The address filter for MCP servers and other outgoing requests lets some IPv6 ranges through that can carry a private IPv4
  address: `::/96`, `2002::/16`, Teredo and `64:ff9b:1::/48` (`net/outboundAddressPolicy.ts`). Only the person's own connection can use it.
- `mcpSync.ts` logs two caught errors whole, against the logging rule.
- A recording is matched to an event with a time zone of its own as if the event were in the person's zone
  (`transcriptEventMatch.ts`).
- Two reads of agent runs have no second sort key (`getRunningAgentRunOfHeartbeat`, `listRunningAgentRuns`).
- `deploy/Caddyfile.test.sh`, which the program extended, runs in no workflow, because Caddy is not installed there.
- The rest of the 78 entries that the review bot found in the native Mac app, the iPhone app, the shared Kotlin layer, the review rules and
  a skill, as they were when each merge was made. The
  tables with file, defect and consequence are in the bodies of #2359, #2365, #2387, #2389, #2391 and #2392, each under
  "Findings of the review bot that belong to develop" or "Defects of develop, for develop".

### Follow-up work

- **Three approved issues stand before the final pull request**: sp-7b803ed9-35d0-42cf-a6eb-51600b16d028, sp-365b935d-d77d-4987-a797-f7148b433a72 and sp-fa92731a-de55-40f7-8182-12ac093a0189. They change calendar code, two texts in
  the Apple app and the erasure; their handovers name the sentences of this summary they make untrue.
- **Shared spaces in the native Mac app.** `offersSpaces` is false there (`SpacesOffer.swift`); the shared layer and the CoreKit models are
  ready. With it: opening a space's item from search and notifications, a sign of a thread's link, and a word when an own event
  moves into a space and leaves the Mac's calendar.
- **Export and account deletion in the Apple app**, for a space and for the personal account. Both exist in the web only.
- **Android.** Nothing of the program is on Android; the shared Kotlin code carries the logic.
- **The Apple tests and UI flows that were not run.** By the owner's decision of 2026-12-21 the Apple apps were only built from then on. These pull requests
  list Swift tests, UI flows, native Kotlin tests or Android device tests as NOT RUN:
  - by that decision: #2262 (in part), #2267, #2269, #2270, #2271, #2276, #2279, #2286, #2287, #2288, #2293, #2307, #2311, #2317, #2327, #2337,
    #2338, #2352, #2356, #2359, #2365, #2366, #2374, #2380, #2384, #2385, #2387, #2389, #2391, #2392;
  - before it, because the runner or a device did not start, the flows were too slow on this machine, or the tests were not in the plan of the change: #2230, #2233, #2234, #2235, #2236, #2241, #2245, #2248, #2249, #2252,
    #2256, #2257, #2258, #2259 and #2262 in part.

  To catch up: `mobile/scripts/check-changed.mjs` with a reserved simulator and emulator, `mobile/scripts/mac-tests`, and once the whole
  scheme `AlldotsUITests` (`mobile/docs/verify.md`).
- **A look with real accounts**: what Google, Microsoft and iCloud answer for hidden details, for a restored day and for a changed day with
  guests was taken from documentation and fakes.

### How to verify and to revert

**Verify**

- The full tenant isolation suite, after `pnpm install --frozen-lockfile` and `pnpm run build` in `backend/` (one of its files, `tenantIsolationJobs` of `alldots-api`, starts built code of `alldots-transcribe`):
  `npx vitest run --config vitest.integration.config.ts` with the files `tenantIsolation*.test.ts` of `alldots-api`,
  `alldots-agents`, `alldots-transcribe` and `alldots-ai-gateway`, and `tenantIsolationGrantAndBlob`, `rowLevelSecurity`, `tenancyCatalog` and
  `publicSurface` of `packages/data`: 14 files, 1,205 cases at `433e73624`.
- The three areas in CI: the pull request to `develop` touches backend, web and mobile, so every shard of the backend and the web runs. No job
  runs mobile: run `mobile/scripts/check-changed.mjs`, whose plan is the whole pipeline here.
- `node .github/scripts/issues.mjs validate`.
- By hand, with two accounts: create a space in the web and invite the second account; share an event from an internet account calendar on
  the iPhone and change it as the other member with the calendar switch off and on; confirm an Inbox card into the space;
  hand work over from a Semp chat; export the space; transfer the ownership; leave; delete the second account.
- The review bot refuses a difference of this size in one piece. The syncs were split at `develop`'s merge commits
  (`issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md`, 2026-12-24); how the final pull request is reviewed is the owner's and the controller's to decide.

**Revert**

- The program reaches `develop` as one merge commit, so `git revert -m 1 <merge>` takes all of it back. `develop`'s own commits came into
  `feature/shared-spaces` by merges and are not touched by the revert. To bring the program back later, revert the revert.
- **There is no migration in either direction.** The schema is edited in place in `0001_baseline.sql`. After the merge, and after a
  revert, every database is recreated from the baseline and the seed. Merging to `develop`, and merging a revert, deploys development at once
  (`deploy-development.yml`); because the baseline changed, that deploy drops the development database and its data without asking. A
  production deploy is refused until an operator runs `alldots-deploy prod reset-database`, which also deletes its data. A preview database is
  recreated at the next preview; a local one is recreated by hand.
- The app and the server belong together: a build from before the merge does not know spaces, and a build from after it asks a
  reverted server for routes it does not have. Reinstall the app with the server.
- `deploy/Caddyfile` and `deploy/docker/Caddyfile` changed, and a deploy does not install them: after either step run
  `deploy/docker/host/provision.sh` on the host as root, which installs the file as `/etc/caddy/Caddyfile` and reloads Caddy.

## Records and documents found wrong

Found in this pass and not changed, as the issue allows no change outside `issues/` and closed records stay as they are.

| Where | What is wrong |
| --- | --- |
| `docs/architecture/tenancy-and-security.md`, export of a space | `EXPORT_EXCLUDED_COLUMNS` does not apply to the `items` of a space |
| the same, the calendar feed | "No log holds the token" is too absolute |
| the same, the erasure in spaces | the list of places where the id stays is not complete (corrected by sp-fa92731a-de55-40f7-8182-12ac093a0189) |
| `docs/architecture/data-model-and-writes.md`, `member` properties | the purge does not reach the values of a deleted property (corrected by sp-fa92731a-de55-40f7-8182-12ac093a0189) |
| `docs/architecture/testing.md`, the realtime cases | it says a write in a space reaches no member's socket; members do receive it |
| `docs/architecture/domain-calendar-tasks-and-media.md`, *Calendar bindings* and *Adapters* | sentences about CalDAV writes and guests (corrected by sp-365b935d-d77d-4987-a797-f7148b433a72) and about guests invited by e-mail (corrected by sp-7b803ed9-35d0-42cf-a6eb-51600b16d028) |
| `backend/packages/data/src/calendar/sync/adapters/caldav/caldavIcal.ts`, header | attendees and other properties do not stay when a day gets its first own version (corrected by sp-365b935d-d77d-4987-a797-f7148b433a72) |
| the epic sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8, "leaves no row in any space that names it, except …" | more places keep the id; see *Export and erasure* above |
| handover of sp-834a0337-dc61-419c-af42-313f9a49e05f, *Known limits* | the two limits above are defects |
| handover and `-unread-changes` decision of sp-641c0741-5afd-4121-aee9-d22844e15528 | CalDAV does not make a day wait for the pass in every case (DAY-2) |
| decision of sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68, *Known limits* | a retry of the item sheet in a space can overwrite another member's change, not only the person's own; the "name" in a notification can be the e-mail address |
| record and handover of sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68, a request that loses a deadlock | the server repeats it up to three times on every route behind the HTTP adapter, a transfer, an invitation and an account deletion included, not only on the generic item routes |
