# Decision: the interface between the server and the clients for shared projects

Epic 12 starts before epics 11 and 13 are finished. So this record fixes every request, answer, frame, header and link the clients of a
shared project use. The issue named with each one implements exactly this, and the clients build against a fake server that answers
exactly this. Whoever finds that a shape cannot be kept changes this record in the same pull request and tells the controller, before the
code differs from it.

Conventions: JSON, camelCase; every listed field is always there, `null` where the text says so; ids are UUIDs; times are ISO 8601 in
UTC. An error is `{ "error": { "code": "...", "details": { ... } } }`. "Space id" is the id of a project's hidden tenant. No client shows it
and no client says the word.

## 1. The sharing of a project

Server: sp-5ba81059-535d-4c56-b30e-f5b11f5880d3. The path takes the id of any project the person can read, in the personal tenant or in a
space, at `/api/projects/...` without a space in the path.

### The state

```json
{ "sharing": {
  "projectId": "<the id asked for>",
  "rootProjectId": "<the shared project it is a part of; its own id when it is no part of one>",
  "rootProjectName": "Jarní oprava chalupy",
  "state": "none | preparing | shared | ending | failed",
  "role": "owner | editor | viewer",
  "spaceId": "<uuid> | null",
  "progress": { "bytesDone": 0, "bytesTotal": 0 },
  "failure": { "direction": "share | return", "errorCode": "..." }
} }
```

- `spaceId` is there in `shared`, `ending` and a failed `return`, else `null`. `progress` is `null` except in `preparing` and `ending`;
  `failure` is `null` except in `failed`. In `none` the role is `owner`.
- `failed` with `share`: the project is as it was before, and a new `POST` tries again. `failed` with `return`: the project is still
  shared, and a new `POST .../end` tries again.
- For a member who is not the owner the state is `shared` until the project is gone; then the answer is `404 not_found`.

### The routes

| Request | Body | Answer | Refusals |
|---|---|---|---|
| `GET /api/projects/:id/sharing` | | `200` the state | `404 not_found` |
| `GET /api/projects/:id/sharing/preview` | | `200` below | `404 not_found`, `403 space_owner_required` |
| `POST /api/projects/:id/sharing` | `{ "invitations": [{ "email": "...", "role": "editor | viewer" }], "calendarWriteThrough": true }` | `202` the state | `400 validation_failed`, `403 space_owner_required` (a member who is not the owner), `404`, `409 project_not_shareable`, `409 project_transfer_running`, `409 project_shared` (part of a shared one), `429 rate_limited` |
| `POST /api/projects/:id/sharing/end` | `{ "trash": false }` | `202` the state | `403 space_owner_required`, `404`, `409 project_not_shared` |

One to twenty invitations. `calendarWriteThrough` may be left out and is then `true`. A repeated `POST .../sharing` answers the running or
the finished sharing with `202` and ignores its body, for the owner only; people are added to a shared project through its invitations.

A shared project that is deleted goes through `POST .../end` with `"trash": true`; when that is done the project is in the owner's trash and `GET .../sharing` answers `404`. The
whole project comes back first and then its root goes to the trash, as an ordinary project's row does on `DELETE`; subprojects and content stay live, as there. `DELETE /api/items/:id` of its root is `409
project_shared`.

### The preview

```json
{ "preview": {
  "projectId": "...",
  "blocked": "transferRunning | systemProject | partOfShared | accountInactive | null",
  "contents": {
    "shared": { "subprojects": 0, "tasks": 0, "pages": 0, "files": 0, "fileBytes": 0, "events": 0, "recordings": 0,
                "transcripts": 0, "databases": 0, "heartbeats": 0, "mailThreads": 0, "lockedEvents": 0, "hasAgentInstructions": false },
    "copied": { "people": 0, "companies": 0 },
    "staysYours": { "links": [{ "databaseKey": "journal", "databaseName": null, "count": 2 }], "trashedItems": 0,
                    "hasOlderPageVersions": false, "agentRuns": 0, "mcpTools": 0 },
    "notShared": { "sharedSubprojects": [{ "projectId": "...", "name": "..." }] },
    "connectedCalendarEvents": 0
  }
} }
```

`contents` is `null` when `blocked` is not. `databaseKey` is a system database's key and `databaseName` is `null`; for a database the
person made it is the other way round; `staysYours.links` never holds `threads` or `emails`. `mailThreads` are conversations, copied whole and followed later. `lockedEvents` are the events among `shared.events` of which only
their calendar changes name, time, place, repetition and guests (section 8). `copied` people and companies go with every value and their notes. `connectedCalendarEvents` are the events among `shared.events` that stay in the owner's Google or
other connected calendar. Subprojects are always counted in `shared`, but for those already shared on their own: sharing has no choice of parts.

### Subprojects

Every subproject of a shared project is shared with it without a further step, also one that is made, or moved in, later: it is a row of
the same space. `GET .../sharing` for it answers the state of the root, with `rootProjectId` other than `projectId`. It leaves the sharing only
by the move of a single item (section 6).

One exception: a subproject that was already shared on its own when its parent is shared later stays in its own space, with its own people. The
preview names it in `notShared.sharedSubprojects`, it is not counted in `shared`, and `GET .../sharing` for it answers its own state, with itself as
the root. A project that is shared cannot be moved into another shared one: `409 project_shared` (section 6).

## 2. Members and invitations

Server: the routes exist; sp-5ba81059-535d-4c56-b30e-f5b11f5880d3 adds what is marked with *.

| Request | Answer |
|---|---|
| `GET /api/spaces` | `{ "spaces": [{ "id", "role", "timezone", "name", "locale", "color", "icon", "project"*: { "id", "name" } }] }`; `project` is `null` only for a space made by hand, which exist until the last implementation issue of epic 12; the same holds for the `project` of an invitation and of an acceptance |
| `GET /api/spaces/:id/members` | `{ "members": [{ "userId", "displayName": string or null, "email"*: string or null, "role", "state": "active | left | removed" }] }`; a member who is not the owner gets an address only of an active member without a name |
| `PATCH /api/spaces/:id/members/:userId` `{ "role" }`, `POST .../members/:userId/remove`, `POST /api/spaces/:id/ownership` `{ "userId" }`, `POST /api/spaces/:id/leave` | `{ "ok": true }` |
| `GET /api/spaces/:id/invitations` | `{ "invitations": [{ "id", "email", "role", "createdAt", "expiresAt" }] }`, the owner only |
| `POST /api/spaces/:id/invitations` `{ "email", "role" }` | `202 { "ok": true }`, also when nobody has the address |
| `POST /api/spaces/:id/invitations/:invitationId/revoke` | `{ "ok": true }` |
| `GET /api/space-invitations` | `{ "invitations": [{ "id", "project"*: { "id", "name" }, "inviterName", "role", "createdAt", "expiresAt" }] }`; `spaceName` goes* |
| `POST /api/space-invitations/:id/accept` | `{ "ok": true, "spaceId"*, "project"*: { "id", "name" } }` |
| `POST /api/space-invitations/:id/decline` | `{ "ok": true }` |
| `GET`, `POST`, `DELETE /api/calendar/feed-link` in the space | as today: the member's own link to subscribe to the project's events in another calendar app |
| `GET /api/calendar/write-through` in the space, `PUT` `{ "writeThrough": boolean }` | `{ "writeThrough": boolean, "connectedEvents"*: 0 }`: whether other members' changes are written into this member's own connected calendar, and how many events of the project live there; a client shows the switch only when there are some |

Refusals: `403 space_owner_required`, `409 space_owner_cannot_leave`, `409 space_member_is_owner`, `409 project_transfer_running`
(invitations, acceptances, roles, removals and a handover while the sharing ends), `429 rate_limited`,
`400 validation_failed`, `404 not_found` (also an invitation that is answered, revoked or expired). A write of a viewer in a space is `403
space_read_only`.

## 3. Notifications and links

Server: sp-5ba81059-535d-4c56-b30e-f5b11f5880d3. All are rows of the recipient's personal tenant.

| Kind | To | Link |
|---|---|---|
| `space_invitation` | the invited person | `?page=project-invitations` |
| `project_invitation_accepted` (new, pushed) | the owner, once per acceptance; none for a decline | `?page=project&id=<project>&space=<space>` |
| `space_role_changed` | the member | `?page=project&id=<project>&space=<space>` |
| `space_member_removed`, `space_deleted` (the sharing ended) | the member | `?page=projects` |

The invitation mail links to `<origin>/?page=project-invitations`. The web answers `page=project` and `page=projects` with the account page, where
the person's shared projects are. A waiting invitation is listed by `GET /api/space-invitations` whether or not a notification was allowed
or read; no client shows an invitation only because of a notification.

## 4. A person's own place and own links

Server: sp-8907ffd7-27f2-487c-b8fd-1b7c8abebf4e.

| Request | Answer |
|---|---|
| `GET /api/shared-projects/places` | `{ "places": [{ "projectId", "spaceId", "areas": [option key], "parentProjectId": uuid or null }] }`: a row per project of a shared project that has a place, its subprojects too |
| `PUT /api/shared-projects/:projectId/place` `{ "areas"?: [string], "parentProjectId"?: uuid or null }` | `{ "place": { ... } }`; a field left out stays; `400 validation_failed` (also a parent for a project that is not the root), `404` |
| `GET /api/shared-projects/copies` | `{ "copies": [{ "spaceId", "kind": "person \| company \| file", "originalId", "copyId" }] }`: which person, company or file of a shared project is a copy of one of the person's own; for an invited person those they brought in |
| `GET /api/projects/:projectId/personal-links?subprojects=true` | `{ "links": [{ "databaseId", "databaseKey": string or null, "databaseName": string or null, "count", "items": [{ "id", "title", "threadId": uuid or null }] }] }`, at most 50 items per database, newest first; mail is never among them, so `threadId` is always `null` |
| `POST /api/shared-projects/:projectId/copies` `{ "itemId", "dryRun"?: true }` (sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c) | brings a person or company of the caller's own into the project, complete: `{ "copy": { "spaceId", "itemId" } }`; dry run `{ "preview": { "hasNotes": boolean, "companies": 0 } }`; `403 space_read_only`, `404` |

In a read with `include=relations` a personal item's target in a shared project has `spaceId` beside its id and no title; the client reads the title in that tenant.

The pin and its order are the member values `pinned` and `pinnedOrder` of the project, written as today with `PUT /api/items/:id/personal` in the
space. `areas` are keys of `Projects.tags` of the personal tenant, which is a multi-select. A project without a row of its own has the areas of its
nearest project above it in the same shared project, and none when no project up there has a row. A row with an empty list has none.

## 5. Something that moved

Server: sp-80e30530-0b02-4807-9faf-954a102c7921.

- **A write follows.** The answer is the route's own, with the header `X-Alldots-Space: <space id>`, or `X-Alldots-Space: personal`. An answer
  without the header was given by the tenant that was asked. A refusal of the other tenant (`403 space_read_only` of a viewer) carries the
  header too.
- **A read is told**: `410` with `{ "error": { "code": "item_moved", "details": { "itemId", "spaceId": uuid or null } } }`; `null` is the
  personal tenant. The same for a query, an overview or a timeline whose filter names a moved item; `itemId` is that item.
- **Frames** of `WS /api/sync`: `{ "type": "spaces" }`: the list of `GET /api/spaces`, a role in it or the list of `GET
  /api/space-invitations` changed. `{ "type": "doc:moved", "docId", "itemId", "movedTo": uuid or null }`: the open document is in that tenant now; the
  frame's `spaceId`, when it has one, is the tenant it left, as in every frame. After a move both tenants raise their ordinary
  invalidations; the change log of the tenant it left answers `reset`, for which no frame of its own exists: after `spaces` a client reads
  everything again.
- **A link** between a personal item and an item of a shared project is written at the personal item as today. Between two shared projects
  it is `409 item_link_elsewhere`.
- The former owner of a space that ended gets the same `410` and header (`personal`) for its addresses. Everybody else gets `404`.

## 6. Moving a single item

Server: sp-929bcb78-87d6-4d43-9da6-a271f6aca09d. `POST /api/items/:id/move-to-project`, sent to the tenant that holds the item, with `{ "projectId": uuid or null, "dryRun"?: true }`.
`null` is the personal tenant without a project: a subproject becomes a project of its own, a task has no project.

| Case | Answer |
|---|---|
| dry run | `200 { "preview": { "changesAudience": boolean, "contents": <as in section 1> } }`; nothing is changed. `changesAudience` is `false` when both projects are in one tenant |
| done at once | `200 { "item": { ... } }`, with the header of section 5 when the tenant changed |
| has files or pages | `202 { "transfer": { "id", "state": "preparing" } }`; the item stays where it is, and then a read of the old address is `410 item_moved` |
| refused | `403 space_read_only`, `403 space_owner_required` (out of a shared project by somebody else than its owner), `404`, `409 project_shared` (the root), `409 project_transfer_running`, `409 item_not_shareable` (a kind of item that belongs to no shared project; no event any more) |

A subproject moved out of a shared project goes this way too, with everything below it; so does a project moved into one.

## 7. Reading many projects at once

Server: sp-877f5873-947a-42ef-bf40-56433ca21a70.

`GET /api/sync/connect?since=personal:<cursor>,<space id>:<cursor>` (a tenant without a cursor may be left out) answers

```json
{ "tenants": [{
  "tenant": "personal | <space id>",
  "space": { "...": "as in GET /api/spaces, null for the personal tenant" },
  "cursor": "123", "reset": false, "changes": [{ "scope": "items", "...": "as GET /api/sync/changes" }],
  "schema": { "version": "...", "databases": [{ "id", "key", "properties": [{ "id", "key" }] }] },
  "error": null
}] }
```

for the personal tenant and every active membership. A tenant that failed has `"error": { "code" }` and `null` in `cursor`, `changes` and `schema`.

`POST /api/batch-read` with `{ "entries": [{ "tenant": "personal | <space id>", "method": "GET | POST", "path": "/api/...?query", "body"?: { } }] }`, at most 60, answers

```json
{ "entries": [{ "status": 200, "etag": "... or null", "body": { } }] }
```

in the order of the request. An entry that did not fit has `"status": 0` and is asked again. Allowed: `POST /api/databases/:id/query` and `/facets`, and `GET` of the habits, the
timeline, the agenda, the reminders, the search, the recordings (`/api/transcripts`), the open approvals and their count.

## 8. A person's habits, Semp, mail

- The timeline and the agenda of a shared project hold every task and event for every member, whoever a task is assigned to, except those whose own
  `timelineVisibility` is `hidden`. `notifications` and `alarm` of a task entry are `false` for a member when only others are assigned to it
  (sp-43490af8-c2c2-4099-aa81-b1aa860332c8).
- Habit routes and habit fields of a task answer in a space as in the personal tenant (sp-43490af8-c2c2-4099-aa81-b1aa860332c8); each member has
  their own.
- `GET` of a project agent's instructions has `"proposed": { "text", "version", "savedByName" }` or `null`; `PUT` with `{ "proposed": "accept" | "discard" }` ends it and answers what `GET` answers then
  (sp-cf3964fa-aba2-405c-9e58-85e55a9a4423).
- A mail thread has `"suggestedProject": { "projectId", "spaceId" }` or `null`; an Inbox card's project options carry `"spaceId"`, `null` for a personal
  one, and a card proposed for a shared project holds that project's id as its `project` (sp-41f3c6c4-a290-4515-abc1-f8bf775523ed). The entry of the diary for a confirmed card that lies in a shared project has its
  `openTarget` with `"spaceId"`.
- **Mail** (sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200). A thread of the person's own mail has `"spaceProjects": [{ "spaceId", "projectId" }]`; `spaceProject`, the first of them, stays beside it until the
  last implementation issue of epic 12. `PUT /api/mail/threads/:threadId/space-project` `{ "spaceId", "projectId", "dryRun"?: true }` adds the conversation, for every owner and editor (`403
  space_read_only`); the dry run answers `{ "preview": { "messages": 0, "attachments": 0, "attachmentBytes": 0, "attachmentsKnown": boolean } }` (`false` while older messages were not read, so there may be more), and a client shows it with the sentence that everybody in the
  project sees all messages, later ones too, before it adds. `DELETE` of it takes `?spaceId=&projectId=` and takes the conversation out.
  - In the space: `GET /api/mail/threads?projectId=&cursor=` (subprojects included), `GET /api/mail/threads/:id` with `"projects": [uuid]`, `"addedBy": [{ "userId", "displayName" }]`,
    `"mine": uuid or null` (the reader's own thread), `"canRemove": boolean`; `GET /api/mail/messages/:emailId/content`, whose `contentState` `remote` has `"reason"`: `pending`,
    `mailboxUnavailable`, `reauthorizationRequired`, `messageNotFound`, `providerUnreachable` or `attachmentTooLarge`; the attachments and their `save`; `DELETE
    /api/mail/threads/:threadId/project?projectId=`. The shapes are those of personal mail without account, folder and flags. Everything else of mail is `404` in a space.
  - `POST /api/mail/drafts` (personal) takes `"replyTo": { "spaceId", "emailId" }` and answers a draft in the person's own account; once sent, its conversation is added to the project.
- **Events of a calendar** (sp-c07c84f7-756b-4e6a-b253-592796a9a1de, sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c). `GET /api/events/:id/bindings` in a space also answers `"canChange": boolean` and `"lock": "organizedByOthers | readOnlyCalendar | guestsInvited" or
  null`; an entry of its timeline has `"calendarLock"` with the same values, `null` when this person may change the event. A refused write is `403 calendar_event_locked` with `details.reason`. `GET
  /api/calendar/events/:id/attendance` in a space answers organizer and attendees to every member; `canRespond`, `canInvite` and `canRemove` say what this person may do.
- An item of a shared project is attached to a message to Semp as a personal one is: `context` holds its `itemId` and the `databaseId` it has in the
  project's tenant, and names no tenant; the server finds it (sp-e041f496-0481-4f23-9964-e2b9ced3bb7f). Runs and mail are the person's own only.
- A change in Semp's answer and an action that opens a project carry `"spaceId"`, `null` for a personal item
  (sp-e041f496-0481-4f23-9964-e2b9ced3bb7f).

## 9. What a client may do before its server exists

Tests use a fake server that answers as above. Until the server's issue has landed on `feature/shared-spaces`, a new screen shows its ordinary failure
there, and nothing of the present app may break: a client reads a field marked with * as absent without failing the whole answer only
where its issue says so, and that tolerance goes with the last implementation issue of epic 12.

## Actor and model

Actor: claude-delegated-by-david, in thr_nam7n4fs9r. Model: claude-opus-5-6. Date: 2026-12-25.
