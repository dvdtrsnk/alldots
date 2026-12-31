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
  "failure": { "direction": "share | return", "errorCode": "...",
               "reason": "eventsNotSaved | calendarSignIn | storageFull | null",
               "events": [{ "id": "...", "name": "...", "date": "2027-03-14", "account": "..." }] }
} }
```

- `spaceId` is there in `shared`, `ending` and a failed `return`, else `null`. `progress` is `null` except in `preparing` and `ending`;
  `failure` is `null` except in `failed`. In `none` the role is `owner`.
- `failed` with `share`: the project is as it was before, and a new `POST` tries again. `failed` with `return`: the project is still
  shared, and a new `POST .../end` tries again.
- `failure.reason` is `null` when nothing but a new try helps. One case is not told apart: an event already in its calendar whose later
  change waits for a sign-in (one that only its calendar changes, or a change of guests) ends the share as `no_progress` with the reason `null`. With `eventsNotSaved` and `calendarSignIn` a new try would end the same way, and
  `failure.events` names what stands in the way, as in the preview below. Both are read anew for each answer, so once the person has dealt with every
  event the reason is `null` and a new try can work. `storageFull`: the server has no room for a copy of the files now; `events` is `[]`.
  A failed `share` has any of the three, a failed `return` `calendarSignIn` or `storageFull`; its events are items of the space.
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

`409 project_not_shareable` has `details: { "reason": "systemProject | eventsNotSaved | calendarSignIn", "events": [...] }`, with the events as in the preview
and `[]` for `systemProject`. It comes before anything is written.

A shared project that is deleted goes through `POST .../end` with `"trash": true`; when that is done the project is in the owner's trash and `GET .../sharing` answers `404`. The
whole project comes back first and then its root goes to the trash, as an ordinary project's row does on `DELETE`; subprojects and content stay live, as there. `DELETE /api/items/:id` of its root is `409
project_shared`.

### The preview

```json
{ "preview": {
  "projectId": "...",
  "blocked": "transferRunning | systemProject | partOfShared | accountInactive | eventsNotSaved | calendarSignIn | null",
  "blockedEvents": [{ "id": "...", "name": "...", "date": "2027-03-14", "account": "..." }],
  "contents": {
    "shared": { "subprojects": 0, "tasks": 0, "pages": 0, "files": 0, "fileBytes": 0, "events": 0, "recordings": 0,
                "transcripts": 0, "databases": 0, "heartbeats": 0, "mailThreads": 0, "lockedEvents": 0, "hasAgentInstructions": false },
    "copied": { "people": 0, "companies": 0, "healthRecords": 0 },
    "staysYours": { "links": [{ "databaseKey": "journal", "databaseName": null, "count": 2 }], "trashedItems": 0,
                    "hasOlderPageVersions": false, "agentRuns": 0, "mcpTools": 0 },
    "notShared": { "sharedSubprojects": [{ "projectId": "...", "name": "..." }] },
    "connectedCalendarEvents": 0
  }
} }
```

`contents` is `null` when `blocked` is not. `blockedEvents` is `[]` except with these two reasons, and then never empty:

- `eventsNotSaved`: a connected calendar does not have the event, or not where it belongs, and saving it there was given up. A change of the event by the
  person (one its calendar stores, the choice of its calendar included) saves it again, and in the trash it is no longer in the way.
- `calendarSignIn`: the event waits to be saved and the calendar's account needs a new sign-in or consent. After it the event is saved by itself; in the trash
  it is no longer in the way either.

Every event of the reason is listed, by date and then by name; with events of both kinds the reason is `eventsNotSaved`, and the others follow when those are
done. `id` is the item to open, for a changed day of a series that day. `name`, `date` (the local day) and `account` (the address of the calendar's
account) are `null` when there is none. An app built before sp-82e201e5-b328-4b06-bf68-fca4ec89c5d3 reads the two reasons as an answer it does not
understand and shows its ordinary failure. `databaseKey` is a system database's key and `databaseName` is `null`; for a database the
person made it is the other way round; `staysYours.links` never holds `threads` or `emails`. `mailThreads` are conversations, copied whole and followed later. `lockedEvents` are the events among `shared.events` of which only
their calendar changes name, date and times, time zone, place, description, link, repetition, calendar, guests, trash and restore (section 8). `copied` people and companies go with every value and their notes; `copied.healthRecords` are the records linked to the project or a subproject, shown whole and followed later (sp-09838d58-02a7-4449-ae5b-3ebc3f79698d). `staysYours.links` counts a health record only when it is linked to something in the project and not to a project itself. `connectedCalendarEvents` are the events among `shared.events` that stay in the owner's Google or
other connected calendar, without those still waiting to be saved there. Subprojects are always counted in `shared`, but for those already shared on their own: sharing has no choice of parts.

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
| `GET /api/spaces` | `{ "spaces": [{ "id", "role", "timezone", "name", "locale", "project"*: { "id", "name" } }] }`; `project` is never `null`, and neither is the `project` of an invitation and of an acceptance |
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
| `item_move_failed` (new, pushed; server sp-929bcb78-87d6-4d43-9da6-a271f6aca09d, for an item that stayed in a shared project sp-c3dd6585-716f-478e-a47c-313d4b248808) | whoever moved a single item, once, when a move answered with `202` ended without moving it | `?page=item&id=<item>&database=<key of its system database>`, with `&space=<space>` when the item stayed in a shared project |

The invitation mail links to `<origin>/?page=project-invitations`. The web answers `page=project` and `page=projects` with the account page, where
the person's shared projects are, and `page=item` as any page it does not know. A waiting invitation is listed by `GET /api/space-invitations` whether or not a notification was allowed
or read; no client shows an invitation only because of a notification.

## 4. A person's own place and own links

Server: sp-8907ffd7-27f2-487c-b8fd-1b7c8abebf4e.

| Request | Answer |
|---|---|
| `GET /api/shared-projects/places` | `{ "places": [{ "projectId", "spaceId", "areas": [option key], "parentProjectId": uuid or null }] }`: a row per project of a shared project that has a place, its subprojects too |
| `PUT /api/shared-projects/:projectId/place` `{ "areas"?: [string], "parentProjectId"?: uuid or null }` | `{ "place": { ... } }`; a field left out stays; `400 validation_failed` (also a parent for a project that is not the root), `404` |
| `GET /api/shared-projects/copies` | `{ "copies": [{ "spaceId", "kind": "person \| company \| file \| healthRecord", "originalId", "copyId", "projects": [{ "id", "name", "color": string or null }] }] }`: which person, company, file or health record of a shared project is a copy of one of the person's own; for an invited person those they brought in. `projects` are the live projects of the space the copy is linked to, by name and then id, empty for none or a copy in the trash |
| `GET /api/projects/:projectId/personal-links?subprojects=true` | `{ "links": [{ "databaseId", "databaseKey": string or null, "databaseName": string or null, "count", "items": [{ "id", "title", "threadId": uuid or null }] }] }`, at most 50 items per database, newest first; mail and health records shown to the project are never among them, so `threadId` is always `null`. An original is left out while the space links its copy to every item that the person's own links to it name |
| `POST /api/shared-projects/:projectId/copies` `{ "itemId", "dryRun"?: true }` (sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c, sp-09838d58-02a7-4449-ae5b-3ebc3f79698d) | brings a person, company or health record of the caller's own into the project, complete: `{ "copy": { "spaceId", "itemId" } }`; dry run `{ "preview": { "hasNotes": boolean, "companies": 0, "files": 0 } }` (`files` of a health record only); `403 space_read_only`, `404` |
| `GET /api/items/:id/returned-pages` (sp-77fa143c-90d1-4e73-83ee-31b64361ebe4) | `{ "pages": [{ "id", "title": string, "createdAt": timestamp }] }`, newest first: the pages that ended sharings left at a person or company of the caller's personal tenant, each a subpage of it with the project's name as title that no text links; `[]` for any other personal item, `404` in a space |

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

Server: sp-929bcb78-87d6-4d43-9da6-a271f6aca09d (into a shared project, the refusals), sp-c3dd6585-716f-478e-a47c-313d4b248808 (out of one), sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e (between two). `POST /api/items/:id/move-to-project`, sent to the tenant that holds the item, with `{ "projectId": uuid or null, "dryRun"?: true }`.
`null` is the personal tenant without a project: a subproject becomes a project of its own, a task has no project.

| Case | Answer |
|---|---|
| dry run | `200 { "preview": { "changesAudience": boolean, "contents": <as in section 1> } }`; nothing is changed. `changesAudience` is `false` when both projects are in one tenant. For a move out of a shared project, into the personal tenant or into another shared project, `lockedEvents` and `connectedCalendarEvents` are 0 |
| done at once | `200 { "item": { ... } }`, with the header of section 5 when the tenant changed |
| has files or pages | `202 { "transfer": { "id", "state": "preparing" } }`; the item stays where it is, and then a read of the old address is `410 item_moved`. A move that ends without moving it leaves the item where it is and is told by the notification `item_move_failed` (section 3) |
| refused | `403 space_read_only`, `403 space_owner_required` (out of a shared project by somebody else than its owner, also into one that the person owns; from a shared project of theirs into one that they only edit), `404`, `409 project_shared` (the root), `409 project_transfer_running`, `409 item_not_shareable`: with `details: { "reason": "eventsNotSaved | calendarSignIn", "events": [...] }` as in section 1, for the dry run too; with `"reason": null` and `[]` for a kind of item that belongs to no shared project (no event any more) |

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

for the personal tenant and every active membership. A tenant that failed has `"error": { "code" }` and `null` in `cursor`, `changes` and `schema`, and keeps its `space`. A space whose summary itself cannot be read is left out, as in `GET /api/spaces`, so a client asks about a missing space separately before it drops anything; the personal tenant is never left out.

`POST /api/batch-read` with `{ "entries": [{ "tenant": "personal | <space id>", "method": "GET | POST", "path": "/api/...?query", "body"?: { } }] }`, at most 60, answers

```json
{ "entries": [{ "status": 200, "etag": "... or null", "body": { } }] }
```

in the order of the request. An entry that did not fit has `"status": 0` and is asked again. Allowed: `POST /api/databases/:id/query` and `/facets`, and `GET` of the habits, the
timeline, the agenda, the reminders, the search, the recordings (`/api/transcripts`), the open approvals and their count.

## 8. A person's habits, Semp, mail

- The timeline and the agenda of a shared project hold every event for every member, and the tasks assigned to them or to nobody. The member's own `timelineVisibility` goes first: `shown`
  brings any task in, `hidden` leaves any item out (sp-43490af8-c2c2-4099-aa81-b1aa860332c8). A list or search of tasks answers all of them, with `assignees`; the client applies the same rule to Today and Planned.
- A task created in a shared project without `assignees` is answered with the person who made it in it; `[]` and `null` mean nobody and stay (sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42). Every task that is moved
  into a shared project, open or finished, is assigned to who moved it, and those of a project that is shared to its owner.
- Habit routes and habit fields of a task answer in a space as in the personal tenant (sp-43490af8-c2c2-4099-aa81-b1aa860332c8); each member has
  their own.
- `GET` of a project agent's instructions has `"proposed": { "text", "version", "savedByName" }` or `null`; `PUT` with `{ "proposed": "accept" | "discard" }` ends it and answers what `GET` answers then
  (sp-cf3964fa-aba2-405c-9e58-85e55a9a4423).
- A mail thread has `"suggestedProject": { "projectId", "spaceId" }` or `null`; an Inbox card's project options, the live subprojects of the person's own shared projects among them, carry `"spaceId"`, `null` for a personal
  one, and a card proposed for a shared project holds that project's id as its `project` (sp-41f3c6c4-a290-4515-abc1-f8bf775523ed). Confirmed without `space` such a card goes into that project, with the refusals of a confirmation with `space`; `409 proposal_not_for_space` when it names a second project too. The entry of the diary for a confirmed card that lies in a shared project has its
  `openTarget` with `"spaceId"`.
- **Mail** (sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200). A thread of the person's own mail has `"spaceProjects": [{ "spaceId", "projectId" }]`; `spaceProject`, the first of them, stays beside it until the
  last implementation issue of epic 12. `PUT /api/mail/threads/:threadId/space-project` `{ "spaceId", "projectId", "dryRun"?: true }` adds the conversation, for every owner and editor (`403
  space_read_only`; `409 mail_thread_not_shareable` when it has no message to copy); the dry run answers `{ "preview": { "messages": 0, "attachments": 0, "attachmentBytes": 0, "attachmentsKnown": boolean } }` (`false` while older messages were not read, so there may be more), and a client shows it with the sentence that everybody in the
  project sees all messages, later ones too, before it adds. `DELETE` of it takes `?spaceId=&projectId=` and takes the conversation out.
  - In the space: `GET /api/mail/threads?projectId=&cursor=` (subprojects included), `GET /api/mail/threads/:id` (also by the id of the thread's item) with `"projects": [{ "id", "name" }]`, `"addedBy": [{ "userId", "displayName" }]`,
    `"mine": uuid or null` (the reader's own thread, when they added the conversation themselves), `"canRemove": boolean`, `"itemId"` and `"tasks"`; a row of the list has neither `addedBy` nor `mine`; `POST /api/mail/threads/:id/tasks`; `GET /api/mail/messages/:emailId/content`, whose `contentState` `remote` has `"reason"`: `pending`,
    `mailboxUnavailable`, `reauthorizationRequired`, `messageNotFound`, `providerUnreachable` or `attachmentTooLarge`; the attachments, whose bytes `GET /api/blobs/:id` answers for their `blobId`, and their `save`; `DELETE
    /api/mail/threads/:threadId/project?projectId=`. The shapes are those of personal mail without account, folder and flags; a mail result of the search in a space has `"mine": uuid or null`, and one of either tenant has `"messageId": string or null`, the RFC `Message-ID` of the message its `itemId` names; a client lists a result of a space only when no personal result of the same answer has the same `messageId` or is its `mine`. Everything else of mail is `404` in a space.
  - `POST /api/mail/drafts` (personal) takes `{ "mailboxId", "mode", "body"?, "replyTo": { "spaceId", "emailId" } }` and answers a draft in the person's own account; every read of the draft has `"replyTo"` with the `"projectIds"`. A sent answer of an owner or editor is added to the project, that one message and nothing else of the person's own conversation; a forward and a viewer's answer are not.
- **Events of a calendar** (sp-c07c84f7-756b-4e6a-b253-592796a9a1de, sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c). `GET /api/events/:id/bindings` in a space also answers `"canChange": boolean` and `"lock": "organizedByOthers | readOnlyCalendar | guestsInvited" or
  null`; an entry of its timeline has `"calendarLock"` with the same values, `null` when this person may change the event; so does an event answered as an item or a row of a query. The `lock` of the bindings is there also when `canChange` is `true`. A refused write is `403 calendar_event_locked` with `details.reason`. `GET
  /api/calendar/events/:id/attendance` in a space answers organizer and attendees to every member; `canRespond`, `canInvite` and `canRemove` say what this person may do.
- **Health records** (sp-09838d58-02a7-4449-ae5b-3ebc3f79698d). A health record of a shared project, its files and subpages are read-only for everybody; the person it belongs to edits the original. An item answered from a space, a row of a
  query and a related item have `"sharedRecord": { "userId", "displayName", "mine": boolean, "canRemove": boolean }`, `null` for any other item. A write is `403 health_record_locked`, a creation in the space's Health records too, and for a viewer both are `403 space_read_only` as at any item; an owner or editor may link the record to a
  task, and with `canRemove` delete its relation to the project, which takes it out for everybody. The person it belongs to deletes the link of their original. When it is gone, the change log names its items as deleted and a read is `404`.
- An item of a shared project is attached to a message to Semp as a personal one is: `context` holds its `itemId` and the `databaseId` it has in the
  project's tenant, and names no tenant; the server finds it (sp-e041f496-0481-4f23-9964-e2b9ced3bb7f). A run is the person's own only. A conversation of the project's mail is attached as the item it is (`itemId`), one of the person's own mail as today.
- A change in Semp's answer and an action that opens a project carry `"spaceId"`, `null` for a personal item
  (sp-e041f496-0481-4f23-9964-e2b9ced3bb7f).

## 9. What a client may do before its server exists

Tests use a fake server that answers as above. Until the server's issue has landed on `feature/shared-spaces`, a new screen shows its ordinary failure
there, and nothing of the present app may break: a client reads a field marked with * as absent without failing the whole answer only
where its issue says so. That tolerance has ended: a client requires every field.

## 10. Where every member sees what

The owner, 2026-12-25: shared objects are shown to every member exactly as unshared ones are to their owner; a task is in a person's own day by its assignment (letter D). Every kind of object that can belong to a project (from the relations to Projects, Tasks,
Events and Files in `backend/packages/data/src/seed/`) stands against every place that shows one. A cell names the issue of epic 12 that makes it the same for every member, or of another epic as 11/05; a
letter names the decision that excludes it; "–" is a place that shows no such object of an unshared project either. A cell with neither is a gap and belongs into an issue. The search has no group for subpages, transcripts, health records and the rows of a project's own collection, so it finds them for nobody, shared or not. No page holds a picture; a picture at a project is a file. sp-3e23e46f-de27-4f4e-936f-069c4a51487a walks the table on both apps, sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d with two people.

| Object | Server | Overview | Lists, page of the project | Today, Planned, All | Calendar | Search | Pickers | Details and related lists | Semp | Notifications |
|---|---|---|---|---|---|---|---|---|---|---|
| shared project | 11/02 | 08 | 08 | 09 (filter) | 10 (color) | 08 | 07, 09, 10, 11, 12 | 08 | 13/04, 12 | 11/08, 02, 03 |
| its subproject | 11/02, S | 08 | 08 | 09 (filter) | 10 (color) | 08 | 07, 09, 10, 11, 12 | 08 | 13/04, 12 | – |
| task, subtask | 11/02, 11/16 | 08 | 08 | 09, D | 10, D | 08 | 09 | 09, 08 | 13/04 | 13/02, 10, D |
| repeating task and its days | 11/02, 11/16 | 08 | 08 | 09, D | 10, D | 08 | 09 | 09 | 13/04 | 13/02, 10, D |
| habit on a task | 13/02, V | – | 09, V | 09, V | 10, V | – | – | 09, V | 13/04, V | 13/02, V |
| event, series and its days | 11/05 | 08 | 08 | – | 10 | 08 | 09, 10 | 09, 12 | 13/04 | 10 |
| event whose calendar decides | 11/11, 11/12 | 08 | 08, 24 | – | 10, 24 | 08 | 24 | 24 | 13/04 | 10 |
| page, subpage, picture in it | 11/04, H | – | 08 | – | – | 08 (the page of an item), – | – | 08, 12 | 13/04 | – |
| file | 11/04 | 08 | 08 | – | – | 08 | 08, 09 | 08 | 13/04 | – |
| recording, transcript | 11/05 | – | 12 | – | 12 (its event) | – (a transcript) | 12, 24 (who speaks) | 12, 08 | 13/04, 12 | 12 |
| person | 11/02, 11/10, 11/15 | 08 | 08 | 09 (on a row) | 10 (birthday) | 08 | 24 | 08, 24 | 13/04 | – |
| company | 11/02, 11/10, 11/15 | 08 | 08 | – | – | 08 | 24 | 08, 24 | 13/04 | – |
| collection of the project and its rows | 11/02 | 08 | 08 | – | – | – | 08 | 08 | 13/04 | – |
| mail conversation, its messages, attachments and tasks | 13/10, 11/13 | – | 24 | – | – | 24 | – | 24 | 13/04, 24 | N |
| health record linked to the project | 11/14 | 08 | 08, 24 | – | – | – | 24 | 24 | R | – |
| diary, sleep, Library, Recipes | 13/01, P | P | 08, P | – | P | P | P | 08, P | P | P |
| instructions and automations of the agent | 11/06 | – | 12 | – | – | – | – | 12 | 12 | – |
| runs of the agent | 11/06 | – | 12 | – | – | – | – | 12 | 12 | A |
| approvals, problems and chats of the agent | 11/06, A | – | A | – | – | – | – | A | 12, A | A |
| who made and changed it | 11/02 | – | – | – | – | – | – | 09, 12 | – | – |
| views, quick filters | 11/02 | – | 08 | 09 | 10 | – | – | – | – | – |
| pin, area, order, parent of the root | 13/01, V | 08, V | 08, V | 09, V | – | – | 08, V | 08, V | – | – |
| reminder, private note, travel time, hiding | V | – | – | 09, V | 10, V | – | – | 09, V | – | 10, V |
| what was deleted in it | 11/02, T | – | 12 | – | – | – | – | – | – | – |

**The screens.** What a column says of the shared layer is drawn by 14 (overview, lists, page of the project, search), 15 (tasks, details, calendar, habits), 16 (Inbox, mail, Semp, recordings, diary) and 25 (mail, locked
events, people and health records of a project) on the iPhone and iPad; by 17 (windows, tabs, sidebar, recents), 18 (lists, page, search panel), 19 (tasks, details, calendar, habits), 20 (Inbox, mail, Semp, recordings, diary, notifications) and 26 (as 25)
on the Mac. The web shows no content of any project, shared or not; it has the invitations and the account page (04). There is no comment, no chat between people and no time entry in the product.

**Offline** every cell holds as for an unshared object (05), and with fifty projects (06). A project that moves or ends keeps its screens (05, 14, 17); a lost one leaves none (05, 14, 17, 24).

| Letter | What it excludes | Decided |
|---|---|---|
| P | The diary, sleep, Library and Recipes stay personal; a link to them is under "Only for you" of who made it. | the owner, 2026-12-25 |
| R | Health is sensitive: no agent, automation or Semp of any member reads a health record of a shared project; a person can attach one to a message. Nobody but the person it belongs to edits it. | the owner through the controller, 2026-12-25 |
| D | Calendar, Today, Planned, their counts and reminders leave out a task that is assigned only to others; All, the project, search and related lists have it. | the owner, 2026-12-25 |
| V | A value each member has for themselves; the object itself is shown to everybody. | the owner, 2026-12-25 |
| S | A subproject that was shared on its own before its parent keeps its own people. | the owner, 2026-12-25 |
| T | What was in the trash before the sharing stays in the owner's. | the owner, 2026-12-25 |
| A | Approvals, problems and chats of the project's agent go to the owner and to who asked. | first version |
| H | Versions of a page from before the sharing are readable after its end only. | first version |
| N | New mail starts no agent and sends no notification of the project; whoever has it in their mailbox is notified as today. | first version |

Issues: 02 sp-31848f25-7f5b-47cb-a13b-abd86b416e1f, 03 sp-c904bfba-0245-4bca-9983-30d43b6d50f5, 04 sp-3b69fa16-6f10-4e19-9827-1e825c6e0151, 05 sp-d12a5b12-3d71-4865-86da-c070fb91a9c8, 06 sp-455c33cd-798f-41f0-b976-8f26ac1dcc5f, 07 sp-7c003bbd-02cf-433c-87fa-bb571e921a44, 08 sp-384c97b9-5b1b-4a67-97d8-55cfd9709af0, 09 sp-1870f753-d8e7-4272-a5c0-0581564535a7, 10 sp-ab4fa429-ca62-4a42-88a2-80eccc08f0f3, 11 sp-0952377a-1395-47bd-89d1-7ab7a1e20a43, 12 sp-bd7ccdad-6a8a-406d-8421-d018e4ee8f99, 14 sp-4fc7a070-7f0a-4c51-bcd0-fdabb6043b7b, 15 sp-cd07c67e-bf38-4b68-b629-f4f673cf8248, 16 sp-4c9ca67a-5566-4825-a3ce-fb0a4e8dd28d,
17 sp-b145aeb8-7623-4fd6-9c5c-4c51ac273564, 18 sp-5623a37c-a019-42a6-b15f-11c343fdcb29, 19 sp-8e3d9f01-bebd-4378-b350-c6974980f5b7, 20 sp-390f5223-6fda-4579-8d45-54a7fdacbdbe, 24 sp-82e201e5-b328-4b06-bf68-fca4ec89c5d3, 25 sp-01b69e94-1796-4eed-8b73-12f6a153c2ce, 26 sp-84bd84f8-1812-40cb-a373-a219e9327689; 11/02 sp-6ba8b9a9-92b6-4773-9fdb-4be2ed46ddca, 11/04 sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08, 11/05 sp-ed8198a2-9de2-4d91-a787-9ee3930f842a, 11/06 sp-cf3964fa-aba2-405c-9e58-85e55a9a4423, 11/08 sp-5ba81059-535d-4c56-b30e-f5b11f5880d3, 11/10 sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c, 11/11 sp-c07c84f7-756b-4e6a-b253-592796a9a1de, 11/12 sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c, 11/13 sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce, 11/14 sp-09838d58-02a7-4449-ae5b-3ebc3f79698d, 11/15 sp-77fa143c-90d1-4e73-83ee-31b64361ebe4, 11/16 sp-fff1bb0e-bcbd-42f5-bc48-c5c7236ddf42;
13/01 sp-8907ffd7-27f2-487c-b8fd-1b7c8abebf4e, 13/02 sp-43490af8-c2c2-4099-aa81-b1aa860332c8, 13/04 sp-e041f496-0481-4f23-9964-e2b9ced3bb7f, 13/10 sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200.

## Actor and model

Actor: claude-delegated-by-david, in thr_nam7n4fs9r. Model: claude-opus-5-6. Date: 2026-12-25.
