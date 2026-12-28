# Calendar, tasks and media domains

The rules that hold today for calendars, Events, recurrence and the calendar timeline, Tasks, the Journal, Sleep,
transcription (recordings, transcripts, speakers), the Library and blobs/uploads/files. All code paths are under
`backend/packages/data/src/` unless stated otherwise.

General mechanisms are only referenced here: choke point, hooks, value links and trash in
[data-model-and-writes.md](data-model-and-writes.md); transactions, locks and queue in
[transactions-and-side-effects.md](transactions-and-side-effects.md); tenancy in
[tenancy-and-security.md](tenancy-and-security.md); edges and errors in [edges-io-and-errors.md](edges-io-and-errors.md);
agents, approvals and the AI gateway in [agents-approvals-and-ai.md](agents-approvals-and-ai.md).

## Calendar

### Tenancy

- Calendars, Events and invitations are private to their tenant: no query reads or writes two tenants, and no calendar is
  shared. Three operations of a person make an Event of a space from personal data. Sharing a project moves its Events
  with their ids in one transaction over both tenants (*Events of a shared project*). The other two use each tenant in
  transactions of its own.
  Attaching an Event of an account calendar to a space (*Calendar bindings* below) creates a new Event there and removes
  the personal one. Confirming an Inbox card into a space (*Confirming a card into a space* in
  `domain-mail-and-inbox.md`) creates the card's Events, Tasks, People and Companies there, and reopening the card trashes
  them. Nothing is shared between the two tenants.
- Meetings arrive by email invitation (iMIP, `calendar/invitationIngestAction.ts`), except for an internet account
  with Calendars on, whose invitations come from its synced calendars (`calendar/sync/syncedInvitations.ts`) and whose
  e-mails the iMIP ingest skips; external calendars arrive by ICS subscription (`calendar/subscribedEventsImport.ts`), read-only, and through internet accounts, synced both ways.
  Each stays inside one tenant until a member attaches it to a space, or shares its project where *Events of a shared
  project* lets it move.
- An internet account's calendar is a Calendars row of `kind` `account` linked to its Mailboxes item by the
  `Calendars.account` ↔ `Mailboxes.calendars` relation (one-to-many). Its remote identity lives in tenant side tables
  keyed by item: `calendar_remote_state` (per calendar: `remote_id`, `remote_url`, `sync_token`, `ctag`,
  `last_synced_at`, `last_error_code`) and `event_remote_state` (per Event: its calendar, `remote_id`, `remote_href`,
  `etag`, `base_snapshot`, the field values of the last sync; `remote_id` unique per calendar). Both cascade with their
  items and are exported with the tenant (they hold no secret).
- The calendar sync is the system writer `CALENDAR_SYNC_WRITER` (`systemProcess: "calendarSync"`,
  `chokePoint/writerKind.ts`). It alone creates `account` calendars and writes `remoteName`, `remoteColor` and
  `readOnly` (system-owned, owner process `calendar`, checked against the writer in `calendarItemCreateHook` /
  `calendarItemUpdateHook`, `403 owner_violation` otherwise) and the `account` relation.

### Calendars and the default mark

Rules live in `calendar/calendarRowHooks.ts` and `calendar/calendarTrashHooks.ts`, registered in `domainWriteHooks.ts`.

- A calendar's `kind` is `own` (or empty), `system`, `subscription` or `account`. Only own calendars may be made
  default; only own and account calendars renamed. Own calendars may be deleted; an account calendar only by a
  `system` writer (it leaves when the provider or the account removes it). Other cases answer `403 forbidden` /
  `400 validation_failed`.
- An account calendar's `name`, `color`, `notify` and `hidden` are the user's: `name` and `color` override the
  provider's `remoteName` and `remoteColor`, and `null` means the provider's value.
- `color` must be `#RRGGBB`, `name` a non-blank title; `null` is refused for both except on an account calendar.
- Exactly one live own calendar holds `isDefault: true`. Marking one clears the others through `updateItemWithClient`;
  writing `isDefault` to anything else is refused unless another live own calendar holds the mark.
- **Lock order:** every reader/writer of the mark takes the advisory lock
  `pg_advisory_xact_lock(hashtextextended('calendars-default:' || <calendars database id>, 0))` first, then the
  calendar rows (`FOR UPDATE`, id order). An update takes it in `calendarItemUpdatePreLockHook`; delete and restore
  take it in `calendarItemDeletePreLockHook` / `calendarItemRestorePreLockHook` (pre-lock registries in
  `chokePoint/hooks.ts`), before the root row is locked.
- Deleting an own calendar: refused with `409 last_own_calendar` when no other live own calendar exists; when it was
  the default, the oldest other own calendar becomes default (system writer); every live Event on it is trashed with the
  calendar's deletion epoch. Restoring brings back exactly the Events of that epoch and clears the restored calendar's
  default mark.

### Event creation and calendar assignment

- `defaultCalendarCreateHook` (`calendar/defaultCalendarCreateHook.ts`), registered after the Events validation
  hooks, links every new Event that has no `calendar` edge to the chosen calendar or the live default calendar
  (lowest id if several). The edge is a system write in the create transaction.
- A caller chooses a calendar with `createEventInCalendar` / `withChosenCalendar` (a module-private
  `AsyncLocalStorage`). The chosen calendar must be a live own or account calendar of the tenant; anything else is
  the same `validation_failed` on `calendarId`. A read-only account calendar answers `403 calendar_read_only` unless
  the writer is `system`.
- The Events of a read-only account calendar follow the provider (`calendar/accountCalendarWriteGuard.ts`): a user's
  or agent's update, trash, or move into or out of it (an `Events.calendar` edge written or deleted) answers
  `403 calendar_read_only`; an agent's `item.delete`, and its `relation.delete` of the `calendar` edge, are refused the
  same way before an approval is stored. System writers pass: the calendar sync, and the internal writers of derived fields (`nextOccurrenceDate`) and cascades
  (a calendar trash). Lock order: the account calendar's row `FOR SHARE` before the Event's row, taken by the Events
  update and delete pre-lock hooks, the order a calendar trash takes them in.
- The hook reads the chosen or default calendar `FOR SHARE`; the default read is retried once when the mark moved
  while it waited. A missing default fails the create (`default_calendar_missing` log line).

### Event participants and invitations

- The participant edge (Events `people` ↔ People `events`) and its `role` are user-owned; the `invitation` object in
  the edge metadata belongs to the calendar module (handoff recorded in `calendar/calendarModuleManifest.ts`).
- `eventParticipantEdgeWriteHook` (`calendar/eventParticipantEdgeHook.ts`) enforces, for both sides of the relation:
  - non-`system` writers must send the stored invitation back unchanged (`invitationReadOnly`);
  - metadata has only `role` (`organizer` | `attendee`) and `invitation`; an organizer edge has no invitation, points
    at `System settings.selfPerson` and is the Event's only organizer;
  - item ids must be canonical 8-4-4-4-12 UUIDs (`nonCanonicalItemId`), so the hook always finds the stored edge;
  - it locks the Event row (`NOWAIT` under value-link admission) before reading edges — except for an insert-only
    write without invitation that is not an organizer edge (`createRelationIfAbsentWithClient` passes
    `insertOnly: true`), which must take no Event lock to avoid deadlocking with the People `lastContact` job key.
- An organizer's update (`invitationEventFields`) is adopted into the Event's `name`, `place`, `date`, `timeFrom`,
  `timeTo`, `endDate` field by field, only while the stored value equals what the previous invitation produced, under
  the per-tenant `UID` advisory lock and the Event row lock. Only a message from the stored `organizerEmail` may
  update (`sender_not_organizer`). `name` is never cleared. A refused Event write rolls back the whole email.
- Trashing an Event mails a `CANCEL` to each guest with an `invitation`, sent or not, whoever writes: a person, an agent
  or the calendar sync for a deletion at the provider. Only the removal of a personal Event for a calendar binding
  (`CALENDAR_BINDING_WRITER`) mails nobody, because the meeting goes on. Withdrawing one guest through the participant
  writes (`replaceEventPeople`, `changeEventInvitees`) mails them a `CANCEL` too; a plain delete of the `people` relation
  mails nobody.
- The invitation delivery job reads its pool and transports from a binding the API queue runtime sets
  (`setEventInvitationDelivery`, `calendar/eventInvitationJob.ts`); see [Adjacent rules](#adjacent-rules).

**In a space** no `people` edge holds an `invitation`: the hook refuses one there (`invitationReadOnly`). The mail of a
meeting that moved into a space stays in the personal tenant of the person whose mailbox it is, in `shared_event_mail`,
one row per Event: the guests of their own meeting with the original person and the invitation object of the edge, or
the Invitations item of a meeting somebody else organizes, with the fields it last gave the Event. The space has the
Event's `event_calendar_facts` row instead: `guestsInvited` with `invited_by`, or `organizedByOthers` with the UID the
mail names.

- **Their own meeting.** Only `invited_by`, while an active owner or editor of the space, changes or trashes it
  (`calendar_event_locked`, `guestsInvited`), and only their participant routes change its guests
  (`calendar/sharedEventGuests.ts`). A change of what the guests were told, and the trash, queue the messages from the
  space to their tenant; the invitation job takes the guests and the mailbox from the row and the fields from the space,
  read as this person, and sends nothing once they are no member or the row is gone. An answer by mail updates the row,
  and a job writes it into the facts.
- **A meeting by mail.** An update or cancellation from the stored organizer updates the owner's Invitations item and
  queues a job that adopts the fields that still hold what the invitation gave, by `invitationEventFields`, or marks the
  Event `cancelled`. The job reads the current invitation and the earlier values from the row, and stores the new ones
  beside them before it writes the Event, so a job that stops between the two commits, runs again or runs after a later
  one ends with the same state. It writes nothing while that person is a viewer of the space. The owner's answer goes
  out from their mailbox and becomes their `response`; once they have left the space, it goes into their own calendar,
  and the Event made there follows the organizer too.
- **Another member with the same UID** in their own mailbox gets a pointer from their Invitations item to the space
  Event instead of an Event of their own (`projectTransfer/projectEventLinks.ts`), and answers from their mailbox.
  A project with two Events reached by mail under one UID does not move (`project_not_shareable`).
- **A leave, a removal, a disconnected mailbox or an account's deletion** mails nobody. The row stays with the person
  until their account is erased; the Event stays in the project, locked. A handover of the project changes nothing here.

### Event times and zones

- An Event's `date`, `timeFrom`, `endDate` and `timeTo` are wall-clock values in its `timeZone` (an IANA name);
  without one, in the tenant's zone (`getCalendarClock`). All-day days are not zoned. A timed Event that a member
  attaches to a space carries its zone there, because the space's may be another (*Calendar bindings*), and so does one
  an Inbox card creates in a space whose zone is another. A Task has no zone; a card's timed Task is converted to the
  space's (*Confirming a card into a space* in `domain-mail-and-inbox.md`).
- `timeZone`, `recurrenceRule`, `exceptionDates` and `recurrenceId` are the provider fields of a synced Event:
  system-owned with no owner process (the sync writes them together with `seriesId`, and an Events pre-write
  transform clears the raw rule), written only by `CALENDAR_SYNC_WRITER` and, for the space Events of an attach, by
  `CALENDAR_BINDING_WRITER`; the move of a shared project (`projectTransfer/parts/events.ts`) also writes the
  `timeZone` of a moved Event that had none and, on a moved series' `exceptionDates`, the dates of the days it takes
  no item for. `calendar/syncedEventFields.ts` refuses
  any other writer naming them (`403 owner_violation`), except the calendar module's own writes: the cleared raw
  rule, the new start time of a series on its `exceptionDates`, the zone and original start of an occurrence item, the
  zone and `exceptionDates` of a split's new series and, each written as `CALENDAR_BINDING_WRITER`, the original start of
  an occurrence that a split moves to another day, the start of a purged occurrence item on its series'
  `exceptionDates` and the start a restored occurrence item of a space takes off that list; and except the `timeZone` of an Event that an Inbox card creates in a space of another zone
  (`withZoneOfOtherTenant`; *Confirming a card into a space* in `domain-mail-and-inbox.md`). It judges the values for every
  writer (`400 validation_failed`): a valid IANA zone (no fixed offsets), non-blank RRULE text, a list of local starts,
  a local start; a raw rule never next to `recurrence` or on an occurrence item, `recurrenceId` only on one. A local
  start is `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` in the Event's zone.
- Readers convert to the tenant's wall clock before they compare or show anything (`scheduleInTenantZone`): the
  timeline and its consumers (agenda, agent tool) and the reminders feed, where `toTimelineItems` applies it, and the
  subtitle of a global search result (`buildSubtitleParts`). The candidate reads of the timeline and the feed take one
  day more on each side for a zoned Event and filter the converted days. There a stored zone that is no IANA name
  leaves the row out with a log line (`property: timeZone`); the search lists an Event whose zone, day or times cannot
  be read with its stored values.
- A user's or agent's edit of `date`, `endDate`, `timeFrom` or `timeTo` is the tenant's wall clock, as every client
  shows it. On a timed Event whose zone differs from the tenant's, the Events pre-write transform
  `zonedEventEditTransform` (`calendar/zonedEventEdit.ts`, after the time transform) lays the edited values over the
  stored ones shown in the tenant's zone and stores the result in the Event's zone, so the Event keeps its zone and
  its unedited times their instant. An all-day result is not moved. The calendar sync and other system writers store
  their values as sent.
- An occurrence item has the zone of its series, whatever kind of series it is, and the new series of a split the zone
  of the old one. Times taken from a series, by an occurrence that follows it or that a split moves, are in the Event's
  own zone already and are not converted (`withTimesInEventZone`).

### Recurrence model (Tasks and Events)

- A series is one rule plus one template. Only occurrences with state of their own (done, wontDo, missed, moved,
  edited, cancelled) are stored items; the rest are projected.
- Shared identifiers: `seriesId` and `occurrenceDate` (`YYYY-MM-DD`, never changed by moving). A virtual occurrence
  is addressed as `<seriesId>@<occurrenceDate>`.
- Editing a series updates the template and its open, unedited occurrences; done/wontDo/missed occurrences keep their
  values. Deleting a series keeps completed occurrences as history.
- In a space a series keeps each member's personal values out of its template and its occurrences: the template of a
  Tasks series holds neither `notifications` nor `alarm`, no shared row of an occurrence holds a personal value (a
  materialized one, the next one of an advance, a nightly rollover and a duplicate alike), and a series edit naming a
  personal property is refused with 400 `validation_failed`. Each member's own values are copied from one stored item to
  another instead: for an Event series as *Event series and occurrences* says, for a Tasks series from its current task
  (`task_recurrence.item_id`). When the series moves to another task (`moveTaskRecurrenceToItem`: the advance, including
  onto an open occurrence already stored, and the nightly rollover) each member's personal values of the previous task
  that the member has not set on the new one are copied to it, in the transaction of the move. A value the member had set
  on an open occurrence the advance moves onto is the series' value from then on, as for the days that are not stored: in
  the same transaction every other live occurrence of the series that is `notDone` or later than the new current task,
  whatever its status, and where the member's value still reads as the one of the task the series left takes it
  (`followSeriesMove`), for every member with values, and each member whose value changed gets the invalidation of a
  personal write. An occurrence that is created while the series stays where it is, by the materialize route or by a
  rollover that leaves the series on a later task, gets every member's values of the current task in the transaction
  that creates it, `timelineVisibility` included: a read takes a stored Task's values from the Task alone. When a member
  changes own values of the current task, every other live occurrence of the series that is `notDone` or later than it,
  whatever its status, and where the member's value was still the old one takes the new one in the same transaction
  (`seriesTaskFollowPersonalWriteHook`); another value the member set on the occurrence itself stays. So a stored
  occurrence ahead has either the series' value or one the member set on it. Two states are outside this: two
  overlapping writes of one member to one value, which can leave an occurrence on the first, and a closed occurrence the
  series has passed, when the start of the series is moved back before it and it is opened again. The hook, and in a
  space every write that sets the current task to `done` or `wontDo`, lock the live occurrences that are `notDone` or
  later than that task, or than the day the write moves the start of the series back to, in id order, then the
  `task_recurrence` row, and read and lock the occurrences again (`tasks/taskOccurrenceFollow.ts`). They wait for these
  locks, and so does the approval projection of such a write that also changes `recurrence`. A write that locks the row
  before it reaches the advance locks the occurrences before it (`lockStoredDaysBeforeAdvance`). A personal tenant keeps
  personal values as ordinary values of the template and the occurrences, and its advance locks no other occurrence.
- In a space an occurrence of a Tasks series that is created (by the advance, the nightly rollover or the materialize
  route) takes those `assignees` of the series' current task (`task_recurrence.item_id`; in the advance the closed task)
  who are still `active` members, or none (`tasks/carriedAssignees.ts`). The template does not hold them. The memberships
  are held after the items and the `task_recurrence` row. A stored occurrence the series moves onto keeps its own
  `assignees`. A duplicate made by hand is a new task.
- In a space a new task without the key `assignees` is assigned to the person who makes it, the acting user of the
  write (`tasks/defaultAssignees.ts`, a pre-write transform of the Tasks module): at every route, and for who
  confirms an Inbox card. `[]` and `null` mean nobody and stay. A writer that names who asked for the write
  (`requestedByUserId`) makes the task theirs; a run on a Semp chat names its person so, and a task it makes in a shared
  project belongs to who asked. Else a task of a
  project's agent (a writer with `agentProjectItemId`, also when a person approved the write) or of work without an
  acting user is assigned to nobody, and an occurrence of a series takes its series' assignees or none. A repeated
  create with the same key answers the first task as it is. The Tasks of a personal tenant have no `assignees`.
- Dates and times are wall-clock values (an Event's in its zone) compared as text; a DST change there moves nothing.

### Event series and occurrences

- The rule is the user-owned `json` property `recurrence` of Events, validated by `calendar/eventRecurrenceHook.ts`
  against `fixedRecurrenceRuleSchema` (`weekdays`, `monthDates`, `nthWeekday`; `yearDates`, floating rules and
  `null` are refused, except `null` from the calendar sync). The Event's `date` is the series start. Day matching is
  shared with `tasks/nextDueDate.ts` (`eventSeriesOccursOn`).
- An Event series has no row of its own: `seriesId` is the id of the Event carrying the rule. An occurrence item is
  never a series.
- A series with `recurrence` may carry `recurrenceEnd`, a user-owned `date` property: the inclusive last day of the
  series. The recurrence hook refuses it unless it is a calendar day on a row with `recurrence`, no `seriesId` and no
  raw `recurrenceRule`, not before the series' `date`; it judges the written row on writes naming `recurrenceEnd`,
  `recurrence` or `date`, except the calendar sync's. `null` removes the end. Every reader of a fixed rule stops at it
  (`eventSeriesDatesInRange` and `eventSeriesOccursOn`, `calendar/eventSeries.ts`): the timeline expansion,
  materialization and proposal targets (a later day is `400` like a day the rule skips), the match of a transcript to an
  occurrence, `nextOccurrenceDate` and the comparison of two series (*Merge proposals*). It is user-owned like the rule it ends, so a user may also set it through the
  generic item routes; in a series bound to a member's calendar the write guard judges it as it judges `recurrence`
  (*Writing a bound Event through*). It is not sent to an account calendar's provider.
- The same readers leave out the days that the `exceptionDates` of a series with `recurrence` name, where an entry names one start: a bare day, or a start at the series' own time, stands for the regular occurrence of its
  day in the series' zone, and one at another time (an extra date, a day of a further `RRULE`) takes no regular occurrence
  along. An Event trashed while it names a regular start of its series keeps that start's day in `occurrenceDate`, so the day is still known after the series gets another start time. An entry is there for a start that is given up, so what a following copy of the series sends adds none for an occurrence
  that has a live item which is not cancelled; a restore takes its entry off again (below). Such a series has the list
  from its provider, the push of a cancelled occurrence, an attach, a split, the purge of a cancelled occurrence or the
  move of a shared project.
  A list holds at most 1000 entries; days added to a full one push out the oldest (`withinExceptionDatesLimit`).
- `seriesId` and `occurrenceDate` are system-owned (owner process `calendar`); only
  `calendar/materializeEventOccurrence.ts` and the series split (`calendar/eventSeriesFuture.ts`) write them, except
  that the calendar sync and the calendar binding write the `seriesId` of a provider's exception, clear the
  `occurrenceDate` of an item they make one (*The binding's sync*) and write that of an exception the provider set back
  to its series (below), and the trash of an Event writes it on an item that names a regular start of its series, as does
  the push that creates a restored exception at its regular start (`keepRestoredDay`). Materialization copies the series' fields (not invitations) under
  `pg_advisory_xact_lock('eventOccurrence:<tenant>:<seriesId>:<date>')` and the series row `FOR NO KEY UPDATE`, and
  creates at most one item per occurrence: a sync that stores a provider's exception holds the series
  row too, so the day's item is looked for again once that row is locked. An occurrence of a series whose `cancelled` is
  set (*Calendar bindings*) is stored `cancelled` too. `POST
  /api/events/series/:seriesId/occurrences/:date` is idempotent (201 then 200).
- Cancelling an occurrence is trashing its item; readers treat a trashed occurrence item as cancelled. The day of an
  occurrence item is its `occurrenceDate` or, without one, the day of its `recurrenceId`
  (`calendar/cancelledOccurrences.ts`).
- The purge of a trashed occurrence item puts its start on the `exceptionDates` of its series, whatever kind of rule
  that has, so the start stays cancelled (`cancelledOccurrencePurgeHook`, `cancelledStartOf`): the regular occurrence of
  its day at the time the series starts then, else exactly the start the item names, so a purged extra date takes no
  regular occurrence along. An attach, a split and the move of a project list a trashed item's start the same way. It is written in
  the purge's transaction as `CALENDAR_BINDING_WRITER`, which records no push, once the purge pre-lock hook has locked
  what a write of the series locks first and the series row, before the item's. A start that is on the list already, or that
  a live occurrence item stands for, is not added, and a series that is in the trash or gone gets nothing: when it is
  restored after that, it shows the day. The restore of an occurrence item in a space takes its entry off the list again
  (`cancelledOccurrenceRestoreHook`). The entry of an item that names another start stays while a calendar is the source,
  until the push of the restore takes it off.
- **Members' values of an Event series in a space.** The transaction that stores an occurrence, by materialization or by
  the bound sync for a new exception, copies every member's own values of the series to it (`copyItemMemberValues`)
  except `timelineVisibility`, which a read takes from the series while the occurrence has none. A split copies all of
  them to the new series. The memberships of the members with values are held before the bindings and the series row
  (`lockMembersWithValues`), the order a membership change takes them in. What a member sets on an occurrence stays:
  later the pairing of their own copy gives a value only where they have none (*Pairing a copy that existed before*).
  Only a repeated attach writes over the values the attaching member has, with those of their personal Event (*Who
  finishes or undoes an attach*). When a member changes their own `alertMinutes` or `travelMinutes` of the series, every
  live occurrence item
  where their value was still the old one takes the new one in the same transaction, a provider's exception included
  (`seriesOccurrenceFollowPersonalWriteHook`); `response` and `privateNote` do not follow.
- An occurrence item no provider holds follows its series (`calendar/eventOccurrenceFollow.ts`): when a series write
  changes `name`, `type`, `place`, `url`, `description`, `alertMinutes`, `travelMinutes`, `timeFrom`, `timeTo` or the
  series' length, every such live occurrence item whose value was the series' old one takes the new one, in the series
  write's transaction and as its writer; a field the occurrence changed itself keeps its value, and its day never moves.
  When the provider moves the series to another `timeZone`, an occurrence that still has the series' old `timeFrom`,
  `timeTo` and `timeZone` takes the new three together, and one where any of them differs keeps all three and its
  `endDate`. A provider holds an item with a remote state, and, while a space series has an active source
  binding, an item with a `recurrenceId` and no `occurrenceDate`: the member's remote state is not the space's to read.
  Such an item keeps its values whoever changes the series. An item no provider holds also follows its series out: when
  a provider's change of the rule, the start or the `exceptionDates` leaves the series without its `occurrenceDate`
  (`isDayGone`), the sync that writes the series, or the push that merges the change, cancels it in the same
  transaction, in a space as `cancelled` (*The binding's sync*) and in a personal calendar as a trash (**Apply**). An
  item whose own last day is before today in its zone stays, for it took place, though a change of it that waits is lost
  too; every item stays while the rule cannot be read. A day that comes back to the series later stays cancelled.
  An update or trash of an occurrence item locks its series' row first (an update and a delete pre-lock hook), the order
  the follow takes; the hook reads the item again once it holds that lock and also locks the series it then names, since
  a split may have moved it. The restore and the purge of an occurrence item take what a write of the series locks first
  and then the series row before the item's
  (`calendar/cancelledOccurrences.ts`), since both write the series.
- "This and all future events" of a local series with `recurrence` (not an occurrence item, not a raw-rule series, not
  in an account calendar: `409 conflict`; an unknown or foreign id `404`) is two routes, each one transaction through
  the choke point that locks the series row before any of its occurrence items. The series' first day is its first
  rule day on or after its `date` that its `exceptionDates` do not name, or that they name and a live occurrence item
  stands for. A space series with an active `sourceOfTruth` binding (*Calendar bindings*) follows a
  member's calendar as a series there does, so both routes refuse it with the same `409 conflict`, to that member and to
  everyone else, whatever the member's switch says; once the binding ended they serve it. They read the binding without
  a lock, since they hold the series row and the bound sync locks the binding first.
  - `POST /api/events/series/:seriesId/end` `{ from }` (`200 { ended: true }`): a `from` on or before the first day
    trashes the series row as a delete of it does; otherwise the series' `recurrenceEnd` becomes the day before `from`
    (an earlier end stays) and its live occurrence items whose day is `from` or later are trashed. A repeated call,
    also for a series already trashed, changes nothing and answers the same.
  - `POST /api/events/series/:seriesId/split` `{ from, to? }`: a `from` on or before the first day with `to` absent or
    equal answers `200` with the series row, which the client then edits. Otherwise it answers `201` with a new series
    starting on `to` (`from` when absent): the series' user fields (as materialization copies them, `endDate` keeping
    the length), edges without invitations and, in a space, each member's own values, the rule moved by `to - from` days
    (each weekday by that many days modulo 7, month dates clamped to 1..31) and `recurrenceEnd` moved alike. Its
    `exceptionDates` are those of the old series from `from` on, with the starts of its trashed occurrence items among
    them, listed as the purge lists them, moved by as many days. The live occurrence items whose day is `from` or later move to it, their
    `occurrenceDate`, `date`, `endDate` and the day of a `recurrenceId` they have from an ended binding by as many days,
    and the old series ends the day before `from`, or is trashed when the new one replaces all of it. The trashed
    occurrence items stay with the old series: one restored later shows on its own day, unless that series is trashed.
    The `nextOccurrenceDate` of the new series and of a kept old one is recomputed. A `from` after the series'
    `recurrenceEnd` is `400` on `from`, and a series whose `cancelled` is set is `409 conflict`, as its rest would become
    a live series; its end is served.
- A synced series may carry a raw `recurrenceRule` (RRULE text) and its `exceptionDates` instead of `recurrence`.
  It is expanded by `expandRecurringSeries` (`calendar/recurrenceExpansion.ts`, shared with subscribed events) in
  the series' zone, without the starts `exceptionDates` names; a rule outside the supported subset, or a zone that
  cannot be read, shows the series row once. Rule days and `occurrenceDate` are days in the series' zone; virtual
  ids are `<seriesId>@<that day>`.
- An override is an occurrence item of a synced series: `seriesId` plus `recurrenceId`, the original start it replaces
  (a day or a date-time, either of which names that day's occurrence). It replaces its occurrence live or trashed,
  wherever its own days are: in the timeline an item whose `occurrenceDate`, or the day of whose `recurrenceId`, is a
  rule day stands in for that day, for a series with `recurrence` and one with a raw rule alike, as neither starts twice
  a day. The item keeps its day when the series' start time changes. A raw rule compares `exceptionDates` with the exact
  start, as the providers do, so `exceptionStartTransform` gives every regular entry the new start time, while any other keeps its start, in the write that changes
  a series' `timeFrom`, for either kind of rule, unless the calendar sync or the calendar binding writes, which name the
  list themselves.
  An override the provider deletes while its series still has the occurrence is set back to its series
  (`calendar/occurrenceReset.ts`): the rule, as the provider has it and as the series here has it, holds the day of the
  original start, and neither's `exceptionDates` name that start. The item then takes the series' content, times, zone
  and length, gets `occurrenceDate` and loses `recurrenceId`, its remote state and its push state, and keeps its id,
  page and edges; from then on it is an occurrence item no provider holds. Any other deletion of an override cancels its
  day, one of a series whose rule cannot be read included.
  The sync stores provider overrides; materializing an occurrence of a series with a raw rule, of any series in an
  account calendar, or of a space series with an active `sourceOfTruth` binding creates one, copying `timeZone` and
  naming `recurrenceId` (a date-time for a timed series), admitted by the create hook only inside
  `withKeysCopiedFromSeries`, as the copied `cancelled` and what a split's new series takes over are. Such an item has
  its `occurrenceDate` as well and is none the provider holds, until a change that makes it differ from its series, or
  its restore, was written there as an override (an item whose day its trash wrote is one the provider holds or held
  until its restore is sent): the item of a space then loses its `occurrenceDate`, as one of the
  provider's own. A raw-rule date that the rule skips or excludes is `400 validation_failed`.
- Editing rules (`syncedRecurrenceTransform`): a `recurrence` edit of an Event with a raw rule clears
  `recurrenceRule` and `exceptionDates` in the same write, so the sync serializes the simple rule; edits that do not
  name `recurrence` keep the raw rule. A user cannot edit the raw rule itself. The reverse: a provider rule written
  onto an Event that holds `recurrence` (a pass, or the merge of a push) clears `recurrence` and its `recurrenceEnd`
  in the same write, which the recurrence hook admits only for the calendar sync.

### Next occurrence date

- `nextOccurrenceDate` is a locked system property of Events, computed by `computeNextOccurrenceDate`
  (`calendar/nextOccurrenceDate.ts`, 366-day lookahead through the timeline expansion).
- Three writers, all through the choke point: the pre-write transform `calendar/nextOccurrenceDateTransform.ts` (create
  and updates naming `date`, `endDate`, `recurrence`, `recurrenceEnd`, `exceptionDates`); `refreshSeriesNextOccurrenceDate`
  (`calendar/nextOccurrenceSeriesHooks.ts`: an occurrence moved, trashed or restored recomputes its series, and so does
  a series split for the new series and a kept old one, series row locked first); the daily heartbeat
  `calendar.refreshNextOccurrence` (`calendar/nextOccurrenceRefreshAction.ts`, batches of 200, stale values only).

### Calendar timeline

- `readCalendarTimeline` (`calendar/timelineRead.ts`) is the only assembler of a calendar range; consumers (the route
  `GET /api/calendar/timeline`, the agent tool) call it and never query Events or Tasks for a range themselves.
- Sources are declared in `CALENDAR_TIMELINE_SOURCES` (`calendar/timelineSources.ts`); a new entry kind is a new
  source. The merge concatenates and sorts once. Sources read in a row-count-independent number of statements.
- A stored row with an unreadable date/time is skipped and logged with id and property name only (never the value).
- The server does not filter hidden calendars, returns multi-day Events once, reports an Event without a calendar edge
  with the default calendar id, and caches nothing. The route bounds the range to 93 days.
- Entry kinds:
  - stored Events/Tasks (`CalendarTimelineItem`);
  - Event series (a `recurrence` rule or a raw `recurrenceRule`) expanded by `expandEventOccurrences`
    (`calendar/eventOccurrences.ts`): virtual entries (`readOnly: true`, `overridden: false`) for rule dates without
    an item, real items (`overridden: true`) placed by their own dates, trashed items give nothing; at most 100
    entries per series, unless the caller sets `maxEntriesPerSeries`, as the space calendar feed does (a series that
    reaches a set limit is logged by its id);
  - derived entries (birthdays, holidays) with a non-item id and `readOnly: true`;
  - sleep nights: id `sleep:<night>`, `readOnly: false` (edited through the sleep module, never `/api/items`);
  - subscribed events: stored rows of `subscribedEvents`, `readOnly: true`, told apart by `databaseId`.
- A stored Event of a read-only account calendar is `readOnly: true`; one of a writable account calendar is not.
- Every Event and Task entry carries the inputs of its reminder (`reminderInputs`, `calendar/timelineRead.ts`): an
  Event its `alertMinutes` and `travelMinutes`, `notifications: false` and `alarm: false`, a Task `notifications`,
  `alarm` (its reminder rings as a system alarm on the phone) and `null` minutes; a
  virtual occurrence takes its series' values, and a subscribed event has none. An Event whose `cancelled` is set has
  `null` for both minutes, whatever is stored. The mobile apps plan their local reminders from these values and not from
  the `status`. In a space they are the requesting member's, on the entries of that member's day.
- In a space the timeline and the agenda, which keeps what the timeline keeps, are the requesting member's own day:
  - Every stored row is read with the member's personal values projected onto it (`projectPersonalValues`), so the
    `alertMinutes` and `travelMinutes` of an Event entry and the `notifications` and `alarm` of a Task entry are the
    member's own, else the property's default. A series' template holds no personal value in a space, so a virtual
    Task occurrence takes them from the member's values of its series' Task (`task_recurrence.item_id`).
  - `applyMemberDay` (`calendar/timelineMemberDay.ts`) runs once after the sources. A Task entry (a Task, its traces
    and its occurrences, a virtual occurrence following its series' Task) is kept when the member's
    `timelineVisibility` of the Task is `shown`, or is empty and the Task's `assignees` contain the member or are
    empty. A Task that is not kept has no timeline entry, so a client that plans reminders from the timeline plans none
    for it. An Event
    entry is dropped when the member's value is `hidden`: an occurrence item's own value, else its series' value; a
    virtual occurrence has the value of its series. Hidden calendars stay a display preference that the clients apply.
  - A personal tenant's timeline and agenda are not filtered, and its reminder values are the stored ones.
- A companion Event (one with `subscribedEventKey`, see *Event pages*) is never a timeline entry: the subscribed
  event it is the page of is.
- `attachTaskInEventState` (`calendar/timelineTaskInEvent.ts`) runs once after the sources, batched, at the context's
  single instant `at`, using `taskStateInEvent` via `readEventsTasks` — the same function as the Event tasks route.
  The Tasks source places a task on `taskDisplayDay` and omits tasks still hidden in an Event or completed in one.
  A `wontDo` task is a closed task like a done one: its `completedOn` is the day it was given up, it is displayed on that
  day and not after it, and its traces before it have the outcome `wontDoOn`; the clients draw it with a cross. In an
  Event it is closed through the same `completedInEvent` edge as a done task, and its row there has `skipped: true`.
- `includeSleep: false` makes the sleep source read nothing. The agent timeline tool
  (`calendar/calendarTimelineTool.ts`) passes `true` only when the run's project holds read access on all three sleep
  databases (`assertSleepAccess`, decision rows `FOR SHARE`); a human `/mcp` session never does. An answer containing a
  sleep entry is marked `sensitive: true`.

### Space calendar feed

- A member of a space follows the space's events as a read-only iCalendar feed through a link of their own, one per
  member and space, viewers included. `GET /api/calendar/feed-link` reports `{ active, createdAt }`,
  `POST /api/calendar/feed-link` replaces the member's link and answers `{ path, createdAt }` (the only answer that
  carries the token) and `DELETE /api/calendar/feed-link` revokes it (204, also without a link). The routes are served
  in the space form only (`read`); in the personal form the handler answers 404.
- `GET /api/calendar/feeds/<token>` answers `text/calendar; charset=utf-8` with no session
  (`createCalendarFeedRequestListener`). `serveSpaceCalendarFeed` (`calendar/spaceCalendarFeed.ts`) looks the token's
  hash up in `space_calendar_feeds`, requires that the member's own account is `active` (`findCalendarFeedOwner`) and
  their `active` membership of an `active` space, and reads in
  `runInSpace` as that member, so the feed is the member's own day: `readCalendarTimeline` from 30 days before to 365
  days after the space's today, without sleep, keeping the Event entries. Tasks, birthdays and holidays are never
  written, and neither is an alarm, an attendee, an organizer or a personal value.
- The feed holds every occurrence of an Event series in its window. The timeline's 100 entries per series do not apply to
  it; its own bound of 1000 guards against stored nonsense. A subscribed series keeps the timeline's cut.
- One `VEVENT` per Event entry (`renderCalendarFeed`, `calendar/spaceCalendarFeedIcs.ts`, which escapes and folds as
  `icalendarWriter.ts` does). `UID` is the Event's `icalUid`, else its item id with `@alldots`; an occurrence of a
  series carries the series Event's `UID` and a `RECURRENCE-ID` of the start the rule gave it (its `occurrenceDate` at
  the series' own time and zone). `DTSTART` and `DTEND` are UTC instants, or dates for an all-day Event (`DTEND` the day
  after its last day); `DTSTAMP` is the entry's `updatedAt`; `STATUS:CANCELLED` is written for an entry whose `status`
  is `cancelled`, which an Event entry carries when its `cancelled` property is set (an Event of a calendar binding the
  provider deleted, see *Calendar bindings*); a cancelled occurrence of a series is a trashed item or a day of the
  series' `exceptionDates`, absent from the timeline and so from the feed.
- The feed's token is in the URL path and lives until it is replaced or revoked, or the member's membership ends. While
  the member's account is not `active` it answers 404; its row stays, so it works again after a reactivation
  (see *Secret links* in `tenancy-and-security.md`).

### Calendar bindings

- `POST /api/events/:id/attach-to-space` (personal form only) moves an Event of the member's internet account calendar
  into a space they write in: body `{ spaceId, projectId, privateDetails }`, answer `{ spaceId, eventId }`. `:id` is an
  Event, or an occurrence or exception id of a series, which attaches the whole series. The user is the session's; the
  space must be one where they are an `active` `owner` or `editor` (404 for a non-member, `403 space_read_only` for a
  viewer). The Event and each live occurrence item of its series must have an `event_remote_state` in one calendar of
  `kind` `account` that is not `readOnly`, no `Invitations.event` edge, no `transcript`, `actionItems`, `hostedTasks`,
  `completedTasks` or `files` edge, no guest invited by e-mail and no content on its page; otherwise the answer is
  `409 event_not_attachable` with
  `details.reason` `notAccountCalendar`, `readOnlyCalendar`, `invitation` or `linkedContent`. A guest counts as invited
  by e-mail while the `people` edge has an `invitation` that is not `declined`, sent or not (`linkedContent`).
  A later change of the time or place is mailed to a guest whose invitation was sent, and one that is still to be sent
  carries the Event as it is then; a space Event mails neither. An occurrence item without
  a remote state is no reason to refuse while it is a plain day (`readSeriesDays`, `calendar/seriesDays.ts`), as one
  that was only opened or that the provider set back to its series is: it is in the series' calendar, has no push that
  is `pending`, `conflict` or `failed`, its `date` is its `occurrenceDate`, and its `name`, `type`, `place`, `url`,
  `description`, `timeFrom`, `timeTo`, `timeZone`, length in days, `alertMinutes` and `travelMinutes` are the series'.
  It goes with the series: the space gets no item for it, and the personal one is removed with the others. Any other one
  is `notAccountCalendar`. A plain day with an edge of its own is `linkedContent` (`hasLinkedContent`), so that the edge
  is not lost with it: one the series does not have, on any relation and from either side, as another project, company
  or person, the same person in another role or with an invitation to that day, whatever its status, or the link of a
  Journal page to that day. The edges to its calendar and to
  an invitation are judged as above. The `project` and `company` edges and the Journal links of the series and
  its exceptions, and their `people` edges other than those of guests invited by e-mail (above), are no reason to refuse
  and stay behind. A meeting the account only
  attends is an `invitation` too, answered or not and with or without an Invitations item: the master's snapshot makes
  the account an attendee of an event someone else organizes, by the rule that gives a paired copy the role `attendee`
  (`copyRoleOf`, `calendar/sync/syncedInvitations.ts`). `alreadyInSpace` is below. While a `calendarAttendeesChange` job
  of the Event waits, is being retried or runs, the answer is `409 conflict`, after every other refusal: that job finds
  its guests' Event by the personal item. A page has content
  (`docs/pageContent.ts`) when it holds a block other than an empty text one, or an inline database (a trashed one
  included, because the removal would delete it or be refused) or a live subpage hangs under the item (one trashed
  earlier does not count, because it stays in the trash); a page that was opened and left empty has none. `projectId` is
  `null` or a live Projects item of the space (`400 validation_failed`, `field: projectId`).
- An attempt of the attach is three steps, one scope at a time: it reads the space Event an earlier attempt left, then,
  in the member's personal tenant, looks for the bound state and reads and checks the plan; creates or refreshes the
  space Events, their `project` edge and the binding in the space as the member; then, in the personal tenant, moves the
  remote states and removes the personal Events. The space Events carry the shared content
  (the properties the sync stores, `recurrence` and `recurrenceEnd`, and for an exception `seriesId` and
  `recurrenceId`), `icalUid` and `icalSequence` from the provider's snapshot, and the member's own `alertMinutes` and
  `travelMinutes` as personal values. With `privateDetails`, `description` and `url` are not copied and become the
  member's `privateNote` instead. A timed Event without a `timeZone` gets the one it is wall clock in: its snapshot's,
  for an exception else its series', else that of the member's personal tenant. Its values are not converted, so the
  rule, `exceptionDates` and `recurrenceId` hold across a change of the clocks. An all-day Event without a zone stays
  without one. The `exceptionDates` of the space series also name the starts of the personal series' trashed occurrence
  items, which are not copied, as the purge lists them (the regular occurrence at the series' own time, else exactly the
  start the item names); a plain day is not among them.
- **A UID is attached once per space.** The space step first takes the transaction advisory lock
  `space-event-uid:<space id>:<UID>`, before the bindings and any item, and looks for another live, not cancelled
  series master or single Event with the UID. When there is one, or when another member's calendar became the source of
  the Event an earlier attempt left, it writes nothing and the answer is `409 event_not_attachable` with the reason
  `alreadyInSpace`; `calendarSpaceEventPairing` is queued with the caller's `{ userId }`, so the job binds their copy to
  that Event (a failure to queue it is logged and does not replace the refusal).
- **Who finishes or undoes an attach.** The space Events are created under the idempotency key
  `calendarBinding:<personal Event id>`, so whoever goes on after a failure between the scopes finds them. The member's
  request does, and the pairing job for `{ eventId }` does before it pairs anyone, when the Event's active
  `sourceOfTruth` binding has no `bound_event_remote_state` in its member's tenant (`settleSpaceEventAttach`).
  - The bound state is the only mark of a finished move. An attempt that finds it is done: the attach succeeded,
    whoever finished it. The move writes it with the binding held `FOR SHARE`, and only while that binding is the member's
    active source, so a space transaction that holds the binding `FOR UPDATE` and finds no bound state (a short read in a
    transaction of its own in the member's tenant) knows that no move is done and none can end before it does.
  - The personal transaction share-locks the calendar, locks the Events `FOR UPDATE` (`lockEventsForRemoval`) and then
    takes the binding. A link to one of them or a first page text that is not committed by then waits for the end of the
    transaction, and one of the two fails: the row is gone, or Postgres reports a deadlock. It moves nothing when
    an Event's version, provider snapshot or calendar, the live exceptions or plain days of the series or the version of
    one, its cancelled days, or the binding's choice of private details differs from what the attempt read, or when one
    of the items has linked content, a plain day an edge of its own or the Event a change of its guests on its way by
    then: an item is not removed unless it is as the
    plan read it. The attach then starts
    over with a new plan, with at most three attempts in all.
  - A repeated space transaction holds the Event's bindings (its source rows, ended ones included, then the
    active ones in id order), looks for the bound state again, and locks the items, a series before its occurrences. It
    starts over when the move is done by then or an item is not at the version the attempt read, so it never overwrites a
    change made after the attach was finished. It refreshes the content and gives the member's own values those the
    personal Events have, ends the member's source binding of another
    calendar when the event was moved in between and makes one for the new calendar, and trashes the occurrence item of an
    exception the series no longer has. The item of an exception that is a plain day by then is set back to the space
    series instead, with the member's own values of the personal series, as the trash would cancel the day. A cancelled
    Event is trashed, without `description` and `url` when the attach is private, and a new one made under its key.
  - The choice of the member's own request applies until one of its space transactions has committed: it gives the
    member's own `sourceOfTruth` binding, and no other member's, the request's `private_details`
    (`setBindingPrivateDetails`) before the content is refreshed, the order in which a sync takes its binding and the
    item. Its later attempts and the
    job take the choice the binding has. A repeat that makes the details private also clears `description` and `url` of
    the live occurrence items of the series that it does not write.
  - An edit whose personal push was still waiting goes on as a bound push: the purge deletes the waiting push, so after
    the move a space transaction records one for the space Event, while the member's binding is still the active source.
    So does a cancelled day that the snapshot of the series does not name, whatever became of the personal push of its
    cancellation: the bound push of the series sends it.
  - When the new plan is refused, for a change of the guests on its way too, or the request used its attempts, the
    attach is undone in one space transaction that
    holds the bindings and finds no bound state: every active binding of the Event ends and the Event is trashed with its
    occurrence items, not purged, for another member may have written into it. A private request first clears
    `description` and `url`. The answer is the refusal, or `409 conflict`; the queue retries the job instead.
  - When the personal Event has no row left, live or trashed, the move had finished and its state was deleted since, or
    another space took the Event: the space Event stays, only its `sourceOfTruth` binding ends, and a late takeover may
    follow. A request answers 404.
  - A binding that ended meanwhile, because the member left or became a viewer, leaves nothing to finish: the Event stays
    as after any such ending.
- The move: each remote state leaves `event_remote_state` for `bound_event_remote_state` (`remote_id`, `remote_href`,
  `etag` and `base_snapshot` as in `event_remote_state`, keyed by `(calendar_item_id, remote_id)` instead of the Event,
  plus `space_tenant_id` and `space_event_id`; a tenant table). What a trash of a day in the space keeps of the member's
  exception is not on the state: it is in `bound_event_kept_days`, a tenant table of the member with one row per space,
  series Event and original day (*Writing a bound Event through*), which stays when the series moves to another calendar
  or account of the member, gets new ids, loses its state, or is cancelled and comes back. A state whose `space_tenant_id` is the
  member's own tenant names no space Event of its own, only that of its series, and each pass offers it to the series
  again. It is of an exception whose series is bound anew while the exception's own change has not been applied
  (`bindEventRemoteStates`, `pairOne`), or of one the space does not have as the member does (*A day that is held
  back*). An exception held back has the mark `heldBack` in the `base_snapshot` of its state. One that no pass has
  settled with the copy as the source has the base of the day there (`dayBase`, *A day that is held back*), a new one that a
  pass stored before it offered it to the space also the mark `unoffered`, and one with which a push restored a day has the mark
  `sentRestore` (*Writing a bound Event through*). None of them is a part of the provider's version: whatever compares
  or restores a snapshot leaves them out. Beside the snapshot each state has a nonce of 32 random bytes (`sync_nonce`),
  the key of what the space records of a version (*The binding's sync*, the record of a version).
  In the same transaction, which takes the tenant's trash purge lock before any row, as a purge does, and locks a
  series before its occurrence items, as a sync pass does, the personal Event is deleted
  and purged at once, exceptions and plain days before their series and all of them trashed before the first is purged,
  so the trash holds nothing to restore and no purge puts a day on the series that goes too. The page goes with the
  item, so between the delete and the purge of each item its page is checked again (`removePersonalItems`), with the
  item held `FOR UPDATE` and the document's stored rows locked: a first page write, a later one and a new inline
  database (`createDatabase` holds its parent item `FOR KEY SHARE`) either committed before and roll the transaction
  back with a `409`, or wait and fail because the item is gone. The sync does not write a personal Event for a remote
  event that has a bound state, on an incremental or a full pass; it applies the remote event to the space Event instead
  (below). A change of the space Event goes back to the provider only through *Writing a bound Event through* below.
- Every write of the attach is the system writer `CALENDAR_BINDING_WRITER` (`systemProcess: "calendarBinding"`). Like
  the sync writer it records no push, may write the provider-owned fields (`timeZone`, `recurrenceRule`,
  `exceptionDates`, `recurrenceId`) and keeps the supplied `icalUid` and `icalSequence` on create (the calendar sync
  keeps them too when it supplies them, as it does for a new exception of a bound series; a personal Event gets a
  generated UID). The removal of the personal Events queues no `CANCEL` for their guests either (*Event participants
  and invitations*).
- `space_event_bindings` (global) holds a row per member's calendar copy that follows a space Event (the series master
  for a series): `id`, the member (`user_id`), their calendar (`calendar_item_id`, an item of their personal tenant,
  with no key), `role`, `writable` (the calendar is not read-only), `private_details`, `merged` (the binding was
  made for a copy with another UID, by an accepted merge proposal or by the sync for the new copy of a `sourceOfTruth`
  that has one; it does not change while the binding lives, also when an
  event with the Event's UID takes the place of that copy, *Pairing at the sync*), `state` `active` or `ended`. An Event may have several bindings; at most one active binding exists per
  Event, member and calendar, and at most one active `sourceOfTruth` per Event. The attach makes a
  `sourceOfTruth` binding; the move of a shared project makes a `sourceOfTruth` one, or a `mirror` when the account
  only attends or the calendar is read-only. Only a `sourceOfTruth` is written to the provider (*Writing a bound Event
  through*).
  A `mirror` is a member's copy the Event takes values from and writes nothing to but that member's answer; an Event has at most one active
  binding of the two roles together. The guard of an open Event, the push and the binding's switch ask for the
  `sourceOfTruth` (`getSourceOfTruthBinding`), so they never find a `mirror`, and the database refuses a
  `bound_event_push_state` row of one. **The source binding** is the
  `sourceOfTruth` or the `mirror`: where a rule here or below reads whose copy is or was the Event's source (which
  Events are paired, the takeover, the successor, the locks of the source rows, the cancellation and its return) it
  means either, and a rule about writing to a provider means the `sourceOfTruth` alone. What reads the Event's source
  (the sync that applies changes, the pairing, the
  takeover, `GET .../bindings` and the guard of a locked Event, for whether there is one to hand over or to leave the
  trash to the space's owner) asks `getEventSource`, which finds either. The **answering binding** of a member is their
  oldest active `attendee` binding of the Event, else their `mirror`, else, of a locked Event,
  their `observer`; the member of the
  `sourceOfTruth` has none and answers in their own calendar (`getActiveAnsweringBinding`).
  - **What the calendar decides** (`event_calendar_facts`, `calendar/eventCalendarFactsStore.ts`). An Event without a
    row is open. `lock` is `organizedByOthers` when the source's account is only an attendee, else `readOnlyCalendar`
    for a read-only calendar, else `guestsInvited` with a guest besides the account. The move and the sync of the source
    are its writers, and for a meeting reached by mail so are the job of its guests and the erasure of an account;
    a sync that finds the first guest, or the last one gone, changes the lock in the transaction that
    applies the change. A series has one lock, the strongest its master or any day of its own in that calendar gives, so a
    guest of one day alone locks it until that day has none. A lock outlives its source: `organizedByOthers` stays, `readOnlyCalendar` gives way only to
    `organizedByOthers`, and `guestsInvited` is lifted when the sync of a `sourceOfTruth` finds the last guest gone; a
    `mirror` replaces it only by `organizedByOthers`.
    The facts go with the sharing.
    **The organizer's own calendar.** The addresses of a member's calendar (the account's, and the calendar's own id
    at the provider) are in `member_calendar_addresses`, a tenant table of the space keyed by member and calendar. A
    transaction of the space writes them before or with the binding of a copy, and the space deletes them after the
    member leaves. They are read for an active binding only, and a calendar without them is nobody's
    own. The end of a membership queues the pairing job of the member (`{ userId }`), which deletes theirs. A copy lies
    in the organizer's calendar when the organizer the facts name is one of them,
    asked whenever it matters: never the organizer a copy names itself, and never of none.
    A locked Event takes a provider change from its source and from a `writable` `observer` with the Event's UID, for
    `organizedByOthers` and
    `guestsInvited` only one in the organizer's own calendar (`calendar/calendarLockRule.ts`). No other copy writes
    it, whatever `SEQUENCE` it brings: an attendee's copy, or a file of the invitation that somebody imported, can say
    anything. So a change of a meeting others organize reaches the space when the source's calendar has it.
  - **A locked Event** (`boundEventWriteGuard.ts`). Name, date, times, zone, place, description, link, repetition,
    calendar, trash, restore and guests may be changed only by a member with an active binding of their own that is the
    `sourceOfTruth`, or a `writable` `observer` with the Event's UID. For `organizedByOthers` (either one) and for
    `guestsInvited` (the `observer`) only when the copy lies in
    the organizer's own calendar; everybody else gets `403 calendar_event_locked` with `details.reason` the lock. The
    switch opens a locked Event to nobody. A qualifying observer's change makes its binding the `sourceOfTruth` in the
    same transaction, and the former source becomes an `observer`, a `mirror` too, through which its member still
    answers; while a push or a change of guests (*Who changes the guests*) waits, a change that would move the source
    is `409 conflict`. A
    description or link change goes to that member's calendar also while the binding has `private_details`, which
    stays: the push state names what the space wrote (`bound_event_push_state.detail_fields`, per item, so also for a
    day), and only the named one is sent, the other keeps the member's value. A further change through the same binding
    adds its field while the push is not `sent`; after that, or through another binding, the names start anew. Neither
    field comes from that calendar into the space. A trash without an active source is the
    space owner's. An Event whose guests were invited by mail (`invited_by`) is instead changed and trashed by that user
    alone, while an active owner or editor, whatever bindings others have; once their account is erased and `invited_by`
    is empty, the rule above holds again. Everything else of the Event is as any other Event's. `GET /api/events/:id/bindings` answers
    `canChange` and `lock`; space timeline entries and item reads carry `calendarLock`, `null` when the reader may change
    it (*`GET /api/events/:id/bindings`* below). A member with only an answering binding reads the meeting's attendance from their own state and answers it
    through `response`; others read organizer and attendees from the facts and change nothing.
  - **Who changes the guests** (`eventAttendanceRouteHandlers.ts`) of a space Event that no mailbox invited to. Both
    hold: an active `owner` or `editor` has a binding that `getWritersBinding` answers (`ALLOWS_CHANGE_SQL`,
    `sourceOfTruth` first, then the oldest), asked of an Event without a lock too, where it is the `sourceOfTruth` or a
    `writable` `observer` that is not `merged`; and the account of that copy allows it (`attendeeRights`, on the
    member's own snapshot, addresses and calendar). The member's `calendar_write_through` adds nothing, and an
    `attendee` or `mirror` binding, a viewer and everybody without a binding may not. `GET .../attendance` answers
    `canInvite` and `canRemove` by this, each on its own. `POST .../attendance/invitees` reads the account's rights in
    the member's personal tenant before the space's transaction, which locks the membership and the source rows, makes
    the member's binding the `sourceOfTruth` (of an Event without a lock too) and queues
    `calendarBoundAttendeesChange`; it answers 202. A lock whose rule refuses the reader is
    `403 calendar_event_locked`, everything else not allowed `409 conflict`, with nothing handed over or queued.
  - **The job** (`sync/boundAttendeesChangeJob.ts`; a `tenant` task of the space, `api`, queue
    `calendar-bound-attendees:<series or single Event>`, 5 attempts) goes through the account of the member who asked,
    and no other: it goes on only while the Event is live, the membership is an active `owner` or `editor`, the binding
    it was queued through is still the one `getWritersBinding` answers and is the `sourceOfTruth`, and the account's
    rights hold; otherwise the change is given up and logged without addresses. It plans the call in the member's
    personal tenant from `bound_event_remote_state` (none yet, while the source's push creates the Event, is retried),
    and calls, retries and gives up as the job of an Event of a person (*Invitees*). Nothing about guests is stored
    before the pass brings them, which also locks an open Event at its first guest. While such a job waits, is retried
    or runs (`hasWaitingBoundAttendeesChange`), handing the source to another member for a change of theirs is
    `409 conflict` (the source's member goes on changing the Event), and the return of the project is not prepared,
    checked after the source rows are locked. The end of a binding that nobody asks for in the project (a leave, a
    removal, a disconnected account, a copy deleted at the provider) waits for nothing.
  - An `observer` binding is a member's calendar copy of the event; its changes apply to an open space Event only when the
    calendar is `writable`, the UID of the copy (the series master's for an exception) is the `icalUid` of the space
    Event's master and the source's member lets others change the Event (*What each binding applies*). A read-only copy
    may be the space's own feed that the member subscribed to: it has the Event's UID,
    but arrives late and in UTC, and would revert newer changes. A copy with another UID, whose binding
    is `merged`, is another event: its changes write nothing to the space, until a handover makes its binding the
    `sourceOfTruth`, whose changes apply whatever the UID, but for the description and the link, which stay private. An
    `attendee` binding is a copy of an event someone else organizes (the account is an attendee). Every pairing makes its
    binding with `private_details` true, whatever the source's is: only the member who attached the Event was asked, and
    only about the event they attached. So only a binding that
    was made a source (`sourceOfTruth` or `mirror`) and is not `merged`, of that member or of the owner whose shared
    project brought the Event, has `false`, and keeps it when another takes the source; so the description and link of another member's
    copy and of a merged one stay out of the space.
  - **A successor of a locked Event** is, in order: a `writable` `observer` that may change it, as `sourceOfTruth`; any
    other `observer`; an `attendee`, the last two as `mirror`. So an invitation never becomes a
    `sourceOfTruth`, nor does an imported file outside the organizer's calendar under `organizedByOthers` or
    `guestsInvited`; under `readOnlyCalendar` a writable imported copy that is not `merged` may. A later takeover chooses the same way, and a qualifying
    observer paired later replaces a `mirror`.
    The Event keeps its description and link. With nobody left it stays, locked. A copy its
    calendar deleted while nobody else has one marks the Event cancelled with everything in it. Known limits: a `mirror`
    is believed like any source; a calendar whose provider names no address as its id is the organizer's own only for an
    account that has the organizer's address; an account is believed about its address.
  - Endings: leaving, removal or an account's deletion end all of the member's active bindings in the space in the
    transaction that ends the membership; a change of role to `viewer` ends only their source bindings (`sourceOfTruth` and `mirror`), so
    their `observer` and `attendee` bindings stay and write no content; an ownership transfer leaves all of them. The
    purge of a space deletes its rows; the erasure of a deleted account keeps them, ended, with `user_id` null.
  - **Handover** (`endBindingsWithHandover`, `calendarBindingStore.ts`). When a source binding (`sourceOfTruth`, `mirror`) ends any way
    other than the cancellation of its Event or the settled push of its trash (a leave, a removal, an account's
    deletion, a change of role to `viewer`, the loss of the account or calendar, the erasure of a purged account, a
    deletion that cancelled nothing because the member has another copy, *A deletion that is held*), the
    Event's oldest (`created_at`) active
    `observer` binding that is `writable` and whose member holds an `active` `owner` or `editor` membership becomes its
    `sourceOfTruth`; an `attendee` binding never does (for a locked Event see *A successor of a locked Event*). A
    successor of the same member that is not `merged` takes the
    ended binding's `private_details`; a `merged` one and another member's keep them true. The description and link the
    space has stay there in every case. With no such binding the Event has none until one qualifies (below): it stays a space Event and nothing is written to a
    provider for it. An ending through `endBindingsWithHandover` runs in the transaction of the change that causes it, whatever
    its scope, and queues the pairing job of the Event (`{ eventId }`) with it; the successor is chosen only in the
    space's scope, by that job or a later takeover, so the Event has no source until then. A deletion the sync sees
    (`endEventSource`) chooses the successor in its own space transaction. A
    member's sync pass sets `writable` on the member's active bindings of each calendar it lists to match that
    calendar's `readOnly`, for the rows that differ, so a calendar that became read-only at the provider is not
    chosen. After a handover the binding's sync, the write guard (with
    the new member's `calendar_write_through`) and a deletion seen through the binding use the new source binding, and
    the push writes through it only when it is the `sourceOfTruth`; the new member is not notified. A change whose push
    was still waiting is not theirs: it is
    dropped (*Writing a bound Event through*). Trashing the bound Event is no handover: it ends every binding of the
    Event, once its push is settled.
  - **A move between the source member's own calendars** (`moveSourceToOwnCopy`, `calendarBindingStore.ts`). A member
    who moves the event to another calendar of theirs deletes one copy and adds another, which the pass pairs before it
    applies the deletion. When the deletion of a series master or single Event is seen through the source
    binding and the same member holds another active, `writable` `observer` binding of the Event (of a locked Event one
    they may
    change it through: not `merged`, and unless the lock is `readOnlyCalendar` in the organizer's own calendar; of an
    open one a merged copy included), only the deleted copy's binding ends, and the oldest such binding becomes the
    `sourceOfTruth`, with
    `private_details` true when it is `merged` and the ended one's otherwise. The other members' bindings stay. Another
    member's `observer` is never chosen, as that would hide a cancellation. With no such binding the deletion is held
    until the member's other calendars were read (*A deletion that is held*). A member can be the source of several
    Events that the UID of a copy they move stands for, as the Event's own or as that of the source's copy: the new copy
    goes first to the one whose source's copy is gone (*Pairing at the sync*), and one that gets no copy only loses its
    source.
    - The transaction of the space that moves the source also carries over what changed meanwhile (`carryOverMove`,
      `calendar/sync/boundEventMove.ts`), for a copy with the Event's UID or with that of the deleted
      copy; a merged copy with neither brings nothing, and the changes that waited are dropped. It reads the member's
      states of the two copies in a transaction of their own tenant, which waits for no lock. Every change that waited
      for its push under the ended binding, a
      trashed day's included, is recorded again under the new one and its push queued. In the trash nothing is written
      into the Event, whose push ends the bindings. What the new copy has otherwise than it is compared with (below) is
      left to a merge against that, as a refused value is, so the push of an Event that is restored before then merges
      it.
    - What the member changed is what the new copy differs in from the fields the old one had when the two were paired,
      together with what a sync of the new copy has brought into the space since (*Pairing at the sync*). It counts only
      when a sync paired the new copy while the old one was the source, and the old one, a series with all its
      exceptions, still has the version it had then; otherwise the copies lived side by side and the space keeps its
      values of the series. Of a day the member changed in the new copy it does not: its state has the base of the day,
      and the next pass of that copy settles it (*A day that is held back*). The member's transaction removes the bases
      of the days that the move compared, so that no pass takes what the comparison left out. A day it skipped, because
      its item is in the trash or the new copy's exception has none yet, keeps its base. A
      field the member changed is written to the space Event unless the space has another value of it than at the
      pairing. Of a day, one in which the item has what the space's series gives it counts as not changed there, unless a
      person wrote it last (*A day that is held back*). While a change of the item waits for its push the two are merged
      instead as in a conflict, the provider winning a field both changed, with one `calendar_change_overwritten`. An
      intent names no fields and its push sends the item as the space has it, so every field the space has another value
      of waits with it, also one that another member's sync wrote. The schedule is one field, and
      `exceptionDates` merge as in *Write-back*: regular entries by day, others by their start. Of the series
      or single Event, a title, place, time, rule or shared detail that the
      new copy has otherwise than what it was paired with, and the space otherwise than the new copy, stays the space's,
      and the next push writes it over the member's: the transaction that deletes the state of the old copy tells the
      member with one `calendar_change_overwritten`, also when nothing of the copies is compared. When a run stops before
      that, the record of the new copy says that the message is due. A copy that differed when it was paired, or whose pairing
      kept nothing to compare with, is told too, since nothing says since when. With `private_details` the new copy's description and link stay out of the space.
    - The exceptions both copies have, matched by the day they stand for, are compared in the same way. One that only
      the new copy has is a new exception of the source. The item of one that only the old copy had goes back to its
      series, or is `cancelled` when the new copy's series or the space's lacks the day, and a change of it that waited is
      told as lost; one outside the window of the pass that paired the copies stays as it is.
    - Values an Event rule refuses are not written, and the item keeps its own. The space's transaction rolls back, the
      member's tenant leaves the new copy's version to a merge (`leaveVersionToMerge`), and the move is made again
      (`applyBoundChangeWithMove`). So the push of the item's waiting or next change reads the provider first and
      merges, wherever a run stopped, and does not overwrite the refused values.
    - The limits: a copy that lived side by side brings nothing into an Event in the trash, and nobody is told. Nor when
      no pass had read the calendar that the member moved an Event in the trash to, and it is restored before its push
      ran: the space keeps its values, since nothing records what came with the move. With two
      other copies of the member the oldest becomes the source, and what differs in the other one
      is not carried over, also when the oldest is deleted next, but for a changed day, which a pass settles once that
      copy is the source.
  - **A deletion that is held** (`calendar/sync/heldDeletions.ts`, `heldDeletionStore.ts`, `boundEventCancellation.ts`).
    The deletion of a series master or single Event seen through the source binding cancels the Event for
    everybody, so it is not taken for a cancellation while the member may have moved the event: when the pass can
    neither replace the copy (`replaceMaster`) nor make another copy of the member's the source, or that copy has a
    change its own pass did not finish, it writes nothing in the space, and the binding stays the source. The member's
    state of the copy is marked with the time (`goneSince` in its `base_snapshot`), and a new mark queues a pass of the
    account and of every other one of the member's that is waited for.
    - The accounts waited for have Calendars on and the consent, and do not wait for a new sign-in or grant. Every pass
      of theirs that ends or fails stores from when on it read the calendars
      (`calendar_account_sync_state.last_pass_read_since`), and the first one of each account after the mark queues the
      account that holds the deletion. A push writes no such time.
    - A provider tells a deletion once, so each pass of the account takes the marked states up again before it reads the
      exceptions of any series (`resolveHeldDeletions`): it asks for the event unless the fetch lists or deletes it, by
      the rules of the events a full fetch did not list (*Adapters*) and at most 100 of a calendar beside those, also
      when the state's binding ended. An event that is there ends the mark when the pass began to read after it, and the
      calendar is fetched in full again, as the changes of the series and its days were left out meanwhile. One that is
      gone is a deletion of this pass again, so the event that replaces it, or a copy bound to the Event by now, takes
      over with what the member changed. An event that was not read stays held: the pass applies nothing of it and its
      exceptions, and one whose binding ended becomes no personal Event. When the fetch listed it, as when a push found
      it gone meanwhile, the calendar's cursor stays, so that the next pass is told its new address too. A new copy in
      the same calendar is then left to the next pass too, for which the calendar's cursor stays, since only a pass that
      finds the old one gone can give it the binding.
    - The pass that finds the event gone once every such account was read since the mark decides (`decideDeletion`),
      after it read the member's states in a transaction of their tenant. When the member has another copy with the UID
      of the Event or of the deleted copy, in a synced calendar they can write to, that is no invitation and not held
      itself, they did not cancel: only the source's binding ends, with its handover, and the same transaction queues
      the pushes that waited under it, which settle as for an Event that lost its source, and the pairing job of the
      Event. That copy is a personal Event, one the pass is about to store as such, or a copy of another space Event.
      Without one the Event is cancelled (*The binding's sync*).
    - While it is held, every push of the Event and its days waits (*Writing a bound Event through*); only the trash of
      the whole Event is sent, and ends the bindings and the mark. A pass that ends the binding for another reason
      leaves the marked state: the pass that finds the event gone drops it, one that finds it there gives it back to the
      member.
    - The limits. A read-only copy or an invitation does not say that the member moved the event, and the space's own
      feed is such a copy, so with nothing else left the Event is cancelled. An account that fails its pass when the
      others were read, or gets the event later, does not keep the Event from being cancelled; it comes back when that
      account is read (*The return of a cancelled Event*). An account that waits for a sign-in holds the deletions of
      its own calendars until then, and an event that `getEvent` cannot answer stays held for as long. When the account
      is removed right after the move, another member's copy takes over without what changed. When the copy that spoke
      against the cancellation is deleted later, the Event stands with another source or none.
  - **The return of a cancelled Event** (`calendar/sync/boundEventReturn.ts`). The cancellation stores on the binding it
    ends as the source (`cancellation`) the UID of the deleted copy and the ids of the items that were `cancelled`
    before. No route answers it, and the detachment of an erased user clears it. When a pass pairs a copy of the
    same member that has the Event's UID or the stored one, is in a calendar they can write to and is no invitation, the
    member being an `owner` or `editor`, the Event comes back, whether that copy is the deleted one or another. It must
    be live, cancelled or without an active source, its latest source binding the one with the record, and no
    other live, not cancelled Event of the space may have one of the UIDs.
    - One transaction of the space takes the cancellation back. It holds the membership `FOR SHARE`, the advisory lock
      of each UID that an attach takes, the Event's source rows `FOR UPDATE`, then the series before its items.
      It clears `cancelled` on the Event and on each item, also one of a day somebody opened since, but for those that
      were `cancelled` before and those of a day that the copy leaves out or that neither its rule nor the space's has.
      It queues the pairing job for the copies of the other members.
    - Then the copy is paired as any is, as an `observer`, `merged` when its UID is not the Event's, and the late
      takeover of the same pass makes it the source, unless another member's copy was first. So the space keeps its
      values, and not a time the member changed while the Event was cancelled. A run that stops in between leaves a live
      Event without a source, which the next pass finds by the record. An Event that was trashed or got another source
      meanwhile does not come back. A copy of another member that was merged with another UID is proposed again instead
      of paired.
  - **Late takeover** (`calendar/calendarSourceTakeover.ts`). A binding that qualifies only after the source ended
    takes over too: when a live, not `cancelled` Event, or one whose trash waits for its push, has an ended source
    binding and no active one, or a `mirror`, the
    oldest `observer` binding that qualifies as above becomes `sourceOfTruth`, with the `private_details` of the latest
    ended one when that is the same member's and the successor is not `merged`, and true otherwise. An Event that was
    never attached gets none. It runs in a transaction of the space at the start of the pairing job of an Event, after
    that job
    handled a member, whether or not it paired a copy (so the retry of a failed run makes it), after the merge
    proposals' job handled a copy it found by its UID (its retry no longer finds one it paired, so a takeover that
    failed is left to the pass below), after an accepted merge proposal, after a member became an `editor` or the owner,
    and at each pass of a member's sync for the Events without an active `sourceOfTruth` binding, attached before or
    not, that their active bindings in the pass's calendars follow, which covers the pairing at the sync, a calendar
    that became writable and a takeover an earlier run failed to make. That pass reads the Events of a space in one
    transaction and opens another only for an Event with a successor, one that ended, or one whose row an open
    transaction is writing, which can be a trash that began before the binding was there. After a request (an accept, a
    role change, an ownership transfer) a failed takeover is logged and left to that pass.
  - **No binding on an ended Event.** A pairing reads the space Event before it locks anything, so it can commit a
    binding after the Event ended. `takeOverSpaceEventSource` therefore ends every active binding of an Event that is `cancelled`, or that
    is trashed or purged with no push of the trash pending; a pending one ends them itself (*Writing a bound Event
    through*). The members' next passes give their copies back, but for one that brings a cancelled Event back (*The
    return of a cancelled Event*). A pass that finds the Event ended after it bound the copy itself leaves the copy to
    the next pass, which looks it up again. An accept the ending overtook has succeeded all the same.
  - **One Event at a time.** An ending and a takeover each hold the Event's source rows,
    ended ones included, `FOR UPDATE` until they commit, so the second of two sees what the first committed. Before it
    changes a row, an ending holds them for every Event with an active binding of the member (or of the lost calendar),
    whatever its role: a change of role to `viewer` ends no `observer` binding, but a takeover may be making one the
    source and is waited for. The successor's membership is therefore read without a lock. The lookup of waiting Events
    holds those rows `FOR SHARE` first, so an ending that is still open is not read as an active source. A takeover
    then holds the Event's item `FOR SHARE`: the bindings come before the item, as in the sync, the write guard and a
    repeated attach. For an Event that ended it holds the active bindings `FOR UPDATE` in id order before the item, as
    the push that settles a trash does, and a cancelled Event's item not at all: the return of a cancelled Event holds
    the source rows too. When the Event ended or was restored between those locks, the transaction changes
    nothing and runs again.
  - `GET /api/events/:id/bindings` (space form, `read`; `:id` is an Event, an occurrence item or a virtual occurrence
    id) answers every binding of the Event (the series master for an occurrence), active and ended, as
    `{ bindings: [{ id, role, state, userId }], privateDetails, writeThrough, canChange, lock }` to any member.
    `privateDetails` is the active source binding's and `writeThrough` (the switch below) the active `sourceOfTruth`
    binding's, both false when there is none; `lock` is the Event's and `canChange` whether the reader may change its
    calendar fields, always false for a viewer; an Event
    without bindings answers an empty list, an unknown Event and the personal form 404.
- **Pairing at the sync** (`calendar/sync/boundEventPairing.ts`, `applyCalendarSync`). A member's sync never creates a
  personal Event for a remote event that is a copy of a space Event of theirs. After the prepare step, with no
  transaction open, the pass looks up the UID (`icalUid`) of each fetched remote master or single Event that has neither
  an `event_remote_state` nor a bound state (an ended state's restored event included) among the live, not cancelled,
  series masters and single Events of each space of `listActiveSpaceMemberships`, one read per space in the member's own
  scope, through the index on `items.properties->>'icalUid'`. Of the Events of several spaces the one whose active
  source binding is the member's wins, then a cancelled one that comes back with a copy of theirs (*The return
  of a cancelled Event*), then one of which the member has another active binding, `observer` or `attendee`, through any
  calendar, then any other; the memberships' order decides within each group (`findSpaceEventsByUid`). Of several
  cancelled ones that come back the first is one that got no other copy of the pass, then one whose ended binding was in
  the copy's calendar, then the one cancelled last (`matchFor`). Before all of them a copy that can be a source goes to
  an Event of the UID whose source is a copy of the member's that this pass deletes or whose deletion is held in any
  account, first to one of the same calendar, and no two copies of a pass to one such Event (`matchFor`). So a copy the
  member moves to another of their calendars follows the Event it followed before, unless its UID also stands for an
  Event the member is the source of, which comes first. An Event whose active source binding is a copy of the member's
  with another UID than the Event's is found by the UID that copy has in its stored snapshot too, whichever calendar or
  account of the member it is in, and comes after the Events with that UID the member is the source of and before the
  cancelled ones and those they only follow. The binding such a match makes is `merged`, and the copy writes nothing to
  the space before it is the source. No Event is found by the UID of a merged copy that only follows it. A match is
  written in one transaction of the member's personal tenant under the account's sync guard, which reads the membership
  `FOR SHARE` and writes nothing when it is no longer `active`: the binding (`attendee` when the account is an attendee
  of an event someone else organizes, `observer` otherwise, whatever the member's role, for the calendar, `writable` the
  calendar's `readOnly` negated, `private_details` true) and the remote event's bound state with its provider snapshot.
  When another calendar of the member is the Event's source of truth, the state of an `observer` copy also keeps in its
  `base_snapshot` (`pairedCopy`, `calendar/sync/boundEventCopy.ts`) what a later move needs: the fields the source's
  copy has, moved on by each value a sync of this copy brings into the space, a hash that names the version of that copy
  with all its exceptions, and the window of the pass. An exception of the copy, also one it gets later, keeps only such
  fields: those of the source's exception of that day (its base while no pass has settled that one), or its own when the
  sync made it an item of the space. One of a day the source's copy has no exception of gets them, from the series'
  record, with the first value a sync of it brings into the space; until then a move compares it with the space's
  series. The record is no part of the provider's version, stays while the copy follows the Event and is left out when
  the copy becomes a personal Event again. No Event or Invitations row is made. Nothing is written to the space Event at
  pairing. An override of a paired series is a new exception (below), also when the space has an item of its day: the
  pairing stores it held back (*A day that is held back*), and the same pass, or the next one when it stops, applies it
  by the rules there. Beside the member's own source it gets no mark, and goes at once with the item the source's
  exception of that day has, unless that one's own state still has the base of the day, or with the item of a day whose
  trash waits for its push to the source's calendar; so does an exception that copy gets later, while the Event's active
  source is another binding of the same member. A copy that became the source, or that is beside another member's source
  or none, is no second copy, whatever its `pairedCopy` says. The source's exception of a trashed day goes with that day
  only while it has the item's content, and is a new occurrence item of the space otherwise. The source's copy is taken
  as the pass leaves it, with the changes the pass has still to apply. A binding has one remote master, so a remote
  event whose UID matches a space Event the member's binding already holds a master state for in that calendar stays a
  personal Event, and of two such events new in one pass one is paired. When the pass itself deletes the bound master or
  single Event of that calendar, a new one with its UID takes over the binding instead (`replaceMaster`), whatever the
  binding's role, the deleted one of the Event the new one was matched with before another with that UID
  (`replacedMaster`): in one transaction under the account's sync guard the states of the new event and its overrides
  replace those of the old series, an override taking the state of the old exception of the same day, with the old
  snapshot's fields as their base. The pass applies the new event and overrides as changes of the bound ones in place of
  the deletion, so the Event is not cancelled, and an exception the new series lacks as a deleted one. The state of such
  an exception stays under the new series, marked `leftBehind`, until a pass or a push has applied the deletion: every
  fetch step adds the marked ones to its deletions, as a provider need not tell a deletion again. A new copy of a source
  with another UID than the Event's that takes the place of a deleted copy with yet another, such as the Event's, keeps
  that one's binding, `merged` or not, with the role a new one would have, and is paired in every other way as in a new
  one, since what it differs in from the deleted copy is no change of it. When a pass of another account made that
  binding the `sourceOfTruth` after the lookup, it stays it, and the new copy counts as a new version of the former
  source's copy as the lookup read it: the same pass applies what it differs in from that one, also on the days that one
  had an exception of, one of the window that the new copy lacks included, and its other exceptions are new ones of the
  source, held back on a day whose trash waits (`sinceSourceCopy`). An event that was stored here when the pass fetched
  the calendar and that no state holds any more when it prepares was deleted by a push since: the pass leaves it out,
  and the calendar is fetched in full again. The lookup runs once, before the batches, so it misses an Event that is
  attached, or a space the member joins, during the pass; the job `calendarMergeProposals` looks the UIDs of the Events
  a batch created up again (*Merge proposals*).
- **Pairing a copy that existed before** (`calendar/sync/spaceEventPairingJob.ts`). The sync sees only remote events that
  changed, so a member's personal Event of the same provider event, which existed before the Event was attached or
  before the member joined, is paired by the tenant task `calendarSpaceEventPairing` (affinity `api`), a job of the
  space. `attachEventToSpace` queues `{ eventId }` in its space transaction, and so do the restore of an Event that has
  or had a source binding, the return of a cancelled Event and a deletion that ends the source's binding only,
  each in its own transaction; `acceptSpaceInvitation` queues `{ userId }` in the transaction that makes the membership
  `active`. The job keys name the space and the Event or user (`calendar-space-event-pairing:<space id>:event:<id>` and
  `...:user:<id>`). `{ eventId }` pairs the Event, which must be live, not cancelled, a series master or single Event
  and have or have had a source binding, for every `active` member, a viewer included, but the one whose
  binding is the active source; when the source ended with none taking its place, the former source member is paired as
  well. `{ userId }` pairs for that member every such Event of the space whose active source binding is another
  member's, and every one whose source binding ended with none taking its place. `{ eventId }` first finishes
  or undoes an attach that a request left between its transactions (above).
  - Each member is handled in sequence, in three transactions: the member's personal tenant plans the pairing; the
    space, entered as the member, records the invitation's answer and the copy's alert and travel time; the personal
    tenant pairs. The plan lists the
    member's `event_remote_state` rows of live account calendars whose `base_snapshot.icalUid` is the Event's `icalUid`
    (series masters and single Events). The pairing transaction takes the tenant's trash purge lock, as
    a purge does before any row, then locks the calendars, then the
    membership `FOR SHARE` (it writes nothing when the member has left), then the Events as the attach does, every series
    before its occurrence items, and reads the plan again: a plan that changed, the version of a plain day included, fails the job,
    which the queue retries. Then, as the
    sync's pairing does, it writes the binding (`attendee` when the account is an attendee of an event someone else
    organizes, else `observer`; `writable` the calendar's `readOnly` negated; `private_details` true), moves the remote
    states to
    `bound_event_remote_state`, deletes and purges the invitation and the personal Events, plain days and exceptions
    first. Nothing is written to the space Event except the member's own values (`response`, `alertMinutes` and
    `travelMinutes`), and, the states having moved and the writer being
    `CALENDAR_BINDING_WRITER`, no push is recorded and no delete reaches the provider. A series pairs with its
    exceptions by `recurrenceId`: each exception's state names the occurrence item of the space series that replaces the
    same start, or is held back when that item has only what its series gives the day (*A day that is held back*); a plain
    day pairs with nothing. A retry, or a second job, finds no copy left, and one after a failure
    between the space and the personal step writes the same `response`, pairs once and leaves the alert and travel time the
    member set, while a value the failed run wrote follows the copy.
  - The `alertMinutes` and `travelMinutes` of the copy become the member's own values in the space, whatever their role,
    in the transaction that writes their `response` (`writeMemberValues`). It locks the space Event and then its live
    occurrence items before it reads the member's values, and gives a value only to an item where the member had none of
    that key or one that a run of this pairing wrote (`member_property_values.copied_from` names one of the copies' personal
    Events; every other write clears it, and no route or export answers it), which then follows the copy, also when the
    value is gone there: the series first, whose value its occurrence items take over (*Event series and occurrences*), then each
    paired exception the value of its own copy, an empty one included. Of two copies, the first with a value counts.
  - A copy stays a personal Event, with its remote state and no binding, when it cannot pair as a whole: the Event or a
    live occurrence item has a `transcript`, `actionItems`, `hostedTasks`, `completedTasks` or `files` edge or content
    on its page, the Event or an exception a guest invited by e-mail, or a plain day an edge of its own (as for the
    attach), the Invitations item linked to the Event has
    content on its page, a live occurrence
    item is neither an exception with a state in the same calendar nor a plain day (as for the attach), or an exception
    has no occurrence item of the same `recurrenceId` in the space series. When the pairing
    transaction finds such content or such an edge that the plan did not, it fails the job like any other changed plan,
    and the retry leaves the copy personal.
  - **Something unsent.** A copy also stays personal, for this job, the merge proposals' job and an accept, in the plan
    and again in the pairing transaction, while the provider has not got something the member sent, which would be lost
    with the personal Event: a push of the Event or of an exception, a trashed one (a cancelled day) included, that is
    `pending`, `conflict` or `failed` (`hasUnsentSeriesPush`), or a `calendarInvitationRespond` job of its invitation, a
    `calendarSendInvitationReply` job of it (the answer by e-mail) or a `calendarAttendeesChange` job of the Event that
    waits, is being retried or runs (a job whose attempts are used up is not on its way). The copy is paired later without a change at the provider: `calendarMergeProposals` with
    `pairsOnly` (`enqueueCalendarCopyLookup`, key `calendar-copy-lookup:<Event id>`) looks the UID up again. It is
    queued in the transaction that settles a push as `sent`, or that removes the push row at the reset of an occurrence
    or with a day the series lost, and, when only a job keeps the copy personal, for a few minutes later, until none
    does. A member who is in no space gets no such job. A copy whose push ended `conflict` or `failed` waits for its
    next change to be sent.
  - **One copy per binding.** In this job, the merge proposals' job and an accept a copy also stays personal when the member has an active binding of the Event, in any role,
    through the copy's calendar, and of two copies with the UID in one calendar only one is paired. Two remote events
    under one binding could not be told apart: the deletion of the second would count as the deletion of the Event. The
    rule holds in the plan and in the pairing transaction, where a binding that another pairing committed meanwhile
    rolls the pairing back; the job's retry then leaves the copy personal. The pairing at the sync keeps the rule by the
    states: a binding without a remote master, as after a restore, takes the event.
  - An Invitations item linked to the paired Event is deleted and purged with it, and its notifications are resolved. An
    answer whose job is on its way keeps the copy personal (above), so the job finds the item it sends the answer of.
    The item's `status` `accepted`, `tentative` or `declined` becomes the member's `response` on the space Event,
    written
    before the personal step by the system writer in a space transaction of the member; `pending`, `acknowledged` and
    `cancelled` write no response.
- **Merge proposals** (`calendar/eventMergeProposals.ts`, `calendar/eventMergeProposalAccept.ts`). A personal Event of an
  account calendar with the same `name` (trimmed, ignoring case), `date` and `timeFrom` (empty for an all-day Event) as a
  live, not cancelled series master or single Event of one of the member's spaces, but another UID, is proposed for a
  merge and never merged on its own. Both have to repeat or neither: a series, with either kind of rule
  (`isEventSeriesRow`), and a single Event do not look alike, since the `date` of a series is only its first day. Two
  series have to take place on the same days (*The days of two series*). The
  member's tenant holds the proposal in `event_merge_proposals` (`state` `open`
  or `dismissed`; one row per personal Event, space and space Event) and a `calendar_merge_proposed` notification
  (category `calendarChanges`, not pushed, payload `{ eventId }`) that the proposal's row id is the source of. A pair
  with a row in either state is not proposed again, so a dismissed pair stays dismissed; the row goes with its personal
  Event.
  - **The days of two series** (`calendar/eventSeriesDays.ts`). An accept removes the member's series as a whole, so two series
    look alike only when they take place on the same days, and on at least one, from one year before today to two years
    after the latest of the first days and today, today being the day in the member's zone. First days more than two years
    apart, one before that window counted as its beginning, are not alike without a comparison. The rules are not compared, for one set of days is written in many ways. The days of a series are those
    of its rule up to its end, without the excluded ones and without those for which an occurrence item is stored, live or
    trashed, and then the own `date` of every live occurrence item that is not `cancelled`; a day on which it takes place
    twice counts twice. Each series' days are taken in its own zone, with the readings of a rule the timeline and the
    materialization use and without the timeline's limit of entries. So a day excluded, cancelled, trashed or moved in one
    series only keeps the two apart, a change of name or time on its day does not, and an end after the window is not
    seen. Days are the ones an occurrence begins on; how many it lasts is not compared, as for two single Events. A rule outside the supported RRULE subset or a zone that cannot be read leaves the days unknown, and such a series,
    like one that is `cancelled`, looks like no other. The days are read only for a pair that agrees in everything else: those of the space series in the
    space as the member, those of the personal one in the transaction that writes the proposal.
  - Two triggers look for a match, each with no transaction open. The transaction of a sync batch that creates Events
    queues the tenant task `calendarMergeProposals` (affinity `api`, `calendar/calendarMergeProposalsJob.ts`) with their
    ids, which the queue retries on failure, so the pass neither makes proposals nor fails with them; the task handles
    the series masters and single Events among them (an exception, and an Event that is trashed, is no candidate). It
    first looks their UIDs up in the member's spaces and pairs a match as the pairing job does, the late takeover
    included; it goes through every space that holds the UID, for a copy one space's Event cannot take may pair with
    another's (`listSpaceEventsInEverySpace`, in the order in which the sync prefers them, *Pairing at the sync*). With `pairsOnly` it ends there: that is the lookup once something the
    member sent may have reached the provider (*Something unsent*). The pairing covers a space Event that was attached,
    or whose space the member joined, while the pass ran,
    when its own pairing job ran before the batch committed the copy. Then it looks for a match of those that are still
    personal. The pairing job, after it paired the copies of a space Event by UID, looks for the member's other personal
    Events of that Event's day. The space is read as the member, one space at a time; the proposal and its notification are written in one transaction of the
    member's tenant that reads the membership `FOR SHARE` and writes nothing for a space the member left, nor for a
    space Event the member already follows through the personal Event's calendar (*One copy per binding*).
  - `GET /api/events/:id/merge-proposals` lists the open proposals of a personal Event with the space's and the space
    Event's current names, read in the space as the member; a proposal whose space the member left, or whose space Event
    is gone or cancelled, or whose space Event the member has come to follow through the personal Event's calendar, is
    left out; one whose Events no longer look alike stays listed. `POST /api/calendar/merge-proposals/:id/accept` pairs
    the personal Event (a series
    as a whole) into the space Event as the pairing job pairs a copy (`pairMember` with the one Event as its source), marks the
    binding `merged`, and deletes the proposal and resolves its notification in the transaction that pairs, so a refused pairing leaves it
    `open`. That delete also decides the race with a concurrent accept or dismiss. The transactions that plan and that
    pair read the proposal again after the personal copy, so it answers 404 when the proposal is not open, whatever
    became of the Event, or the member is no longer active in the space; a personal tenant without calendar databases is
    an unexpected error. It answers 409 `event_not_mergeable` with `details.reason` `spaceEventGone`,
    `linkedContent` (the Event or a live occurrence item has a transcript, task or file edge or content on its page, the
    Event or an exception a guest invited by e-mail, a
    plain day an edge of its own, or its invitation content on its page) or `notPairable` (a live occurrence item that
    is neither an exception with a
    state of the same calendar nor a plain day, an exception without an occurrence item of the space series with its
    `recurrenceId`, an Event
    that is no longer an account calendar's, a calendar through which the member already follows the space Event, two
    Events of which only one repeats, two series on other days or on days that are not known (*The days of two series*), or
    something the member sent that the provider has not got, *Something unsent*). A refusal by the plan changes nothing; one
    by the transaction that pairs alone leaves the member's own values that were stored in the space before it. The days of
    the space series are read once, before the plan, so a later change of it counts as one made after the merge; those of
    the personal series are read by the plan and again by the transaction that pairs, under the locks of the series and its
    live stored days. A merge refused for something unsent is accepted again once it is sent, and one refused for the days once
    they agree again. `POST /api/calendar/merge-proposals/:id/dismiss` marks
    an open proposal `dismissed` and resolves its notification. All three exist in the personal form only.
  - Copies with one UID are one meeting, so they pair (*Pairing a copy that existed before*) also when only one of them
    repeats.
  - A limit: when a member's copy with the Event's UID and another text takes over from their source binding that was
    shared with its details (*Handover*), that copy brings its own description and link
    into the space: with a move that carries over what the copies differ in (*A move between the source member's own
    calendars*), else each once it changes there and both with a day of a series that is first changed there. A change
    made in the space replaces them at the member's provider. The UID says that it is the event the member shared.
  - A merge can keep the details of a copy with the Event's UID private too, although the member shared the Event with its
    details: an event that took the place of a deleted merged one in its calendar (`replaceMaster`) has its binding, which
    stays `merged`; and a copy that takes over from a merged source takes the private details of that one, which no longer
    tells what the member had chosen before. The space keeps the description and link it has, and the copy's go neither
    way.
- **What each binding applies.** The classification of a member's bound states treats a state as live when the tenant's
  user has an `active` binding of its space Event and calendar. A locked Event's changes are taken as *What the calendar
  decides* says, without the switch. For an open Event, the change of a live state runs as below for the
  `sourceOfTruth` binding of an `owner` or `editor`, and for their `observer` binding that is `writable`, whose copy has
  the UID of the space Event's master and whose Event has no active source, a source that is the member's own or a
  source whose member's switch *write members' changes to my calendar* is on (`calendar_write_through`, read with the
  membership `FOR SHARE` in the space transaction, below); every other binding, an `attendee` one and a viewer's
  included, writes no content to the space Event and stores only its state, so a pass does not apply that change later
  either, unless it is held back or its state has the base of the day (*A day that is held back*). An
  observer's change of only the end or only the zone
  brings the whole schedule of the observer's calendar (*The binding's sync*), since a mix of two schedules stands in no calendar.
  While a member's change of the Event waits for its push to the source's calendar, the change of an observer that may
  write is left and the push is queued (*A version the space cannot take now*). The role, `writable` and `private_details` are
  read from the binding row as the space transaction locks it, not as the pass classified it. A remote event whose
  SEQUENCE is lower than the SEQUENCE in the binding's stored snapshot is ignored, so the same change arriving through
  several members' syncs writes the space Event once (a value it already holds is not written again) and a stale one
  writes nothing. A new exception of a bound series pairs with the live occurrence item the space has for its day,
  whoever made it: the one of the same `recurrenceId`, else the one whose `occurrenceDate` or `recurrenceId` names that
  day. The source binding makes that item the provider's exception (below); any other binding leaves it as it is and
  stores a state that names it, or holds the exception back (*A day that is held back*).
  Without such an item only a binding that writes creates one, keeping the provider's `icalUid` and SEQUENCE and, with
  `private_details`, with the description and link of the space's series instead of its own; for any
  other binding the exception is held back. The series row is
  locked first, so two members' syncs, or a sync and a member who opens the occurrence, make one item. A deletion seen
  through the source binding cancels the Event and ends every binding of it (below) once it is decided (of a `mirror`,
  or of a locked Event, only while nobody else has a copy), and
  only the source's binding when the member has another copy they can write to (*A deletion that is held*), unless the
  member moved the event between their own calendars, a new event with its UID takes over the binding (*Pairing at the
  sync*) or the provider set an exception back to its series; one seen through another binding, unless it is taken over
  like that, ends only that binding, for a series master or single Event, and deletes its states; a deleted exception of
  such a binding deletes only its state.
- **A day that is held back.** What a member changes on one day of a copy whose binding writes nothing to the space is no
  change of the space: the space gets no item, notification or push of it, and no route tells another member. While the
  space does not have the day either, the exception is held back: its state names the member's own tenant and the
  space's series, with the mark (*The move*), so it stays known as a version the space does not have.
  - What the state of a following copy's exception names depends on the space's day. The rule is for an exception no
    state joins to an item (a new one), for one that is held back, and for a changed one whose binding may not write or
    whose item is live no more. The day's item is that its state names, for a changed one. The first case that fits
    decides:
    - the series is in the trash: the member's own tenant. A new exception gets no mark; one that is held back in the
      same version, or whose state names an item, has it. Only a changed one of a copy beside the member's own source
      goes on naming an item whose trash waits for its push. For a new and a held one the case is that of the source too;
    - an item in the trash whose trash waits for its push, for a copy beside the member's own source: the trashed item,
      so that the day goes from both calendars;
    - no live item: it is held back. But a binding that may write makes the item of a new exception (above), and that of
      one held back unless the space gave the day up (below). Where the day's item is in the trash, a following copy that
      may write makes none, for a new exception and for a held one in a newer version: its state names the trashed item
      and leaves the version (*A version the space cannot take now*), or stores it as known when it brings nothing;
    - an item with only what its series gives the day (`hasOnlySeriesContent`): it is held back. But a copy with the
      Event's UID beside the member's own source that may write names the item, since a move of the source compares the
      days of the two copies by their items (`carryExceptions`), although the space does not have the day;
    - an item with content of its own, a cancelled one included: that item. The space's version is shared content of the
      day and stands.
  - A pass offers every held exception again, from the stored snapshot or from the provider's newer version. A newer
    version is the next one of the same exception, also under another id. While the copy follows, the rule above decides
    again. Once the copy is the source, a held version:
    - meets a live item with a change that waits for its push: the two are merged as a new exception that meets a waiting
      change is, although the series may leave the day out;
    - meets a live item without a waiting change: the pass settles the day (below), and the state names the item;
    - meets an item in the trash whose trash waits for its push: the state names the trashed item, and the push deletes
      the exception. The state is stored for a merge, as one that meets a waiting change is, so the push of an item that
      is restored before merges the two;
    - finds no live item, and the space's series is in the trash or leaves the day out, or the day's item is in the
      trash: no item is made and the exception stays held back. So does the same held version of a copy that may write
      and still follows;
    - finds no item of a day the series has: it becomes the space's exception, as a new one does.
  - **The base of a day.** The state of every exception that no pass has settled has the base of the day (`dayBase`,
    `calendar/sync/boundEventDay.ts`), whether it is held back, names an item or waits for a merge. The base is what the
    member started from: a field the exception has otherwise is one the member **changed**. It has what the copy's own
    series gave the day when the exception was first stored and what that gives it by now, because a provider sends the
    same exception for a day that its series left behind and for one that was put there, so neither is a change. A value
    that a sync of the copy brings into the space is from then on in the base too. The base also says whether the item
    had content of its own when the state came to name it. It belongs to the day and not to the remote id: every version
    stored while the copy follows keeps it, also when another event takes the place of the series or of the exception,
    in the same pass or later while the state is there.
  - **The pass settles such a day** (`settleNamedDay`, `calendar/sync/boundEventMove.ts`). A copy becomes the source in
    many ways, and only a move compares the days. So one place protects a changed day for all of them: the first pass
    of a calendar that finds the copy to be the source. It takes the provider's version of that pass, else the stored
    one, also when the provider sends nothing, and compares it with the base, for a held day the item that stands for
    its original start:
    - with no change of the item waiting for its push, or only one its series made, a field the member changed goes into
      the item while the space has not changed it (`takenFields`): the item has what its series gives the day, a value
      of the base or that of the stored version, and no person wrote it there last (`person_fields`, *Writing a bound
      Event through*). In every other field the space keeps its value. An item that had content of its own when the
      state came to name it and has it now takes only the fields in which the version of this pass differs from the
      stored one. The schedule counts as one field with its zone, and an end derived from the start is no change. An
      item that takes
      a field becomes the provider's exception, and one that takes nothing stays as it is;
    - while a change of the item waits, the item becomes the provider's exception and that push merges the two against
      the base;
    - a cancelled item stays cancelled, and its push tells a change of it as lost instead of writing it over the member's
      day. A restore that waits is merged with the exception instead. For a trashed one, and for a series in the trash,
      the rules above for a held version hold;
    - when the member set the exception back to its series, the item keeps what the space changed itself. The fields in
      which it has the value of the exception, or one that a sync of the copy brought, go back to what its series gives
      the day, but for those a person wrote last. An exception that was held back gives nothing back. With the day off
      the member's series the item is cancelled, and a change of it that waited is told as lost, but for one that only
      its series made; a restore that waits brings the day back.

    The state stored then has no base, so a day that the space sets back later is not taken again. From a pass that
    stopped before it stored the state, the next one has the day as settled by the record of the version (*The binding's
    sync*). Until then a push of the day waits (*Writing a bound Event through*).
  - A trash or a change waits for its push here when that push goes to the calendar that is the source now. When a
    pass stores an exception of the binding for a merge, a held one or any other, its state keeps the fields and the ETag
    the provider sent beside the merge base (`provided`), so that the member's calendar gets the day as they have it when
    the binding ends before the push merged it. A pass of the personal calendar stores the two for a merge with a
    waiting change as well. A version with values an Event rule refuses, which a move between the member's own calendars
    leaves to a merge, has a mark (`isRefused`): the member's calendar refuses it too, so the day comes back with the
    merge base unless the provider lists it again.
  - An exception that is gone at the provider takes its held state with it. When the binding ended, the exception comes
    back to the member's personal calendar with its series, from the stored snapshot when the provider sends nothing.
  - A copy that became the source between the space transaction and the member's stores a new exception as held back and
    keeps the calendar's cursor. The state keeps what the space's transaction found: the mark of a day the space gave
    up, and the base of a day whose item has only its series' content. Beside an item with content of its own the next
    pass applies the exception as the source's new one.
- **The binding's sync.** The member's pass (`applyCalendarSync`) treats the remote events of `bound_event_remote_state`
  apart from the personal Events (`calendar/sync/boundEventPass.ts` in the pass, `boundEventSync.ts` in the space). The
  states count as known to the provider (`listEventRemoteRefs`, so the pass reads one that a full fetch did not list and
  takes only a `null` for a deletion, see *Adapters*, and CalDAV's ETag comparison sees it). The prepare step classifies
  each state by its binding in `space_event_bindings`: a state whose space Event has an `active` binding of the tenant's
  own user for the state's calendar is live; a state with an ended, missing or foreign binding, or an exception whose
  series has no state, is ended, and its remote event is treated as one the sync does not know, so the pass creates it
  as a personal Event of the calendar, from the provider's answer or, when the provider sent nothing, from the stored
  snapshot. There are two exceptions to this. An ended state of an exception whose series is live, as one that names the
  member's own tenant is (*The move*), is offered to that series as a new exception, a held one by the rules of *A day
  that is held back*. An ended state whose deletion is held is no such event until it was read again (*A deletion that
  is held*). An ended state stays until the batch that handles its remote event deletes it, so a pass that ends before
  that batch leaves the event to the next one; a pass that pairs the event again replaces every state of its series.
  Each live state's change then runs before the Event batches, one change at a time, in two transactions in sequence:
  the space transaction (`runInSpace` as the binding's member, whose membership must still be `active`, re-read under a
  share lock on the membership row and then on the binding row, the order a membership change takes them, so a
  membership change waits for the write or finds nothing to write; the locks in between are listed below), then a
  member-tenant transaction under the account's sync guard that stores `remote_href`, `etag` and `base_snapshot`. When
  the space step finds the binding ended (the member left since the prepare step, or the space is being deleted), a
  deletion deletes its states at once, and any other change releases the whole series in that calendar: its master,
  every exception with a state and every exception the pass brings become personal Events in the batches of the same
  pass, the master first. A binding this pass made itself is the exception: its states stay, and the next pass looks the
  copy up again, which can bring the Event back (*The return of a cancelled Event*). An event whose states are gone by
  then is left to the next pass too, for which the calendar keeps its cursor: a push that sent a trash deleted them with
  the event. A state that a push stored anew since the pass was prepared is left as it is, because the fetched version
  may be the older one, and the calendar keeps its cursor. The space transaction checks this for a change seen through
  the source binding while it holds the Event's row, so the Event keeps its version too. Wherever this section says
  that the calendar keeps its cursor, one that has to be fetched in full again is stored without a cursor instead
  (*Apply*, *Final*).
  - The space transaction locks, in this order: the member's own membership; for a new exception, the memberships of the
    members with values of the series (`lockMembersWithValues`); the membership of the member who holds the source
    binding, `FOR SHARE`; the Event's source rows, ended ones included, in the order of
    `lockSourceRows`, `FOR SHARE`, or `FOR UPDATE` for a deletion; the member's own binding; then the items. An ending
    of the source holds that member's membership and those rows while it waits for its successor's binding, which can be
    the member's own, so no sync waits for them with its binding held. When the locked rows name another source member
    than the one read before them, the transaction starts over. Before it locks the row of an Event it may write, the
    sync runs the pre-lock hooks of an update (`runItemUpdatePreLockHooks`) with every key it may write, and only then
    reads the row and the state of the Event's push.
  - A changed remote event writes to the space Event, as `CALENDAR_SYNC_WRITER` acting for the member, the fields
    `boundProviderChanges` yields against the stored snapshot that the Event does not already hold. A pass repeated
    after a failure between the transactions compares with the version that the space recorded instead (the record of a
    version, below), so it writes nothing twice and brings back nothing that was changed since. The schedule (`date`,
    `endDate`, `timeFrom`,
    `timeTo`) is taken as a whole: when the provider changed one of the four, or `timeZone` to another named zone, all
    four values are the provider's, with the end the Event rules derive when it has none, and with its zone when it
    names one; a missing zone is written only when the provider changed the zone. A personal Event keeps its merge per
    field. When the provider changed the `exceptionDates`, the rule or the schedule of a series, its list is merged with the one the Event holds, regular entries by day and others by their start, (`mergeExceptionDates` against the stored snapshot, *Write-back*), through whichever
    binding the change came: a day cancelled in the space that this provider has not been told of stays cancelled. A rule
    changed at an `observer`'s provider is compared with that provider's last one alone, so it takes no day off the list.
    `alertMinutes` is never written (it is the member's personal value in a space), and with `privateDetails`
    neither are `description` and `url`. When the provider changed the days of a series, the same transaction then marks
    `cancelled` each live occurrence item no provider holds whose day the space series, as that change leaves it, no
    longer has and that is not past (*Event series and occurrences*), through whichever binding that may write the
    series, an observer's too. A change of such an item that waited for its push is lost, and that push tells it. A
    waiting restore, whose day the series may lack, goes on, and the source's pass, and the push that merges the
    series, leaves the item of every day the source's calendar has an exception of, settled or not. A space Event in the
    trash is not written: the version is left (below). An unchanged snapshot writes nothing, and one whose address alone
    changed updates only the state. A change an Event rule refuses (`ValidationError`) counts in `skippedEvents`, is
    logged with ids and the refused field, and leaves the stored state as it was; the pass goes on.
  - A change that waits for its push (`bound_event_push_state` `pending`, recorded under the Event's active
    `sourceOfTruth` binding) is not overwritten. A change seen through the `sourceOfTruth` binding leaves the Event and
    the stored state as they are, and the space transaction records the intent as a new revision, which keeps the count
    of its failed attempts, and queues the push, which meets the provider's newer version and merges it. The calendar
    keeps its cursor, so the next pass fetches the change again.
  - An `update` whose push ended `failed` or `conflict` counts as waiting when the source sends another version or a
    deletion, also for the day the series loses, a cancelled Event and a move to the member's own other copy: the
    change is pending again, the pass removes the state's ETag so that the push reads the provider before it writes,
    and the push merges and tells as for any waiting change. A calendar that takes no write any more ends it only at
    the write. A restore that ended stays one (`restore_ended`). A version whose content is the stored one wakes
    nothing. One a rule of the space refuses is noted on the state by the push that ends `invalidEvent` on it, and the
    pass applies that content itself from then on, skipping it (`skippedEvents`). For an `observer` an ended push keeps
    nothing out.
  - **A version the space cannot take now** is left: of an item in the trash, and of an `observer` that may write an item
    whose change waits for the source's push. The state keeps its version as the merge base and stores the new one as
    `provided` without an ETag, and the calendar goes on. A newer version replaces `provided` and keeps the base. The
    source's push of a restore reads and merges it. An `observer`'s is offered to the space again by every pass of its
    account until the item is live and no change of it waits, and is then written as any change of theirs. A field the
    item has another value of than when the version was first left was chosen later: the space's stays, and that member
    is told once (`calendarChange.overwritten`). So does a field the waiting change had changed: one in which the item
    differed then from the stored version of the source's copy, read in that member's tenant, unless the item had the
    value of the `observer`'s own merge base. Nothing is told when the `observer`'s value is one the item has or had
    then, or the source's stored version had, and a version with nothing left to bring or to tell is stored as known.
    A new address of the event is stored whatever becomes of the change, also when the version there is older or
    refused: a push finds the event nowhere else. An observer's change is described above. The deletion of an exception
    alone waits the same way for the push of a change of its occurrence, which sets it back to its series or cancels it.
    The deletion of a series master or single Event does not wait for a push. When it moves the source, the waiting
    changes go with it (*A move between the source member's own calendars*). A day whose state has its base is settled
    instead (*A day that is held back*). When the deletion cancels the Event, those of its items that waited under that
    binding are lost, and the member whose calendar it is gets one `calendar_change_overwritten` notification per
    changed item, by the rules the push has for it: none for an item without an exception at the provider that equals
    its series, none for a `timeZone` alone, one per version of the provider's event. The restore of a day of a series
    is told also when the day differs in nothing. The space transaction that cancels the items marks these intents
    (`eventCancelled`, or `restoredDayCancelled` for a restore) and queues their pushes; the member's transaction that
    deletes the states writes the notifications. When the pass ends between the two, the queued push, or the next pass
    before it deletes these states, writes the same notification, which is stored once. A member who left the space is
    told nothing.
  - A remote event whose details are hidden from the member (*Adapters*) is completed before it is classified, so it
    changes the schedule of the space Event and none of its text, through whichever binding it comes. A new event that
    takes over the binding of a deleted one in the same calendar is completed with that one's version, an exception of a
    new series with that of the former exception of its day, else with the new series'. A copy first seen hidden is
    paired with the mark in its state. When it becomes the source because the member's other copy was deleted, the
    space keeps its text, and the member's transaction that deletes the state of the former copy stores that copy's
    details in the new one's when both have the same UID (`completeBoundEventSnapshot`, only while the state holds the
    version that was read); an exception of a day the former copy had none of gets the series' and keeps the mark. When
    the pass stops between the two transactions, and when a copy becomes the source in another way, the state keeps the
    mark and the space its text.
  - When the details of a state with the mark are seen, a pass and a push compare them with what the Event holds
    (`comparedFields`, `remoteEventPatch.ts`). A title, place, description or link of which the Event has another value
    than the stored version is no change of the provider, so the Event keeps its own until the provider changes it next.
    The rule of a series whose stored version has none is no change while the Event repeats already; the
    `exceptionDates` of the answer are then added to the Event's own, and an occurrence on such a day is cancelled as on
    any day the provider excludes. In an `observer`'s copy whose stored version has no rule neither is ever a change,
    nor is a detail when the copy was stored without any of the four. Everything else is applied. A rule that an answer
    names while it hides the rest is judged the same way, and so is the visible copy the source moves to from a state
    with the mark. Limits: an exception deleted while nobody has seen the rule of its series counts as a cancelled day,
    also one that was set back to it. A hidden copy names no
    participants, so an invited member's is paired as `observer` and stays one when the details are seen. What changed
    at the provider before the account saw the details for the first time cannot be told from what did not. Where the
    Event keeps its own, nobody is told, and the next push of the Event may write the Event's over it. A day that the
    Event has and such a series leaves out, because the space restored it or because the copy lacked it already when it
    was paired, is excluded in the Event too.
  - A pass applies the cancellations of exceptions first, then those of series, then the changed series, then the
    exceptions set back to their series, then the new and changed exceptions. The deleted exceptions of a binding that
    only follows the Event, and the new ones of the member's copy beside their own source, come before any series is
    cancelled, so a move finds the copy's days as the member left them. So a reset takes the series' new content,
    and a day whose exception the provider replaced ends with the new one. The state of a new
    exception replaces another one the calendar has for the same item, and an exception applied to an item that a pass
    cancelled or set back before it ended makes it the provider's exception again. An exception that a stopped push made
    of an item trashed since is that item's: the pass stores its state, and the push of the trash deletes it.
  - A new exception of a bound series becomes an occurrence item of the space series (`seriesId`, `recurrenceId`, the
    series' `project` edge, every member's own values of the series) created under the key `calendarBoundSync:<calendar
    id>:<remote id>`, with a state of its own. When the day has a live item already, the source binding writes the
    fields the member changed onto it (against the base of the day, *A day that is held back*; a timed exception without
    a zone has its series'; hidden details are none, *Adapters*), `recurrenceId` included, and clears its `cancelled`
    and `occurrenceDate`: the provider wins over a local edit of such a field, `alertMinutes` and private details stay
    unwritten as above, and the item keeps its id, page and edges.
    Without a change of that item that waits, a version that was held back writes to an item with content of its own only
    the fields in which it differs from the stored one (*A day that is held back*).
    When a change of that item waits for its
    push, the item keeps its content: the source binding writes only `recurrenceId` and clears `occurrenceDate`, which
    mark an exception the provider holds. The state is stored with what the series gives that day as its snapshot
    (without a zone when the provider names none for a timed exception; hidden details are those of the series' stored
    version), marked `awaitsMerge`, and without an ETag, the
    calendar keeps its cursor, and the intent is recorded as a new revision and its push queued: the push reads the
    exception and merges it with what the member changed. Every version stored after that has no mark. When the pass
    ended before it queued that push, the next pass finds the mark and a push settled as `sent`, and records the intent
    again. A pass stores the state of a new exception before it offers it to the space (`storeNewExceptions`), so one
    that ended before it stored the version leaves a state that the next pass offers as new, and for which the push
    waits (*Writing a bound Event through*).
  - **A value a member's version replaces is told to that member.** When a sync, a push or a move writes their version
    into the item, and the item has another value in a shared field than the version their change was made on, they get
    a `calendar_change_overwritten` in their personal tenant that names those values (`calendarChange.replaced`,
    `replacedValues`). The fields and their comparison are those of a push, but a schedule with the same instants is no
    other one; a value the day has only from its series, one a sync of the same copy brought and an empty one are not
    told. The transaction that stores the state writes the notification. It is the only place that has the whole values;
    a device message gets the first 500 characters of a body.
  - **The record of a version** (`calendar/sync/boundEventSyncRecord.ts`, `bound_event_sync_records`, a tenant table of
    the space). The space's transaction of a sync, a push or a move ends with one row per item and binding for each
    version it dealt with, but for the deletion of a series master or single Event, also when it had nothing to write: whether the copy was the source, whether the exception was
    gone, whether the member is still to be told of a value that waited or that a move gave up, and an HMAC of a constant and of each shared
    field, with the `sync_nonce` of the member's state as the key. It also keeps, until the member is told, the former
    values of the item that the version replaced (above). A copy that follows records only the fields it
    brought. Nothing is recorded of an exception that is held back or left to a merge, of a version whose
    item is in the trash, of private details, of the address or of the ETag, and nothing in the space tells a value it does not have.
    - The member's transaction that stores the version renews the nonce, and the record then says nothing. While its tag
      fits the nonce the record is **open**: a run wrote the space and stopped before it stored the state.
    - The pass reads the open records of its calendars before it fetches them (`readOpenSyncRecords`) and offers these
      events also when the provider lists nothing or only a new ETag, after it read those with `getEvent` that the
      provider did not list. When that read fails, nothing is applied and the record stays open. A push that finds one
      reads the provider first.
    - The run goes on from the version of the record: a field is the provider's change when its HMAC is another than the
      recorded one. In a push the merge base of a field is the version read now when that fits, else the value of the
      item when that does, else neither. A day that the source's record names is settled, and what a following copy's
      record names counts as brought by it. An exception recorded as gone that is there again is a new one.
    - A copy that is paired beside one whose run stopped names these states with its version, and a move compares the two
      with what the record says: the value of the new copy where the HMAC fits, else that of the item, else one that
      nobody has. A run of the old copy that stopped after the pairing changed that copy as any other run does, so the two
      count as living side by side. While the new copy has an open record, or an exception no pass has offered, the
      deletion is held until its account was read (*A deletion that is held*); what is open after that is left to its
      pass, which also tells the member what the space keeps of the series, and nothing is compared.
    - A deletion that is held leaves the records open. What an open record owes the member is told with the
      cancellation, the move, or the end of the binding, before its states go.
    - The export leaves the table out and no route answers it. A record goes with its item and with its binding, and the
      erasure of a member deletes theirs.
  - A deletion of a bound remote event (a provider deletion, a `null` read after a full fetch that did not list it, or a
    cancellation the adapter reports as a deletion) seen through the source binding, unless it is a move of a
    series master or single Event (*A move between the source member's own calendars*) or the same pass brings a new
    event with its UID in that calendar, which takes over the binding (*Pairing at the sync*), once it is decided for a
    series master or single Event (*A deletion that is held*), sets `cancelled` on its space Event and, for a series
    master or a single Event, on the exceptions of its series too, ends every binding of the Event (`state` `ended`),
    the source's with the record by which the Event comes back (*The return of a cancelled Event*), and deletes the
    states of the series. The Event is not trashed, keeps its edges, and no `calendar_event_cancelled` notice is
    written. The Event entry of the timeline then has the status `cancelled` and the feed writes `STATUS:CANCELLED`. A
    deleted exception is marked and its own state deleted; the bindings stay. An exception that is set back to its
    series (below) is not marked. An exception deleted together with its series cancels nothing by itself: the series'
    step decides, and deletes the exceptions' states also when the binding had ended meanwhile.
  - A deleted exception whose occurrence the provider's series and the space series both still have is set back to its
    series (*Event series and occurrences*): in place of the cancellation the fields in which its item has the
    exception's value take the series' content, and the item loses the state and the push row. What only the space has
    of the day, as a title that was never sent to this calendar, stays, and goes out with the next change of the day.
    `alertMinutes`, `travelMinutes` and the members' own values stay as they are, and with
    `privateDetails` so do `description` and `url`. For a day whose state has its base other rules hold (*A day that is
    held back*).
  - The deletion of a series master or single Event holds the Event's source rows, ended ones included, `FOR
    UPDATE` after the membership (`lockSourceRows`). A cancellation then locks the Event's other active bindings in id
    order (`lockActiveEventBindings`) before it writes an item, because a member's sync holds its binding while it waits
    for the item.
  - `cancelled` is a checkbox of Events, system-owned (owner process `calendar`), written by the calendar sync and, on an
    occurrence item of a cancelled series, by its materialization
    (`syncedEventFields.ts` refuses any other writer with 403 `owner_violation`, as it does the provider's fields for
    writers other than the sync and the binding). An exception that comes back at the source's provider clears it on its
    item, and the return of a cancelled Event on that and its items.
  - The account or calendar going away ends the binding: `stopCalendarAccountSync` (a Mailbox removed or its
    `calendarsEnabled` switched off) and the apply of a pass in which the provider no longer lists a calendar end the
    active bindings of its bound remote events (of the tenant's own user), handing each source binding over, and
    delete their states; the account cleanup job does it for the calendar it trashes as well. The space Events stay as
    they are, live and not cancelled, and the cleanup trashes none of them.

- **An attendee's reply** (`calendar/sync/boundEventReplyHooks.ts`, `calendar/sync/boundEventReplyJob.ts`). A member's
  own `response` on a space Event is stored in `member_property_values` and, for a member who holds an answering
  binding (*Calendar bindings*) of the Event (of the series master, for an occurrence item), also sent to their provider through
  their own account. The personal-write hook queues the tenant task `calendarBoundEventReply` (affinity `api`, 5
  attempts, key `calendar-bound-event-reply:<item id>:<user id>`, a newer write replacing a queued one) in the
  transaction of a write of `response` by a user or an agent; a write by a system writer (the pairing's carry-over of
  an invitation's answer, for one) and by a member without an answering binding queues nothing. The job runs in the space: it reads the member's current `response` and their answering binding again (an
  empty value, an ended binding or a trashed Event sends nothing), then, in the member's personal tenant, plans from
  the binding's `bound_event_remote_state` of the series master and calls `respondToInvitation` with `accepted`,
  `tentative` or `declined` with no transaction open. An occurrence item is answered as `SeriesOccurrence` with its
  `recurrenceId` or, without one, its `occurrenceDate` at the time the series starts, and the series' own time zone,
  else the member's tenant's. A refused credential or grant, a provider
  failure, an Event the provider no longer has and the last attempt are handled as `calendarInvitationRespond` handles
  them (the account's calendar status and Semp problem, a retry by the queue, the answer given up and logged). While
  the member's personal tenant is not `active` the job opens no account, records nothing for it and gives the answer up
  at once, logged as `memberSuspended`. The
  stored `response` is the member's and stays whatever the provider does. A sync pass of the account is queued after
  the answer so the binding's state follows the provider's version.

- **Writing a bound Event through** (`calendar/boundEventWriteGuard.ts`, `calendar/sync/boundEventPush*.ts`). The
  member whose calendar is the source of truth of an open Event (one without a lock; for a locked one see *A locked
  Event*) decides whether the other members, observers included, may change
  it, in the app or by a change of their own copy that a sync brings (*What each binding applies*); nothing is written
  to an observer's or attendee's calendar.
  - The switch is `tenant_memberships.calendar_write_through`, default false, reset to false whenever the membership
    becomes active again (a member who left with it on and was re-invited starts with it off). `GET` and `PUT
    /api/calendar/write-through` (space form only, 404 in the personal form; `read` and `write`, so a viewer's `PUT`
    answers `403 space_read_only`) read and set the caller's own switch, body `{ writeThrough }`.
  - The guard (hooks on update, delete and restore, registered in `domainWriteHooks.ts`) answers, for an open
    Event, `403 calendar_binding_read_only` to a write by a member other than the `sourceOfTruth` binding's member while that
    binding is `active` and that member's switch is off, when it changes one of `name`, `date`, `endDate`, `timeFrom`, `timeTo`, `place`,
    `description`, `url`, `recurrence` or `recurrenceEnd` of the bound Event or of an occurrence item of its series,
    trashes or
    restores such an item, or moves it to another calendar (writes or deletes its `calendar` edge). A personal value (`alertMinutes`, `travelMinutes`), any other property or edge, and writes
    by the system writers (the calendar sync, the attach) pass. An occurrence item is created only by materialization,
    as an unchanged copy, so there is no create guard: its first change is guarded. The guard reads the binding, and
    for another writer the membership row and the binding again, `FOR SHARE` in the write's transaction, in the order
    a membership change takes them. Pre-lock hooks of update, trash and restore take both locks before the write locks
    the Event's row, the order the binding's sync takes them in.
  - An agent's `item.delete` of such an item and its `relation.delete` of the `calendar` edge wait for an approval, so
    approval guards ask the same decision first: while the switch is off the call answers `403
    calendar_binding_read_only` and no approval request is stored, and a request approved after the switch went off ends
    as `conflict` with that reason. A run has no acting user, so an agent is refused its owner's own bound Event too. For
    both, the refusal of a read-only account calendar is asked first.
  - A permitted change of those keys by anyone (the member included), except of `recurrenceEnd` alone, which no provider
    gets, records a push intent in the space
    (`bound_event_push_state`, one row per Event item: `operation` `update` or `delete`, `source_binding_id`, the
    `sourceOfTruth` binding the change was made under, `desired_revision`, `status`, `attempts`, a lease) in the write's
    transaction and queues `calendarBoundEventPush` (key `calendar-bound-event-push:<item id>`). The row of an
    occurrence item also has the fields whose value a person wrote last (`person_fields`: a text's key, or `schedule`
    for the date, the times and the zone, never a value). Every change of one adds it, also without a source and when
    only private details changed; a write of the calendar sync or the binding removes it. An occurrence that follows a
    change of its series, whoever made that, only loses those whose whole value is the series' own again. A row with only these has the status `none` and is no
    push. A later change replaces
    the operation and the binding, but not that the change is the restore of an occurrence (`restoredDay`) or waits for
    a pass (`seriesChanged`, `seriesRead`, `seriesHidden`), which a later change of the item keeps, and so does the intent
    a move of the source records under the new binding. With `privateDetails`, a change of
    only `description` or `url` records nothing: no push sends the two. A change
    that no `sourceOfTruth` binding admits, because the Event has none or because a handover committed after the guard's
    check gave it to a member who does not admit the write, records nothing, except that a trash is recorded with no
    binding while any binding of the Event is active.
  - The job writes only while the intent's binding is the Event's active `sourceOfTruth`. When that binding ended
    (however it did) before the job runs, first or as a retry, the change is dropped: the job opens no account, writes to
    no provider and settles the intent as `sent`, so a member who takes the Event over never gets a change or a deletion
    made under another's binding. The change stays in the space, and the next change made under the new binding sends the
    Event as the space has it, the dropped change included, but for the description and the link when the new binding
    keeps them private. Only a move to the member's own copy with the Event's UID or with that of the deleted copy
    records the waiting intents under the new binding (*A move between the source member's own calendars*).
  - The job runs as the space's tenant, and carries out the intent as the binding's member in three steps, in sequence,
    one transaction per scope: it reads the space Event and, in the member's personal tenant, the account and the item's
    `bound_event_remote_state`; it calls the adapter conditionally on the stored etag, or for the trash of an exception
    on the one it reads first (outside any transaction); it
    stores the new etag (after a merge, by the rule on a conflict below) and `base_snapshot` in the member's tenant under
    the account's sync guard and marks the intent done in the space. A retry after a failure between the scopes finds the
    stored base snapshot equal to the Event's current fields, sends nothing a second time, and finishes the bookkeeping.
    A job with nothing to send first reads the provider's version (`getEvent`), because a pass that met the waiting
    change left the provider's own to it: a version that is not the stored one is merged, and a deletion is handled as
    in a conflict. A job whose stored state has no ETag reads it first too, for its write is not conditional. An end the
    Event rules derived for an event the provider
    has without one is not sent. The fields sent are the Event's, with the member's own `alertMinutes` from the
    snapshot, and `description` and `url` from the snapshot when the binding has private details. A timed Event without
    a `timeZone` is sent in the space's zone, read with the Event, never in the member's or the snapshot's; an all-day
    one keeps the snapshot's. Google and Microsoft get only those that differ from the snapshot (*Internet account
    calendar sync*, *Partial writes*), so what the space does not hold of the member's event stays as it is.
  - A conflict (the provider's etag moved) merges as a personal Event does, but with the schedule as a whole
    (`mergeBoundEventFields` against the base snapshot): when the provider moved the Event, by the rule of *The
    binding's sync*, its schedule stands and what the member changed in it counts as overwritten. The `exceptionDates` are merged, regular entries by day and others by their start, and never count as overwritten. The remote's changes
    the space Event does not hold are written to it as `CALENDAR_SYNC_WRITER` acting for the member, unless the Event
    was changed again since the job read it, when that change's own push merges; the merged result is pushed when it
    still differs from the remote, both are stored with the ETag a personal push stores (*Internet account calendar
    sync*, *Write-back*: the former one while a CalDAV resource holds overrides of the series), and the member gets a
    `calendar_change_overwritten` notification in their personal tenant when a change of theirs was lost, with the
    values the item had in the fields both changed. A provider's
    version an Event rule refuses settles the intent as `failed` (`invalidEvent`) at once, with nothing written on
    either side.
  - A provider's version whose details are hidden from the member (*Adapters*) is completed with the stored version
    before the merge, and so is the series read for a deleted exception. A waiting change of the title therefore stays
    in the space, is sent unless nobody has seen the details (below), and is never told as overwritten.
    `writerWithoutPrivateAccess` leaves the calendar writable, so the provider may refuse that write, and the push then
    ends as any refused one does. Limit: a title changed, or a day excluded, at the provider while the details were
    hidden, of an Event whose details had been seen before, is not known here. A push of the title or of the schedule
    replaces it without a notification when it runs after the access came back and before the next pass, with the
    provider's ETag still the stored one, or when the provider accepts it while it hides the details.
  - While the state has the mark (*Adapters*), a push that writes the Event's content or a day of the series reads the
    provider's version first, also when it has an ETag; one that deletes a series or a single Event does not, and one
    that deletes an exception reads it with and without the mark. Details that are visible by
    then make it another version, also with the stored ETag: a push of the Event's own content merges with them by the
    rule of *The binding's sync*, and a push of one day of a series writes nothing and waits for the next pass. A push
    that takes a day off a series waits for one also while its state has the mark and no rule, because what the provider
    has of the series is not known; that wait (`seriesHidden`) is no attempt, and only the first one of the change
    queues a pass. While the provider still hides the details, the push takes the schedule it shows and writes nothing
    over what it hides (`refuseHiddenWrite`): when anything of the Event's content is left to send, or the push would
    make a new exception of the series, the attempt fails as a write the provider refused does, and the push ends
    `failed` with the change kept here. Taking a day off a series whose rule is known is sent, with no other change of
    the series. No push ends the mark by what it sends.
  - A remote that was deleted meanwhile: when a pass gave the binding another remote event (*Pairing at the sync*), the
    job is queued again and writes to that one, or deletes it when the Event is in the trash. For an exception the job
    reads the provider's series around its day. A series that still has the day sets the exception back to it, unless
    its occurrence was changed again since the job read it; one without the day, or one that cannot be read, cancels the
    exception, and the member is told of the lost change. A version the push wrote to an exception that a pass left
    behind under a new series meanwhile is not stored.
  - A series master or single Event, or an exception whose series the provider no longer has either, may have moved to
    another calendar of the member, which only the passes can tell. The push that finds the source's copy gone holds its
    deletion (*A deletion that is held*) and writes nothing in the space: the intent stays `pending` as
    `remoteEventGone`, with no attempt counted. So does every push of the Event, of one of its days or of an occurrence
    without a state of its own, the trash of a day included, that runs while the deletion is held; it calls no provider
    and queues no pass. The passes decide, and no push cancels an Event or moves its source: an event that is there
    again or that replaced the copy gets the change, and so does a copy that became the source (*A move between the
    source member's own calendars*); a cancellation ends the change (*The binding's sync*), and an Event that lost its
    source keeps it, sent nowhere.
  - The changes lost with a cancelled series or single Event are told by the pass that cancels it (*The binding's
    sync*), or by the next one or the push when that pass stops before it did. A conflict, a move or a lost change of an
    exception alone is told too when the run stops between the space write and the member's transaction: the record of
    the version says that a notification is due (*The binding's sync*), and the run that stores the state writes it.
  - A refused credential or a missing grant leaves the intent `pending` with that error, and no retry can help before
    the member signs in again. Every applied pass of the account queues these intents again (`resumeWaitingBoundPushes`)
    for the Events, trashed ones included, whose active `sourceOfTruth` binding is the member's in a calendar of the
    pass, once its *Final* step is stored, and those that wait because their remote event is gone, but for the Events
    whose copy has its deletion still held, of which it queues only the trash of the whole Event. The
    waiting trash of an Event that lost its source is queued by the pass of any member with an active binding
    of it: its job reaches no provider, but settles the intent and so ends the bindings that keep the meeting out of the
    members' own calendars.
  - While the personal tenant of the binding's member is not `active`, the job opens no account: it calls no provider,
    records nothing for the account and leaves the intent `pending` as `memberSuspended`, without a retry. The first
    applied pass of the account after the reactivation queues it like one that waited for a sign-in.
  - Trashing the bound Event (a series master or a single Event) deletes the source member's remote event and the states
    of the series, and then ends every active binding of the Event, whoever's and whatever its role, in the transaction
    that settles the intent. This holds for every outcome: sent, given up after `MAX_EVENT_PUSH_ATTEMPTS` or as
    unsupported (`failed`), refused twice as a `conflict`, dropped, or nothing left to delete because an earlier run
    failed after the states were deleted. The other members' remote events are not touched; their next pass finds the
    binding ended and writes their copy as a personal Event again, and so does the source member's when the deletion was
    given up. The settling transaction locks the Event's bindings (its source rows first, as an ending with its
    handover does, then the active ones in id order), then the Event `FOR SHARE`, and ends the bindings only when the
    Event is still in the trash and no newer change was recorded.
  - Trashing an exception deletes its remote event and its state only, and keeps the member's version of the day first
    (`bound_event_kept_days`): the provider's version with all its fields, what it is compared with (the base of the day
    when the space never had the version, else the stored version), the shared fields the item has in the trash, the
    account, and for CalDAV the text of the exception's `VEVENT`. The push reads the exception at the provider, stores
    this in a transaction of its own, and deletes the version it read, so a push that stops anywhere has lost nothing.
    When that version changed in between, the push reads and keeps once more; a second change is a `conflict`. When the
    provider has no such exception any more, the stored version is kept, unless the day is kept already, and nothing is
    deleted: a day that the member had set back to its series stays in their calendar. Only a state without an ETag sends
    the deletion all the same, which takes that day off too: with a stored ETag the provider could refuse it, without one
    it cannot. Nothing is kept when the state or the version read hides its details. The row is deleted when the day is
    forgotten, and by the sweep that purges the trash once it is older than `RETENTION_DAYS`.
  - A restore of the Event before its trash is settled keeps the bindings; when the remote event was deleted by then, the
    source's binding stays without one, and nothing is sent for it, until a pairing job for the Event ends it. The
    restore of a series master or single Event that has or had a source binding queues that job
    (*Pairing a copy that existed before*); the restore of an occurrence, or of an Event that was never attached, queues
    none. After the bindings ended, the job pairs the copies the members' passes gave back, the former source's
    included, and a member whose first pass after the ending runs after the restore is paired by that pass; the late
    takeover then makes the oldest qualifying `observer` the source. Until one qualifies the Event follows no calendar.
    Nothing is written to a provider for it, so a remote event the trash deleted is not made again. A copy that had been
    merged with another UID is proposed again and not merged on its own.
  - The restore of an occurrence the member's calendar has no exception of by then is sent as a new exception of its
    series, whether the item differs from it or not and although the calendar's series excludes the day. Its entry leaves the
    space's list at the restore, or, for an item that names another start, with its push, and the calendar's exclusion stays
    until the push of the day. The intent says so (`restoredDay`, `restoredDayRefused` once refused) through failed attempts,
    waits and further changes of the item, and `restoredDayRefused` stays when the push ended. When the provider's exception is still known here but gone there, its state
    is deleted and the exception is made again. A provider that cannot bring the day back refuses it, and the push is
    `failed`. A restore merges the kept version with the item against the kept base: the
    item takes the shared fields of the merge first, the row then has the merged ones, and the provider gets the
    exception last. A field both changed takes the member's value and is told once; one the item has another value of
    than it had in the trash stays the space's, and the member is told that theirs was not taken. The description, link
    and alert are the kept ones. A CalDAV exception is made again from the kept text, so guests, an HTML body,
    attachments and foreign properties stay; without a text, in another account, or when the server refuses it, the day
    is written from the series. A rule of the space that refuses the merge ends the push `invalidEvent` with the row
    kept. The day is forgotten in the transaction that stores the state of the new exception, and also when the restore
    ends on what the provider has of the day. It is also forgotten when the calendar has another exception of the day
    already: at a `dayConflict`, and when a pass has read one that the space does not have yet, for which the push waits.
  - An occurrence item that has no `bound_event_remote_state` is one the provider has no exception of
    (`boundEventDayPush.ts`). Its push compares it with its series (`boundDayFields`):
    - A live item that equals what the series gives its day, but for the member's own `alertMinutes` and, with private
      details, the description and the link, is settled with nothing sent.
    - One that differs is written as a new exception of the series at the start of its day in this calendar's series, or at its own start for an extra
      date, with these values from
      the snapshot of the series, or for a restore from the kept day. The member's tenant then stores its
      state and forgets a kept day, and after that the space clears its
      `occurrenceDate`. A repeat after a stop makes no second exception: it finds the state, or, when that was not
      stored yet, a pass brings the exception first and takes it for the same item.
    - A trashed item becomes an exception date of the series, sent with the fields of the snapshot, so a waiting change
      of the series keeps its own push. The item's start is added to the `exceptionDates` of the space series, unless the item was restored meanwhile, and then
      to the snapshot, so neither a pass nor a push of the series gives it back.
      A push that read the series before that is run again, also after a restore. A kept day is forgotten after that write: it was of an
      exception the day no longer had. When the provider's series excludes the day already, nothing is sent and the kept
      day stays.
    - An item that is `cancelled`, or whose day the space series no longer has, is sent nowhere, but for a restore: its
      change is told as lost with the series' version.
    - A write the provider refuses because its series, or that day of it, changed there, and one whose read shows
      details of the series nobody had seen, waits as `seriesChanged` for a pass, with the limit and the new count per
      version of the series a personal day has (*Write-back*). While the provider still hides them, the rule on states
      with the mark holds (above). A series without a stored ETag is read first and compared, for
      its write is not conditional. A change of a day the provider no longer has waits the same way for one pass,
      which may take the day off here too, and is `failed` when that did not.
    - The change of an item that names no `occurrenceDate` waits as `seriesChanged` too: a pass may still bring the
      provider's exception of it. Only an applied pass of the source ends that wait (`seriesRead`), one
      that began to read the calendars after it and met no pending change of the series; a push that none
      came before sends nothing, and only the first of them
      counts as an attempt. When the pass brought no exception,
      the item was held by a former source's calendar, and is written as a new exception.
    - While the source's calendar has a held exception of the day (*A day that is held back*), or any other whose state
      names the member's own tenant, the change of the item is not sent as a new exception. It waits as `seriesChanged`
      for the pass that merges it with the provider's version and queues the push again.
    - Nothing is sent and the push is a `conflict` when another space Event holds the provider's exception of the day.
  - The change and the trash of a day whose state has its base (*A day that is held back*) wait as `seriesChanged` too,
    for the pass that settles the day. A change of an exception that is cancelled in the space is lost, but for the
    restore of its day: its push writes nothing and tells it, unless the item has, but for being cancelled, only what its
    series gives the day. A restore reads the exception and merges with it (`comparedState`), against what the calendar's
    own series gives the day. An exception that the restore itself sent is the space's own version and no change of the
    member's: its state has the mark `sentRestore`, so a push that stopped before the item was marked goes on from it.
    A change that waits when the member brings the day back at the provider with a new
    exception is merged with that one, and the day is back.
  - Not pushed: participants and replies. The guests of a day stay as the series has them. A day on the `exceptionDates`
    of the series, one the attach or a purge put there included, goes with the next push of the series, and one the calendar excludes and the list lacks stays excluded until the day
    itself is sent.

### Events of a shared project

The move of a project into its space and back (`data/projectTransfer/`, *Project spaces* in
`tenancy-and-security.md`) takes its Events along with their ids and pages (`projectTransfer/parts/events.ts`).

- **The set** is the series masters and single Events of the projects in the set, and the live stored days of those
  series that have no project outside it. A day with another project stays with the owner and its day is a skipped date
  of the series in the space, as a cancelled day is. `event_days_elsewhere` marks that date, which the return takes off
  the series again when the owner has an item, live or in the trash, for that day of that series; otherwise, as after the
  purge of a deleted day, the date stays an exception. The item, a trashed one too, names the series and day that hold it
  after a split. For a bound series it is a date no
  calendar is told: what is sent to a provider or compared with its version keeps the provider's entry for it, no
  exception of it is offered to the space, a split gives the marks from its day on to the new series, and the day's item
  keeps its own state and push, written as that one day of the series through the bound state. Trashed items stay with
  the owner.
- **The kind** of a series or single Event is read by one function (`readEventKind`, `parts/eventKinds.ts`):
  - *local*: in a calendar of the owner's own, or in none, with no remote event left, and one in a writable account
    calendar that has no remote event and no push that is not `sent`. It moves without a binding. One
    whose move out of an account calendar waits to be sent makes the move wait; when that push is given up, the project
    is refused.
  - *bound*: in an account calendar. It moves and stays bound to that calendar (a series that would be a `mirror` and
    has a push in conflict or failed is refused): as `mirror` when the account only
    attends or the calendar is read-only, else as `sourceOfTruth`, with the facts when the meeting is locked.
  - *companion*: the page of a subscribed event. It moves as an Event with the lock `readOnlyCalendar`, and
    `shared_companion_events` lets the feed's import go on refreshing it and keeps the feed's own entry out of the
    owner's timeline.
  - *not yet at the provider*, or on its way to another calendar, with a pending push: the move waits, as does a locked
    meeting with a change that waits for its push.
  - *reached by mail*: of no account calendar (or the companion of none), a series master or single Event with either
    one mail invitation or guests invited by mail on the master. It moves with its mail left to the owner (*Event
    participants and invitations*); the move waits for an invitation or an answer on its way.
  - anything else refuses the project with `project_not_shareable`, which names each such Event (*The sharing of a
    project* in `tenancy-and-security.md`): any other mail (a guest or invitation on a single day, both on one Event, a
    meeting without a UID, mail on a bound Event or a companion), a push that is `conflict` or `failed` before the
    provider has the Event where it is, or a calendar that cannot be read.
- **Into the space** every Event gets the space's default calendar, and the edge to its own calendar is parked. A timed
  Event without a `timeZone` gets one when the zones of the two tenants differ: its snapshot's, else the owner's. A bound
  series gets the owner's binding with `private_details` false (a locked one records no push), its remote states become bound states
  (`bindEventRemoteStates`), a `pending` push becomes a bound push with its job, a `conflict` or `failed` one goes on as
  a bound push in that state (a series' push is `pending` instead when a cancellation of a day waits beside it, as after
  any write of a space), and a skipped date the provider does not have yet is pushed. A moved series leaves out the days
  that are cancelled or another project's, not a day that was trashed and restored. The other members' copies are
  paired after the commit (`calendarSpaceEventPairing`). Merge proposals of a moved Event are deleted.
- **The move waits** for a sync pass of an account it takes an Event from (it holds the account's guard, waiting 2 s), a
  change of guests on its way and a leased push. A held deletion, or the unsent push of an Event that is not bound, whose account needs a new sign-in
  does not wait: the transfer ends `failed` with `calendar_sign_in_required`.
- **Back to the owner** every binding of the space ends, and the records of the space's versions are deleted. Where the
  owner had an active binding, the source one first, the bound state of that calendar becomes `event_remote_state` again
  and the Event is in that calendar; what a push of the source binding still needs goes on as a personal push. A version
  of the provider that waits for its merge stays marked so, and a followed state without an ETag clears its calendar's
  cursor, so that a push merges it or the next pass brings it. A push
  waiting for another member's calendar ends with its binding and is not sent. A
  companion gets its key back, the facts and marks go, and a date a mark stood for leaves the series unless the provider
  excludes it too or no item of the owner holds that day (*The set*). Every
  other Event is in the calendar of the owner's own it was in before, else in their default one, so none is created at a
  provider. Every other state of the space, one of another calendar
  copy of a returned Event included, is dropped and its calendar read in full by the next pass. A meeting
  reached by mail gets its invitations back onto the `people` edges and its `shared_event_mail` row goes. The return
  waits while a bound push is leased, a sync pass of the owner's account runs, a followed state is held for a deletion
  at the provider, a change of guests of a bound Event is on its way or a job of a meeting reached by mail or a message
  to its guests is queued. No move deletes an event
  at a provider or sends a mail.

### Subscribed events

- A companion that moved into a space is refreshed there by the feed's import (`sharedCompanionJob.ts`), from the
  `shared_companion_events` of the member who moved it, an owner or editor. When that member hands the space over,
  loses it or becomes its viewer, a job of their personal tenant deletes their rows of the space: the feed's own entry shows again, and the
  Event in the space is refreshed no more.
- A master row stores `recurrenceRule` (RRULE text), `exceptionDates`; an override row stores `recurrenceId`. Rows are
  identified by `(calendar, uid, recurrenceId)`.
- Series are expanded on read in the subscribed source by the shared `calendar/recurrenceExpansion.ts`; nothing of
  an occurrence is stored. Supported parts: `FREQ`, `INTERVAL`,
  `COUNT`, `UNTIL`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`; anything else is shown once and counted as `unsupportedRules`.
- Days are computed in the series' zone and converted to tenant wall clock; at most 100 entries per series and 20,000
  rule periods per iteration. Occurrence ids are `<row id>@<date>`.
- One read expands at most 1000 recurring series (`MAX_EXPANDED_SERIES_PER_READ`). Every recurring series that starts
  on or before the end of the range counts, a finished one or one with an unsupported rule included, and one of a
  trashed calendar does not. They are taken in the order the rows were created; the rows of one import share that time
  and fall in `id` order. A series beyond the limit is shown once, at its own start and with its bare row id, like one
  with an unsupported rule, and the read logs it. Which series that is can differ between reads of a tenant above the
  limit, because the candidates depend on the range.
- The expansion runs on the shared event loop, so the subscribed source hands the loop back once 10 ms have passed,
  checked after each entry. A feed with thousands of series slows the reading tenant's request, and another request
  waits at most one slice plus one series per turn; sorting and serializing the result are not sliced.

### Event pages

- The page of a calendar event is the Events item its notes (the item's blocks), recordings (transcripts linked to
  it) and hosted tasks belong to. `POST /api/events/pages/:ref` (`calendar/eventPages.ts`,
  `calendar/eventPageRouteHandler.ts`) answers `{ eventId }` for the id a timeline event entry carries, 201 when it
  made the page and 200 when it existed: a stored Event is its own page; a virtual occurrence `<seriesId>@<day>` gets
  its occurrence item (`materializeEventOccurrence`); a subscribed event row, or its occurrence `<rowId>@<day>`, gets a
  companion Event. A trashed Event, a cancelled occurrence, a trashed subscription calendar and anything that is no
  event of the tenant are `404`.
- A companion Event carries the system property `subscribedEventKey` (owner process `calendar`), the JSON text
  `[subscription calendar id, feed UID, occurrence day or null]`: the day of an occurrence of a feed series, or the
  original day an override row replaces. It is found by that key under
  `pg_advisory_xact_lock(hashtextextended('eventPage:<tenant>:<key>', 0))`, so a feed event that is renamed, moved, or dropped and listed
  again keeps its page. It copies the feed event's title, place, day and times (an occurrence's on its own day); the
  feed import refreshes them in its transaction after it creates or changes a row (`refreshCompanionEvents`): a series
  row the companions of its occurrences that no override replaces, an override row the one of the day it replaces.
  A companion is never sent to a provider and never shown on the timeline.
- The mobile event page asks for its page once, then reads and writes everything on the page's id
  (`MeetingViewModel`); the details sheet keeps the calendar's id.
- A space serves the same route in the space form (`read`): an owner, an editor and a viewer open the page of a stored
  Event, and a series occurrence is materialized in the space by an owner or an editor, since the choke point refuses a
  viewer's write. The page holds the Event's blocks, the tasks hosted in it (`GET /api/events/:id/tasks`, `read`) and its
  transcripts, whose open action items `GET /api/events/:id/transcript-action-items` lists (`read`). In a space no
  action item is a member's own, so only an item without an owner speaker is listed. An Event's people and invitations stay personal,
  except for a meeting whose guests were invited by mail, which its inviter changes in the space (*Event participants
  and invitations*); its attendance is read and answered in a space too, and its guests are changed there (*Calendar
  bindings*).

### Internet account calendar sync

Code under `calendar/sync/`; the owner of `calendar_account_sync_state`, `calendar_remote_state` and
`event_remote_state` and `bound_event_remote_state` (`calendarSyncStore.ts` is their writer, but for the mark of a held
deletion and the time a pass read the calendars, which `heldDeletionStore.ts` writes, and for the writes when an Event
comes back from a shared project, which are `returnedRemoteStateStore.ts`'s), of `calendar_push_channels`
(`calendarPushChannelsStore.ts`) and the only writer as `CALENDAR_SYNC_WRITER`.

- **Adapters.** `adapter.ts` is the contract: `listCalendars`, `fetchChanges(calendar, cursor, { window, known })` →
  `{ full, upserts, deletions, nextSyncState }` (`known`: the calendar's stored remote ids, hrefs and ETags, read with
  the tracked calendars before the fetch, and without the ETags after a pass that did not finish, see *Pass*),
  `putEvent` (a new override names its series' `seriesRef`), `deleteEvent`, `getEvent` (one Event as the provider has it
  now; a series whose ETag also stands for overrides the answer does not name is marked `hasUnreadOverrides`) and the
  optional `moveEvent`, each honouring the pass's deadline signal
  (5 min for the whole pass). A conditional write the provider refuses (412, a changed ETag), and an update of an
  Event the provider no longer has (404, 410), is the one `CalendarSyncEventConflictError` of every adapter, so the
  push reads the provider's version and a provider deletion wins; a delete of an Event already gone succeeds. A new
  Event's `icalUid` becomes its Google `iCalUID` or CalDAV `UID` (Graph assigns its own), and the answer names the UID
  the provider holds the Event under (`iCalUId`, `iCalUID`, `UID`), for a repeated create that of the resource it wrote
  onto. A new Event also carries its
  local Event's id (`createKey`): Google gets an event id (base32hex of a hash of calendar, Event and a generation; a
  409 for a live event there writes the fields onto it with `If-Match`, a deleted one moves to the next generation)
  and CalDAV a resource name (and, without an `icalUid`, a UID) from it, so a create repeated after a lost answer
  finds what the first one made and writes onto it; Graph's `transactionId` repeats only for the same Event with the
  same fields. The factory gets the account and the tenant's zone. An adapter holds no database
  client; it does network and OAuth refreshes. The registry
  (`adapters/index.ts`) has one factory per sync mode: `imap` CalDAV, `gmail_api` Google, `graph_api` Graph. Its answer
  is validated and bounded (`parseRemoteCalendars`, `parseCalendarChanges`) before anything is written; a refused
  answer is the provider error `invalidResponse`. Inside a fetch, an Event the provider sends that cannot be read
  (a Graph or Google item outside its schema or with an unreadable time, a CalDAV resource ical.js cannot read) is
  left out and logged without its content, and a Graph series with an unreadable master or instance is left out whole;
  only an unusable page envelope fails the pass. Reading one Event (`getEvent`) fails as `invalidResponse` instead: its
  `null` means only that the provider no longer has the Event or has it cancelled (for an exception also that its series
  is gone, cancelled or no longer a series). An exception Google itself still answers is live there
  also without its series, which a guest invited to one occurrence does not have. The sync window does not bound the
  answer: an Event outside it is read like any other, and only the exception dates of a series master are the window's.
  A full fetch deletes nothing by leaving an Event out, which may be unreadable or moved outside the window. After a
  full fetch of a tracked calendar the pass reads with `getEvent`, with no transaction open, each stored Event, personal
  or bound, that the fetch was made against (one a push stored since is not), that lies in the window and that it did not
  list. A series lies in the window when its rule has a day there or is outside the subset the expansion reads, so a
  series that ended before the window is neither read nor deleted. `null` is a deletion, an answered Event is applied
  like a listed one, but a series whose answer is marked `hasUnreadOverrides` keeps its former ETag, and a read that
  fails leaves the Event as it is and is logged with ids and the error's code; a refused sign-in or grant, a rate limit
  and the pass's deadline fail the pass. One pass reads at most 100 such Events of a calendar, picked at random, beside
  the held deletions it asks for again (*A deletion that is held*). An exception is read after its unlisted series, and
  is left when the read of the series failed: a series that moved to another calendar of the member has its exceptions
  answered with `null` too, and cancels none of them. When some Events were left and one of those read was gone, or the
  provider was unavailable for a read, the calendar is stored without a sync token and a ctag, so the next pass fetches
  it in full again. Whether a deleted exception is set back to its series or cancelled is read from the series the fetch
  brought. When it brought none, or the exception's original day or the day it was moved to lies outside the window, the
  pass reads the series with `getEvent` around these days, once a series (`readExceptionSeries`); for a bound series
  whose binding a new one takes over it reads the new one. A series that cannot be read counts as one without the day,
  for a push as well. Microsoft resets an exception to a plain occurrence of its series when the series changes: its
  adapter sends a live occurrence whose id is in `known` as an override with the series' content, in a full and an
  incremental fetch, which keeps its remote state; Google keeps such an instance as well. A cancelled one is a deletion
  of an incremental fetch. A provider answers a calendar the account lost as if its Events were gone. So a `null`
  counts, in a push of a change (`readPushedEvent`) and after the reads of a full fetch, only while `listCalendars`
  still lists the calendar (`requireListedCalendar`); otherwise the push or the pass fails as `providerUnavailable`, and
  the next pass handles the calendar as no longer listed. A provider sends an Event whose details the account may not
  see without them, which says nothing about the Event. The adapter marks such an Event (`detailsHidden`) in every
  listing and in `getEvent`: Google's with the `visibility` `private` or `confidential` while the account's `accessRole`
  is neither `writer` nor `owner`, and for a `freeBusyReader` every one that is not `public`; Microsoft's with the
  `sensitivity` `private` in a calendar whose `canViewPrivateItems` is `false`. Google's role is the one of the events
  listing and, for `getEvent`, of the calendar list entry, read before the event. Microsoft's flag comes with
  `listCalendars`; `getEvent` for a calendar without it reads the calendar when the event is private, and then the event
  again when the calendar shows it. A role or a flag the provider does not name hides nothing. Before a marked Event is
  compared with anything or stored, it is completed (`withStoredDetails`, `remoteEventPatch.ts`): the title, place,
  description, link, participants, the account's own answer, whether guests may invite and a missing UID are those of
  the stored version, and for a series the answer names no rule of, so are the rule and the `exceptionDates`, the regular ones moved to the start time of the answer. An answer without a rule names no `exceptionDates`: the adapters leave them out, for a
  provider may name them in one answer and not in the next. The schedule, the alert and a deletion are the provider's.
  So a hidden detail is never a change of the provider, and a change made here is merged with the stored one. A new
  exception of a known series is completed with the details of the series' stored version, and its new item gets the
  text the series has here; an item the day already has keeps its own. An Event with no stored version is made without a
  title, or with the details of the version an ended binding left. The mark stays in a stored version whose details
  nobody has seen: of an Event first seen hidden, and of an exception that has its series' details. It ends when the
  details are seen, or when the version gets the details of the event it replaces. When the account sees the details
  again, they are compared with the stored version and applied like any change; for a bound Event whose state has the
  mark, *The binding's sync* says which of them are one. A push while the stored version has the mark reads the
  provider's version first (*Writing a bound Event through*): that of a personal Event merges it as after a refused
  write, and that of one day of a personal series waits as `seriesChanged` when the details are visible by then or the
  series changed, and a trashed day as `seriesHidden` while no rule is known, with no attempt counted. While the
  provider hides the details, a push of such an Event is refused by the same rule as a bound one's. A move that would
  delete such an Event at the provider, to make it anew in another calendar or because the new calendar is no account's,
  is `failed` (`unsupported`). Limits: CalDAV marks nothing, because no server documents what it shows of another
  person's private event. Microsoft's roles that hide the details of events that are not private are not recognized,
  since the calendar does not name the member's role. A `reader` who is a guest of a private Google event may be shown
  its details, which are treated as hidden. A day excluded at the provider while the series' rule is hidden stays on
  here until a pass or a push reads the series with its rule. The other limits are named with the rules of a bound
  Event; that of a push over a detail changed while it was hidden, and that of an exception deleted while nobody has
  seen its series' rule, hold for a personal Event too. A change of the guests of a hidden Event is not refused: the
  adapters send back the guest list as they read it, and a hidden answer has none.
- **Partial writes.** The stored fields hold less than the provider does (a text rendering of an HTML body, one display
  reminder, a place's name), so a write of an existing remote event names, as `base`, the provider's fields as last read
  or written: the base snapshot, or the version just read when a write is repeated after a conflict. The Google and Graph
  adapters leave out of the `PATCH` every property whose fields equal it (title, place, description, reminders, Google's
  `source`), and send the date, times, zone and recurrence as one group when any of them changed. When nothing is left
  they send nothing and answer the Event's address and ETag as they got them. The first write of one occurrence (a new
  override) changes an instance Google and Graph have already, with its series' content, so it names the series' fields
  as `base`: the date group is always sent, the rest only where the occurrence differs from its series. A create sends
  everything. CalDAV compares with the resource itself (below).
  Google keeps a schedule as a list of lines and replaces the list as a whole. The Events model holds one `RRULE` and the
  `EXDATE` values that can be read. What the other lines say (extra dates, `RDATE`; an `EXRULE`; a further `RRULE`; a line
  of an unknown name; an `EXDATE` value that cannot be read) the app does not show. So before a write with a recurrence
  onto an event Google has, the Google adapter reads the event (a repeated create has read it already) and sends these
  lines as Google has them after its own (`keptRecurrenceLines`), a further `RRULE` only while the Event has a rule. What a further rule excludes stays excluded, although the list no
  longer names it: an `EXDATE` value, and in CalDAV a cancelled override, at whose start the first rule as written has no
  occurrence and no extra date is, is written again, at the series' new time as well when it was at its former one. An
  extra date whose start an `EXDATE` of the event names stays only while the Event's exclusions name that start too, by
  instant whatever the zones, a day only by a day. It was cancelled, and a write that moves or clears the exclusions, as
  when the series starts at another time, would bring it back. An extra date that Google cancelled as an instance stays.
  The write is conditional on the stored ETag, or without one on that of the version read; an event that is gone or
  cancelled at this read is a conflict. An event that had no rule at the last reading and has none here is sent without
  the recurrence, so Google leaves its lines as they are.
- **CalDAV** (`adapters/caldav/`, sync mode `imap`: iCloud and generic accounts). The protocol is `tsdav`'s request
  builders and multistatus parser (calendar-query and calendar-multiget go through its `davRequest`, since its own
  functions for them fail as a whole when one member did); every `tsdav` call gets the session fetch of `caldavHttp.ts`,
  built on
  `createOutboundHttp()`: the stored user name and password as Basic credentials, 20 s per request, a 10 MiB body cap,
  at most three redirects each vetted by the outbound policy, and a refused address and an unreachable server both
  `providerUnavailable` with one message. The credential is scoped (`caldavCredentialScope`) to the origin discovery
  starts at and, for iCloud only, to https hosts under `icloud.com` on the default port, where Apple's discovery
  delegates; a request, a redirect or an address in an answer (principal, calendar home, resource) outside it is
  refused as `invalidResponse` before anything is sent there, and a listed calendar outside it is left out. The one
  exception is resolving the account's server (RFC 6764), only while it has none stored: at connect, for a body's
  well-known `caldavUrl`, and in a pass of an account without `caldav_url`, whose discovery starts at its domain's
  well-known address. There the session's first request, made to the well-known address, may follow redirects within
  that address's origin (up to the redirect cap) and then one redirect off it, the delegation, to another server whose
  address the account could have been set up with (`allowsWellKnownDelegation`: https, a DNS
  name that is no local name, the default port, no userinfo; the outbound policy still refuses a private address).
  The scope moves to that server for the rest of the session, so a second cross-origin hop (a domain's `www.` host
  delegating on to its provider) is refused like any other: the `www.` host was the delegation. The server becomes the account's `caldav_url`: the
  connect stores it instead of the body's address, the pass (`delegatedServerUrl`) right after the calendar listing
  through mail's `recordResolvedCalDavUrl` (the Mailboxes item `FOR SHARE`, written only while `caldav_url` is
  `null`). From then on every discovery starts there and a redirect off it is refused like any other; a password
  replacement verifies the stored address without resolving. Discovery starts at `https://caldav.icloud.com/` for
  iCloud, else at the account's `caldav_url` (`mail_account_server_settings`) or
  `https://<address domain>/.well-known/caldav`:
  `current-user-principal`, `calendar-home-set`, then the home's calendar collections that hold VEVENTs (remote id
  the collection path, `readOnly` without `write`, `write-content` or `all` privilege, Apple colours as `#RRGGBB`).
  A fetch with a sync token uses sync-collection; a deletion or a changed series in the delta, an expired token or a
  server refusing the report makes it a full fetch (calendar-query of the window's ETags, then calendar-multiget in
  batches of 50), because sync-collection names addresses only and an override that vanished cannot be named. A
  server without a sync-token (Purelymail answers none, and no ctag either) is never asked to filter: an unchanged ctag
  is no change, otherwise every resource is listed with its ETag by PROPFIND `Depth: 1` (a truncated listing is
  `invalidResponse`), only a resource that is new or whose ETag differs from `known` is read by calendar-multiget (every
  one when `known` has no ETags), and a stored Event whose resource is no longer listed, or was read and no longer holds
  it, is a deletion (an incremental answer, so the window does not bound it); a listed resource that was not answered or
  cannot be read deletes nothing. A multiget answer over the body cap is asked for again in halves, and a resource
  that is over it alone is left out like one that cannot be read, so the cursor goes on. The texts of an answer are
  read before the next one is asked for and not kept, so the cap also bounds what a fetch holds of them. Events of one
  calendar that are together over 100 MiB of JSON are `invalidResponse`, like more than 25,000 of them. All Events of
  one UID, a series and its days, come from one resource, though a calendar can hold two with it: from the one they are
  stored from as long as it is listed and holds a live Event, so that when only the other one was read the answer names
  none of them; else from the first other one. A server with a sync token has the choice made among the resources read:
  a delta that names only the other one moves a single Event there; for a series it leads to a full fetch, which keeps
  the stored one when it reads it. The other one is stored nowhere and read again by every pass that compares the ETags,
  like a resource that holds no Event. In every
  listing, delta and multiget only 404 and 410 say that a member is gone. Any other failed member is asked for by
  multiget like a changed one, and when that does not answer its text either, the cursor makes the next pass read it
  again: a delta keeps its old token, a full fetch and an ETag comparison store neither a token nor a ctag to skip by.
  A VEVENT with `STATUS:CANCELLED` is no Event. A cancelled series or single Event is one the provider no longer has,
  with every override in its resource (`getEvent` answers `null`, a delta names what is stored of the resource as
  deletions, an answer or an attendee change is `gone`), and a cancelled override is an exception date of its series.
  Events are read and written with `ical.js`
  (`caldavIcal.ts`): the remote id is the UID, an override's `["<uid>","<recurrence id>"]`; times are wall clock in
  the IANA zone of the `TZID` (vendor prefixes stripped; a zone only a VTIMEZONE defines is converted to `UTC`);
  the first display alarm before the start is `alertMinutes`. A write edits only the properties whose modelled value
  changed in the resource as the server has it now (read by a plain GET and read whole first: a value ical.js cannot
  read makes the write `invalidResponse` before anything is sent), adds a generated VTIMEZONE for a zone the resource lacks, and is
  conditional (`If-None-Match: *` to create, `If-Match` to replace or delete); a 412 or an ETag other than the
  stored one is `CalendarSyncEventConflictError`, not a provider error, except a create's 412 at the resource named
  after the same local Event, which is read and replaced with the fields, live again if it was cancelled. Deleting an
  override cancels the occurrence in its series' resource. A write of the series leaves a cancelled override whose
  start its `exceptionDates` still name as it is and adds no `EXDATE` for that day; it drops one they no longer name,
  as when the day is back or the series starts at another time, and writes an `EXDATE` value for its start where a further
  `RRULE` still excludes it (as for Google, *Write-back*). A write of the times or the recurrence of a series keeps what a
  further `RRULE` excludes, by an `EXDATE` value or a cancelled override, and the lines the Events model does not hold
  and the app does not show: `RDATE`, `EXRULE` and, while the Event has a rule, every `RRULE` but the first, which the Event's rule replaces in its place, as it is the one a pass reads. An
  `RDATE` value that the resource excludes, by an `EXDATE` value or a cancelled override, goes when the `exceptionDates`
  written do not name its start, because the write would bring it back; one with a live override stays. Starts are compared
  by instant, and in a series without a zone a floating time only with a floating one. A new override never replaces a
  live one: when the
  resource as just read holds one of that occurrence, nothing is sent and the answer is
  `CalendarSyncEventConflictError`. This needs no ETag. A resource with an Event that cannot be read does not tell its
  days, so a new override is not written into it either (`invalidResponse`).
  A new override is a copy of the series without its rule,
  extra dates and exclusions, at the start of its occurrence, onto which the fields are written: an override replaces the
  series on its day, which would otherwise lose the organizer, the guests and all that the sync does not model. Where the
  series has an alert and the day has none, the copy leaves out every `DISPLAY` alarm, as the next one would be read back
  as the day's alert; where the series has none either, for example as its first one rings at a fixed time, all of them
  stay. A cancelled override of that start is written on instead and is live again; a resource without the series gets a
  bare one.
  `getEvent` marks a series whose resource also holds live overrides (`hasUnreadOverrides`, never stored): they share
  its ETag and the answer does not name them, so a push or a pass that stored that ETag would say that every day was
  read. Both keep the former one instead (*Write-back*; the pass for a series that a full fetch did not list). The
  password connect route verifies a body's `caldavUrl` by the same discovery (`caldav_auth_failed`,
  `caldav_server_unreachable`, `caldav_server_invalid`).
- **Microsoft Graph adapter** (`adapters/graph/`). Its only database access is the token refresh through mail's
  `refreshAndPersistAccessToken` (the credential's row lock, the rotated refresh token stored); the pool and the
  Microsoft OAuth client reach it through `setGraphCalendarSyncRuntime`, set by the API queue runtime when
  `MS_GRAPH_OAUTH_CLIENT_ID`/`_SECRET` are configured (without them every `graph_api` pass fails as `unexpected`).
  Fetches are `calendarView/delta` rounds over the window a day wider on each side in UTC (`Prefer:
  outlook.timezone="UTC"`); the cursor is the round's `deltaLink` with the window it was made for. A changed window
  (daily), an expired link (410) and an incremental round with removals start a full round, because a removal names
  only an instance. Each series seen in a round is read by id with its instances: the master's pattern becomes the
  RRULE, a rule occurrence of the window without an instance or a cancelled one an exception date, an `exception`
  instance an override, and so is a plain occurrence whose id is in `known` (*Adapters*). Zones are mapped from Windows
  ids to IANA (`graphTimeZones.ts`), the tenant's zone when it shares the Windows id (a Prague tenant reads "Central
  Europe Standard Time" as `Europe/Prague`); an unknown one is `Etc/UTC`. Every request refuses a redirect (`redirect:
  "error"`), so the bearer token stays on Graph. A 403 is `CalendarSyncConsentRequiredError` (`needsConsent`) only for
  the account's own calendar listing or with an `insufficient_scope` challenge; any other 403 (one shared calendar or
  Event) is `GraphCalendarRequestError` (`unexpected`). Writes: `PATCH /me/events/{id}` with `If-Match` (412, 404 and
  410 are `CalendarSyncEventConflictError`), `POST /me/calendars/{id}/events` with a `transactionId` derived from
  calendar, local Event and fields; a new override is a `PATCH` of the series' occurrence at its original start, with
  the occurrence's own ETag. An Event without its own zone is written in the tenant's. An RRULE no Graph pattern
  expresses and a new override of a start the series has no occurrence at are refused
  (`GraphCalendarWriteUnsupportedError`).
- **Pass** (`calendarAccountSyncJob.ts`, task `calendarAccountSync`, key `calendar-account-sync:<accountId>`, 3
  attempts, `api`). A short read transaction reads the account, its sync mode and grant, the tracked calendars (those
  with a `calendar_remote_state` row) and the window; an account that is gone, trashed, has Calendars off or whose
  OAuth grant lacks the calendar scope is skipped. Then, with no transaction open, the credential is decrypted
  (`calendar_sync` in `credential_access_log`) and every calendar fetched. A calendar without a cursor is fetched in
  full for one year back to two years ahead (tenant zone); later fetches are incremental, except when the pass stored
  the calendar without a cursor (*Apply*, *Final*) or the adapter cannot go on from the cursor. A full fetch of a
  tracked calendar is followed by the reads of the stored Events it did not list (*Adapters*). While the account has the
  claim of a pass (*Apply*), because the last one stopped, failed or was superseded while it stored or because another
  is storing now, the fetch gets the stored refs without their ETags: a pass stores a CalDAV series with the ETag of its
  whole resource before its changed days, so that ETag does not say that the days were read. A CalDAV server without a
  sync token is then asked for every resource it lists, unless the ctag did not change. Of its answer every version that
  is stored already, by address and ETag, is left out (`withoutStoredVersions`): it could undo what was changed here and
  sent since the fetch. The claim is read after the refs, so an ETag of a pass that has not finished is not compared
  while its claim stands. Of the steps of a pass only *Final* clears the claim, so a second stop leaves it. Every other
  use of the refs keeps their ETags.
- **Apply** (`calendarSyncApply.ts`), in bounded transactions with no transaction held between them, each first taking
  the account's calendar sync guard (`calendarAccountSyncGuard.ts`, advisory lock
  `calendar-account-sync:v1:<tenant>:<account>`, at most 5 s, then the pass is skipped). *Prepare*: the account and its
  tracked calendars re-read (Calendars off or gone: skipped; tracked calendars or cursors changed since the fetch: the
  fetch is discarded), then the calendars: a new remote calendar becomes a Calendars row of `kind` `account` with its
  `account` edge and a `calendar_remote_state` row without cursor, a known one gets changed
  `remoteName`/`remoteColor`/`readOnly`, one no longer listed loses its remote state and the cleanup is queued. The
  deletions are the ones the fetch step decided, after a full fetch by its reads (*Adapters*), and the pass claims the
  account (`calendar_account_sync_state.apply_pass_id`). *Batches* of at most 25 Event operations (deletions, then
  masters, then exceptions set back to their series, then overrides): each checks that the account is live with
  Calendars on (else skipped) and still claimed by this pass (else superseded: a newer pass applies its own fetch),
  takes its calendars' share locks, re-reads its
  Events' remote state, locks the rows of their series (an attach and a pairing hold them too, so they finish first or
  see what the batch wrote; all lock a series before its exceptions, and a batch that still deadlocks, with a pairing of
  copies in several
  calendars, is run again, `retryingTransientConflicts`) and then reads the bound states of its remote ids and of the
  series its overrides name (a bound state that is new to the pass, because an attach, a pairing job or an accepted
  merge moved it since the prepare step, ends the pass as superseded before the batch writes anything; the next pass
  applies the change to the space Event), deletes the bound states of its remote ids, which belong to bindings that
  ended, and applies the Events by `(calendar, remote_id)`: a deletion is trashed and its remote state deleted, or, for
  an exception set back to its series (*Event series and occurrences*), written as the series' plain occurrence and
  reported as changed; an Event whose `base_snapshot` (fields, series, organizer, attendees, and the iCalendar UID,
  `SEQUENCE` and the account's own answer where the provider reports them) equals the fetched one writes nothing, and
  only its remote state when its href or etag changed; otherwise the fields the provider changed since the snapshot are
  written and other fields keep local edits. The `exceptionDates` of a series are merged with the ones it holds,
  as in *Write-back*: a day whose cancellation the provider refused is on them once its item was purged. Overrides
  follow their series (`seriesId`, `recurrenceId`). A new override of an occurrence that already has a
  live item here without a remote state (an event page made before the provider had one, or an earlier override set back
  to the series) takes over that item: the
  provider's fields are written onto it and its remote state stored, or, while its push is pending, only a remote
  state without an ETag whose snapshot is what the series gives the day (hidden details are those of the series' stored
  version), so that the push reads the exception and
  merges it with the change. A series whose days the provider changed takes its occurrence items without a
  remote state with it, in the transaction that writes it, in a batch as in the push that merges the change
  (`personalSeriesDays.ts`): each whose day it no longer has and that is not past is trashed as `calendarSync`, except
  one a new override of the pass takes over and one whose restore waits; a waiting change of it, or of a past one, is
  forgotten with a `calendar_change_overwritten` notification. Each Event runs in a savepoint: a `ValidationError` from
  an Event rule skips that Event. Event writes pass `allowedSystemKeys` for the provider fields and `seriesId` and no
  `systemOwnerProcess`; calendar writes pass `systemOwnerProcess: "calendar"`. An Event whose push is pending (read
  under its row lock, after the calendar's share lock) is left as it is and its push re-queued: the push merges the
  provider's change in, and when the Event is a series, its calendar keeps the cursor, for that push may keep the former
  ETag (*Write-back*). *Final*, under the same checks: the
  cursors of every calendar but one whose changes the next pass has to see again (*The binding's sync*, and a personal
  series left to its pending push), where a
  calendar the next pass has to fetch in full (*Adapters*) is stored with neither a sync token nor a ctag, also when it
  holds such a change, the re-queue of the pushes that waited for a new sign-in or grant, or for the series they are a
  day of (*Write-back*), the time from which the pass read the calendars, with the queue of the member's accounts that
  waited for it to decide a deletion (`recordPassRead`, *A deletion that is held*), the change notifications, the `ok`
  state (clearing the claim) and the resolution of the account's problem. After it, with no transaction open, the pushes
  of bound space Events that waited for a new sign-in or grant, for the member's tenant to be active or for this pass
  are queued, but for those of an Event whose copy has its deletion held, other than the trash of the whole Event, one
  transaction per space the member belongs to; a space where that fails is logged and left to the next pass. A pass that ends early (a failure, a stop, a newer
  claim, an event that became bound) keeps its committed batches and the old cursors, or none where the prepare step
  ended the mark of a held deletion, so the next pass fetches the same changes and re-applies them by remote id and
  snapshot without duplicates. The result lists the Events added, changed and cancelled and whether this was the
  account's initial sync, for notifications.
- **Write-back** (`eventPushHooks.ts`, `eventPushJob.ts`, `eventMerge.ts`). A create, a change of a provider field
  (`name`, times, `place`, `description`, `url`, `alertMinutes`, `recurrence`), a trash, a restore or a calendar edge
  change of an Event by any writer but `calendarSync` (agents' writes after their usual approval included), in or out
  of a writable tracked account calendar, records the desired state in `calendar_event_push_state` (`operation`
  `create` | `update` | `delete` | `move`, a `desired_revision` every change raises, `status` `pending` | `sent` |
  `conflict` | `failed`, `attempts`, `last_error_code`) in the write's transaction and queues `calendarEventPush` (key
  `calendar-event-push:<event>`, replaced). A companion Event is never recorded. An occurrence item the provider never
  had (no remote state, no push state) is recorded as a `create` only once a provider field differs from what its live
  series gives that day, so an event page sends nothing; its trash is still recorded as a `delete`, sent as an
  exception date of the series. One job runs per Event at a time: its first transaction takes the push's
  lease (`lease_id`, `lease_until`: the adapter deadline plus 8 min; an expired one is taken over), and a job that
  finds it held is queued again for the lease's end; the holder ends the lease when it settles and queues a change
  recorded meanwhile at once. The job decides from the Event, its remote state and its calendar, with
  no transaction open calls the adapter, and stores each result in its own transaction under the account's guard and
  the Event's locks, setting the status only while its revision is current. A created provider Event that a pass
  gave an Event of its own between the write and the store trashes that one only when it has no push state (nothing
  here changed it); otherwise the push is `conflict` and both stay. What it sends: the Event's fields, of
  an Event the provider has already only the changed ones (*Partial writes*), a
  timed Event without a zone in the tenant's, a `recurrence` rule as its RRULE; a new override as a change of its
  series' occurrence (`seriesRef`), whose original start is its `recurrenceId` or, without one, its `occurrenceDate` at
  the time the series starts; a cancelled occurrence the provider never had as an override as an exception date
  of its series at its cancelled start (`cancelledStartOf`: the regular occurrence at the series' own time, else exactly
  the start it names); once the provider has it, that start is also added to the `exceptionDates` the stored series holds
  by then.
  After a push the sent fields are the new `base_snapshot`, so the next fetch of them is no change; a create stores the
  UID the provider answered in it. A create of a restored exception at its regular start also stores its `occurrenceDate`.
  A create and a move by `moveEvent` store what they wrote in one transaction under the account's guard, and the personal
  Event then alone owns the remote event: a personal Event the sync made of it is removed as above, and a binding a pass
  made of it ends with its handover, with the bound states of the remote event and of its exceptions. When an exception's
  state went, the calendar loses its cursor, a running pass its claim, and a sync of the account is queued. A move to another calendar of the account is the adapter's `moveEvent` (Google) and
  then the changes, otherwise a
  delete and a create with the Event's remote id as UID; across accounts a delete and a create; a series or an
  override is not moved (`failed`, `moveUnsupported`). A refused conditional write reads the provider's version
  (`getEvent`) and merges per field against the base: the local value where the provider left it, the provider's
  where it changed; a field changed on both sides to different values takes the provider's and writes one
  `calendar_change_overwritten` notification (category `calendarChanges`, deduped by the provider's version).
  `exceptionDates` are never such a field: the result is the provider's list with the days added here since the base and
  without the days removed here since then, each regular one at the merged start time (`mergeExceptionDates`); only when the
  provider's rule replaces one changed here, or it ended the series, its list stands alone. The
  merge is applied here as `calendarSync`, then pushed once more; a second refusal is `conflict`. The version read and
  the one written are stored with their ETag, unless `getEvent` marked the series (`hasUnreadOverrides`, *Adapters*): then
  the content is stored with the ETag the state has by then. So the next pass reads the resource with its days, a push of
  one of them is refused and waits as below, and a further push of the series merges once more, which tells no lost
  change again. A provider deletion
  wins over a local change: the Event is trashed, or, as an exception set back to its series, takes the series' content.
  A refused write of one day of a series, a new override or an exception date, means that the series changed at the
  provider, another day of it sent a moment ago included, that on CalDAV a push of the series merged since the last
  pass, or that the day has a change of its own there which no pass
  has read: Google and Microsoft keep a version per occurrence, so their adapters read it before they make an override
  and refuse to replace one, and the CalDAV adapter looks for it in the resource it is about to write (after a pass that
  stopped between the series and the day, or for a day that an Event rule refuses, the stored ETag is the resource's
  own). The attempt is counted, the push stays `pending` as
  `seriesChanged` and a sync of the account is queued; the version the refusal shows is not stored, so the pass still
  finds what changed. The next applied pass queues the push again, and the write is built from the series as stored
  then, or merged with the exception the pass brought. A new override, no restore, that the provider cannot write
  because its series has no such occurrence waits the same way for one pass, which may take the day off here too; it is
  `failed` (`unsupported`) only when it is refused again after an applied pass that began to read the calendars after
  the change first had to wait (`seriesRead`), and otherwise goes on waiting. A pass that met a pending push of the
  series itself is none, for it left the provider's series to that push.
  When the series lacks the day by then (`hasOccurrenceAt`) or is gone, nothing is sent: a cancellation is done,
  and a change is settled with the `calendar_change_overwritten` notification. The restore of a day (`restoredDay`,
  `restoredDayRefused` once refused) is sent all the same while there is a series, also when that lacks the day; with the
  series gone it is told and settled as a change is, also when the day differs from its series in nothing. A
  cancellation recorded while the restore waits takes its place, and nothing is sent when the series lacks the day. A
  cancellation or a new override is a `conflict`, with nothing sent, when another live Event here holds the provider's
  exception of that day, which it would delete or replace. A new ETag stored for the series, and in a space each push that
  stores the series, starts the count of its waiting days again, so any number of them gets through; the fifth refusal
  without one is a `conflict`, and a provider failure since the first refusal counts as one of the five. A provider or
  unexpected failure is retried by the queue and is `failed` after 5 attempts; any other write the provider cannot
  represent is `failed` (`unsupported`) at once; a refused credential or grant keeps the push pending,
  records the account's status and Semp problem as a failed pass does,
  and waits for a pass that reaches the provider. Limits of the days of a series, in a space as well:
  - On CalDAV the days of a series share one version, so several changed days of it are sent one per pass.
  - On CalDAV the trash of a day that has a version of its own there which no pass has read waits for the pass too. That
    brings the day as a new item, and the trash then ends as `conflict` with nothing sent. After a pass that stopped
    between the series and the day, the stored ETag is the one of the resource, so the trash is sent at once: the
    override stays there beside the excluded day, and the next pass that reads it brings it as a new item.
  - On CalDAV a day whose version there no pass can bring, for an Event rule refuses it, keeps that version: a change of
    the day here ends as `conflict` with nothing sent, or as `failed` (`invalidEvent` in a space, `unexpected` in a
    personal calendar) when a pass read the version again while the change waited.
  - On a CalDAV server without a sync token a day that a stopped pass left unread stays unread until its resource
    changes again, and a change of it here ends as `conflict` with nothing sent, in two orders of events: the server
    lists the resource and does not answer it in the next pass; or a pass that had fetched before the member changed the
    day begins to store after the stopped one stored the series, finishes and so clears the claim.
  - Of two resources with one UID in a CalDAV calendar the app shows one. Without a sync token a change of the other one
    is not shown while the first is there; with a sync token a change of the other one alone makes the app show that
    one, for a series only when the full fetch does not read the first. Nothing is removed at the provider.
  - A series with no day in the sync window is read by no pass on a CalDAV server with a sync token. After a push of the
    series that merged, or after the pass that read it alone when the member moved it out of the window, a push of a day
    without a stored version of its own therefore ends as `conflict` with nothing sent, while the resource holds live
    overrides. The same holds while the server leaves the series out of its answers.
  - A push that stops between the provider's write of a new override and the store of its state leaves the override to
    the next pass. When the day is changed back to its series before that pass, a space sends nothing and the pass
    brings the written change back to the item. When the item is trashed and the push of the trash runs before that
    pass, Google may keep the override next to the excluded day, and the pass brings it as a new item. The same holds
    for a day changed at Google that is trashed here before a pass has read the change.
  - In a personal calendar an edit made on a past day after its series lost it is sent where the provider takes it.
- **Change notifications** (`calendarChangeNotifications.ts`), collected over the batches and written in the apply's
  final transaction; a pass that ends early writes none of them. Outside the
  account's initial sync, the Events added, cancelled, or changed in `name`, date, time, `timeZone` or `place` in a
  calendar that was tracked before the pass and has `notify` on become `calendar_event_added`, `calendar_event_changed`
  or `calendar_event_cancelled` (category `calendarChanges`, preference `calendarChanges`), one per Event, or one
  `calendar_event_changed` summary per calendar when a pass has more than three. A change that leaves those fields as
  the Event already had them locally (the echo of a local edit) is not notified. The copy names the organizer unless
  it is one of the account's addresses or has no name. The dedupe instance is the kind plus the provider's etag (else, and
  for a series whose answer is marked `hasUnreadOverrides`, a hash of the snapshot; for an exception set back to its
  series `reset:` and the etag it had), so a replay writes nothing new. One notification does not depend on `notify`
  (`seriesSplit.ts`): when a pass applies to a space a version of the source's series that ends earlier than the one
  before, and brings a new series of that calendar that starts after the last day left and at most a week after the
  first day lost, somebody split the series at the provider. The new series is a personal Event and bound to no space
  Event, so the source's member gets one `calendar_event_changed` that says so and links to it. A split whose new series
  comes with a later pass is not told. The APNs payload carries `event_id` (not for a summary), `calendar_id` and, for a
  change of a space Event (`calendar_change_overwritten` of the bound push), `space_id`: the notification is in the
  member's personal tenant, the Event in that space.
- **Invitations** (`syncedInvitations.ts`, `invitationRespondJob.ts`). In the apply batch that wrote its Event,
  after the batch's Event writes, a master or single Event the pass wrote or whose snapshot changed, whose organizer
  is not one of the account's addresses (`Mailboxes.addresses`, a password account's login name) and in which the account attends with
  NEEDS-ACTION (the provider's own report: Google's `self` attendee, Graph's `responseStatus`; else the attendee with
  an account address, no `PARTSTAT` counting as NEEDS-ACTION) gets an Invitations row (`kind` `invite`, `status`
  `pending`, `uid` the provider's iCalendar UID, `sequence`) linked to the Event, the account and the Event's
  calendar, under the same `UID` advisory lock as the iMIP ingest. An invitation of that `UID` that an e-mail
  delivered and no Event holds yet is adopted instead. Its `calendar_invitation` notification is deduped per
  invitation and `SEQUENCE` (`sequence:<n>`), is not written in the account's initial sync, and replaces the
  Event's added or changed notice. The invitation's fields follow the Event; NEEDS-ACTION at a higher `SEQUENCE`
  makes an answered invitation pending and notifies it again; a pending one the account answered at the provider
  takes that answer. An Event the provider deletes cancels its pending, accepted or tentative invitation (a
  declined one stays declined, since Graph removes a declined meeting). Answering an invitation whose Event an
  account calendar holds (`POST /api/calendar/invitations/:id/respond`) writes only the invitation's `status` and
  `respondedAt` and queues `calendarInvitationRespond` (key `calendar-invitation-respond:<invitation>`, replaced,
  5 attempts, `api`) in that transaction; the Event is left to the provider, and an Event the provider no longer
  has answers 409. The job, with no transaction open, calls the adapter's `respondToInvitation`: Google patches the
  account's attendee `responseStatus` (`attendeesOmitted`, `sendUpdates=all`), Graph posts `accept`,
  `tentativelyAccept` or `decline` with `sendResponse`, CalDAV writes the attendee's `PARTSTAT` (`If-Match`) for the
  server's scheduling to reply; no iTIP e-mail is sent. Success queues a pass. An Event the provider no longer has,
  one without the account as an attendee, or the last failed attempt makes the invitation pending again, while it
  still holds that answer; a refused credential or grant also records the account's status and Semp problem.
- **Attendance** (`eventAttendanceRouteHandlers.ts`). This and *Invitees* describe an Event of a person. In a space,
  attendance is read from the member's own copy when their account attends the meeting, else from
  `event_calendar_facts`. `canInvite` and `canRemove` are the member's by *Calendar bindings* (*Who changes the
  guests*); `respond` stores the member's `response` (*An attendee's reply*). The provider is the only writer of a synced meeting's
  attendance: it is read from `base_snapshot` at request time, never written as `people` edges (every attendee would
  need a People item, and the sync and the user would both write the user's edges) nor copied into a table of its own
  (a second copy of the snapshot to keep current on every pass), and an occurrence's answer is held only by the
  provider. The apps show the answer they sent until a read returns it.
  `GET /api/calendar/events/:id/attendance` (`:id` an Event id or a virtual occurrence `<seriesId>@<date>`, which reads
  the provider override of that day when the series has one as an Event, else the series) answers the organizer and the
  attendees of the Event's `base_snapshot` (without the organizer's own attendee entry), each attendee's `status`
  (`accepted` | `tentative` | `declined` | `needsAction`, `null` for any other value), `isSelf` for the account's
  addresses, `canRespond` (someone else organizes, the account attends, the calendar is not read-only) and `recurring`.
  An Event outside an account calendar has an empty attendance; another tenant's id, or a day the series' rule does not
  have, answers 404. `POST /api/calendar/events/:id/attendance/respond` (`{ response, onlyOccurrence? }`; 409 unless
  `canRespond`, 400 for `onlyOccurrence` on an id that names no occurrence) finds or creates the meeting's invitation as
  the apply does (also for a meeting already answered, holding that answer, without a notification). For the whole
  meeting it answers that invitation as the invitation respond route does, sending again an answer the invitation
  holds when the provider shows another one; for one occurrence it queues `calendarInvitationRespond` with the
  occurrence's `recurrenceId` (key `calendar-invitation-respond:<invitation>:<recurrenceId>`) and leaves the
  invitation's status alone. That job answers only the occurrence (CalDAV: the attendee's `PARTSTAT` in the override of
  that `RECURRENCE-ID`, added as a copy of the master when missing; Google and Graph: the series' instance at that
  original start) and, when given up, withdraws nothing. 202 when an answer was queued, 200 when the meeting already
  held it. A CalDAV participant's address is its `mailto:` value, else its `EMAIL` parameter (iCloud sends a principal
  path as the value).
- **Invitees** (`eventAttendanceRouteHandlers.ts`, `sync/attendeesChangeJob.ts`, `sync/boundAttendeesChangeJob.ts`,
  `sync/attendeeRights.ts`). Attendees
  of an Event in an account calendar are changed only at its provider, which sends the invitations, and nothing is
  stored until the next pass brings the list back; an iMIP message from a mailbox would be a second organizer message
  of the same `UID`, so the invitee would get two invitations and the provider would never list them. The attendance also answers
  `canInvite`, `canRemove` and each attendee's `personId` (the live People item of that address in
  `person_email_index`). The organizer (one of the account's addresses, or none) may invite and remove; a guest may
  invite on Google unless `guestsCanInviteOthers` is false and on Microsoft (a forward), never on CalDAV, and never
  removes; a read-only calendar allows neither. `POST /api/calendar/events/:id/attendance/invitees`
  (`{ add?: [{ email, name?, personId? }], remove?: [email], onlyOccurrence?, mailboxId? }`, at least one address,
  at most 50 in each list) on an Event in an account calendar answers 409 for a change the rights refuse, else queues
  `calendarAttendeesChange`
  (queue `calendar-attendees:<series or single Event>`, 5 attempts, `api`; `recurrenceId` for `onlyOccurrence`) and
  answers 202. The job rechecks the rights and calls the adapter's `changeAttendees` with no transaction open: CalDAV
  adds or removes `ATTENDEE` lines (and an `ORGANIZER` when the Event has none) with `If-Match`, Google patches
  `attendees` with `sendUpdates=all` and `If-Match`, Graph patches `attendees` as the organizer and posts `forward` as
  a guest. Success queues a pass; a refused change or an Event the provider no longer has is given up at once, an
  Event not at the provider yet and provider failures are retried; nothing is stored. An Event outside an account
  calendar has the invitations of its `people` edges as its attendance (organizer the tenant's own person, `canInvite`
  and `canRemove` true) and the same route invites a People item at one of its addresses from a mailbox
  (`changeEventInvitees`, 400 `personRequired` without one, 400 `oneAddressPerPerson` for a person named at two
  addresses, 400 `mailboxRequired` when several mailboxes could send) or
  withdraws an invitation with a CANCEL; it answers 200. The mailbox invitation routes of `people` refuse an Event in an
  account calendar with 409 `syncedEvent`.
- **Status.** `calendar_account_sync_state` (`status` `ok` | `error` | `never` | `needsReauthorization` |
  `needsConsent`, `last_successful_sync_at`, `failing_since`, `last_error_code`, `initial_sync_completed_at`,
  `manual_sync_requested_at`, `last_pass_read_since`, `apply_pass_id`). `calendarStatusOf` derives the rows'
  `calendarStatus`: `off` with Calendars off, `needsConsent` while the OAuth grant lacks the calendar scope, else the
  stored status (`never` without a row). A failed pass records, under the guard and only while Calendars is on,
  `needsReauthorization` for a refused credential (or none stored), `needsConsent` for a refused calendar grant,
  otherwise `error` with the provider's code, `timeout` or `unexpected`, and raises the account's Semp problem
  `calendarSyncError` (`calendar:<account>`, category `mail`, critical for the first two). Calendars and Events stay as
  they were. Only `error` is rethrown for the queue's retry.
- **Triggers.** An account created with Calendars on or switched on queues a pass; the sweep
  `calendarAccountSyncSweep` (every 5 min) queues every account with Calendars on without a state row, `never` or
  `error`, or `ok` and last synced 4 min ago or more; a `needsReauthorization` or `needsConsent` account is left out
  until a new sign-in (a replaced password or OAuth grant) sets it back to `never` and queues its pass;
  `POST /api/accounts/:id/calendars/sync` (202 `{ id, queued: true, runAt }`, 404 for another tenant's or an unknown id, 409 `calendars_disabled`) queues one, at most one per 15 s per account and never
  dropping a request: `manual_sync_requested_at` is the run time of the latest requested pass, decided by one upsert
  under the account row's share lock. With none in the last 15 s the pass runs now; a request inside the window of a
  pass that started queues one at the window's end; while that one is still ahead it serves the request too. The
  deferred pass is queued under the account's job key with that `run_at` and `jobKeyMode` `preserve_run_at`, so a pass
  already waiting keeps its earlier time. Neither lock is waited for longer than 50 ms: while another writer holds
  one, the request queues the pass now without recording itself. CalDAV accounts (`imap`) have
  no provider push: the sweep and the app's foreground call of that route are their only triggers.
- **Push channels** (`calendarPushChannelsJob.ts`, task `calendarPushChannels`, key
  `calendar-push-channels:<account>`, 3 attempts, `api`; sweep `calendarPushChannelsSweep` hourly).
  `calendar_push_channels` holds a Google `events.watch` channel per tracked calendar of a `gmail_api` account (`googleChannels.ts`: a server
  chosen UUID, a random 32-byte token, 7 days asked for) and one Graph subscription on `/me/events` per `graph_api`
  account (`graphCalendarSubscriptions.ts`: `created,updated,deleted`, a random `clientState`, 4230 minutes). The
  table is left out of the tenant export. A channel is wanted while Calendars is on, the grant covers calendars, the
  last pass ended `ok` and the API queue's runtime (`setCalendarPushRuntime`) has the provider's webhook URL; each
  provider call and its row write are their own step, with no transaction open across the call. Within a day of its
  expiry a Google channel is replaced (the new one first, then the old one stopped) and a Graph subscription extended
  (a 404 subscribes anew). Every unwanted channel, also an older duplicate, is stopped and its row deleted even when
  the stop fails, since the provider ends it at its expiry. Switching Calendars off queues the account's maintenance;
  removing the account deletes its rows in the removal transaction and stops them after the commit with the refresh
  token read before the credential went, before the mail cleanup can revoke the Google grant.
- **Webhooks** (`calendarWebhookHandlers.ts` in the API, `calendarPushNotifications.ts`). `POST
  /api/calendar/google/webhook` and `POST /api/calendar/graph/webhook` are public. The channel id names the tenant
  through `route_google_calendar_channel` / `route_graph_calendar_subscription` (an id in more than one tenant names
  none); inside that tenant the stored secret is compared in constant time (against a dummy when nothing is stored)
  and a match queues `calendar-account-sync:<account>`. They never fetch. Google: 200 when accepted (a `sync` message
  queues nothing), the same empty 404 for an unknown channel, a wrong or missing token or a malformed id, 413 over
  16 KiB. Graph: the `validationToken` handshake echoed as `text/plain` first, then 202 for every batch (at most 100
  notifications, 256 KiB), rejected notifications logged and dropped.
- **Off and removal** (`calendarAccountSyncLifecycle.ts`). Switching Calendars off (`mail/mailboxServiceHooks.ts`) or
  removing the account (`removeMailbox`) deletes the state row and every `calendar_remote_state` row of the account,
  resolves the problem as `sourceDeleted` and queues `calendarAccountCleanup` (key
  `calendar-account-cleanup:<account>`). Untracked calendars are no longer touched by a pass. The cleanup trashes, per
  committed chunk under the guard, the live Events of the account's untracked calendars with their remote state, then
  each calendar. Switching Calendars on again syncs the account anew into new calendars.
- **Lock order.** The Calendars switch: calendar sync guard (at most 15 s, then 409 `calendar_sync_busy`) before the
  Mailboxes row; with a Mail switch in the same write, mailbox sync guard → calendar sync guard → mail sync state row
  → Mailboxes row, the order a removal takes them in. Each apply step: guard → state row → calendar rows → Event rows. A
  cleanup chunk: guard → Event rows → calendar row.

### Reminders and resync pushes

- `enqueueRemindersResync` (`calendar/remindersResync.ts`) and `enqueueSleepResync` (`sleep/sleepResync.ts`) enqueue one
  debounced job per tenant (`reminders-resync:<tenantId>` / `sleep-resync:<tenantId>`, `jobKeyMode: "replace"`, run
  time +30 s) on the write's own client, from hooks registered last (`calendar/remindersResyncHooks.ts`,
  `sleep/sleepWriteHooks.ts`).
- The reminders feed (`GET /api/calendar/reminders`, `calendar/remindersFeedRouteHandler.ts`) lists stored rows and
  the occurrences of raw-rule series; the virtual occurrences of a `recurrence` series are not listed. Its candidate
  read reaches past the requested window by the longest alert plus travel time the Events write rules allow, so an
  Event that far after the window still reminds within it. An Event whose `cancelled` is set is not listed, nor is a
  virtual occurrence of such a series; a stored occurrence follows its own `cancelled`.
- Reminders hooks fire on a value change of `date`, `endDate`, `timeFrom`, `alertMinutes`, `travelMinutes`,
  `notifications`, `alarm`, `status`, `timeZone`, `recurrenceRule`, `exceptionDates`, `cancelled` on Events/Tasks (judged against the hook context's `previous`), on calendar `notify`, on
  tenant `timezone`, and on trash/restore. Defaults and transform-set `null`s on create are not changes.
- Payload is `{ tenantId }` only; the handler checks it against the envelope tenant and sends a silent APNs push to
  active `ios` registrations, writing no `notifications` rows. In a personal tenant these are the user's; in a space
  they are those of every `active` member.
- In the space form (`/api/spaces/<id>/api/calendar/reminders`, `read`) the feed lists the space's Events and Tasks
  with the reading member's own personal values of `alertMinutes`, `travelMinutes`, `notifications` and `alarm`
  (`projectPersonalValues`), and leaves out the events of a calendar whose `notify` value for that member is off.
- Concurrent writes of one tenant serialize on the job key in `graphile_worker.add_job`; a resulting `40P01` is the
  accepted residual, retried with the request's transaction by the HTTP adapter.

### Calendar tools over MCP

- Calendar tools declare `mcp: { humanHandlerExport }`; `calendar.write` must be in the credential's capability list.
- A run credential's call of a `requiresApproval` tool files a `moduleTool` approval request (error -32001) and runs on
  approval as an agent writer (`agentRunId`, project grants apply). A human session runs the human handler at once as
  `{ writerKind: "agent", externalClient: true }`.

## Tasks

### Pre-write transform

`tasks/taskPreWriteTransform.ts` (registered under `TASKS_MODULE_ID`) judges the resulting state:

- `name`, when sent, is non-blank. `status`, when sent, is a non-empty string; a create without it gets `notDone`.
  Every task has a status; readers do not branch on a missing one.
- `date` is `null`/`""` (off) or an existing `YYYY-MM-DD`. Times are normalized by `normalizeWallClockTime`
  (`timeTo` accepts `24:00`). A start time needs a date; an end time needs a later start time.
- A one-off `notDone` task written with a `date` before today (tenant zone) lands on today at once, as the nightly
  rollover would have moved it: `date` today with the time it was given, `since`/`sinceTime` keep the planned day and
  time (an existing `since` stays), so the days in between read as not done. Done, `wontDo` and series tasks keep their date, as does a
  task in a live host Event (`rollPastDate` in `tasks/taskPreWriteTransform.ts`).
- Switching the date off clears `timeFrom`, `timeTo`, `time` in the same write. Rules run on update only when the patch
  names a key they read. `time` is derived by `deriveTaskTime`.
- Completion (`completedOn`, `completedAt`) and `since`/`sinceTime` (first-planned-day rule, `tasks/taskSinceRule.ts`)
  are computed with the tenant zone and clock inside the real write. Proposal preparation marks an implicit
  `completedOn` as deferred and fabricates no system values.

### The trail of a task

- `Tasks.sinceTime` holds the trail next to the first planned time (`from`, `to`): `segments` (a time from a day on,
  the last choice wins: a segment replaces the segments from its day on) and `log` (the newest 100 changes: `date`,
  `time`, `reopened`, `hosted`, `unhosted`). The old `{ from, to }` shape is a trail with nothing else
  (`tasks/taskTrail.ts`). No schema or seed change carries it.
- The Tasks transform records a user's or agent's change of the time of a task on a chain (it has a `since`) as a
  segment from its `date` (the day it is planned for after the write) on, and its change of `date` and its reopening
  in the log. A write that names
  `sinceTime` itself (`PUT /api/tasks/:id/day-time/:day`, the Tasks process) and system writes are left alone.
- `PUT /api/tasks/:id/day-time/:day` sets the time of a day of the chain, from its `since` to today in the tenant's
  zone (`null` is all day), and of every later day;
  the task's own time follows when the task is open (not `done` or `wontDo`) and its display day is that day or later.
  A closed task keeps its time; only its trail changes.
- A host-event edge change notes the Event in the log in the write of the host state. The trace source gives each
  trace the time that applied on its day.
- A reopened `done`/`wontDo` task goes back to today (`date`, from the day it was first planned for).

### Recurring task series

- One `task_recurrence` row per series (`series_id`, `anchor_date`, `template`, `item_id` = current open instance,
  overwritten on advance). `seriesId`, `occurrenceDate`, `recurrence` are system-owned Tasks properties written only
  by the Tasks module (`tasks/taskRecurrenceOwner.ts`, `tasks/taskRecurrenceStore.ts`).
- **Lock order:** item rows first, then `task_recurrence`.
- A generic patch of `recurrence` is a registered module update command: the item is checked first, then the series
  reserved; an agent's change or end of an active series is deferred for approval; the projection contributes the
  series state to the approval snapshot.
- A series is trashed, restored and purged as one cascade through `registerItemCascadeExpansion`
  (`tasks/taskSeriesTrash.ts`, walked by `collectCascadeRows`). Delete/restore/purge pre-lock hooks lock every
  instance `FOR UPDATE` in id order, then the series row, repeating until stable. While trashed the rule is inactive;
  `task_recurrence.trashed_active_item_id` records which instance gets it back on restore.
- `registerItemDeleteImpactReader` lets Tasks report `seriesInstanceCount`, `attachmentCount`, `hostEventCount` in the
  delete preview and the `item.delete` approval snapshot, counting only what the reader may read.

### Habits

- A habit is a recurring series the person tracks, stored in `task_habits` (one row per person and `series_id`:
  `enabled_on`, `ended_on`, `schedule_epochs`), not as an item property: restarting a series gives it a new `series_id`, and a rule
  edit overwrites the rule in `task_recurrence`, so the habit keeps its own record. The Tasks module writes it
  (`tasks/taskHabitStore.ts`) directly like `task_recurrence`; enabling, ending and a schedule change hold the series
  row lock after the current occurrence item. The end of a membership deletes the member's rows without that lock, and
  a share or a return moves the owner's rows (`projectTransfer/parts/habits.ts`).
- `schedule_epochs` lists the schedules the series followed, each from a day on. The first starts on the series'
  `anchor_date`, so a series turned into a habit has its history from its start under the schedule it has then.
  `replaceTaskRecurrenceRule` starts a new epoch on today (tenant zone) while the habit runs, and
  `deactivateTaskRecurrenceSeries` sets `ended_on`.
- Days are derived on read (`tasks/habitStats.ts`), never stored: a day is scheduled when its epoch's rule gives it
  and the series did not skip it (`skipped_dates`), or when a stored occurrence holds it. A day that is not scheduled
  is absent and counts for nothing. Of a scheduled day: `done` is done, `wontDo` is skipped (neither extends nor
  breaks a streak), a past day with no completion is `missed` whether or not a `missed` occurrence was stored (the
  nightly close stores only the latest), and the latest scheduled day stays `pending` while its occurrence is open.
  A floating series is scheduled only by its stored occurrences.
- In a space each member tracks their own, with the habit routes of the space at the level `read`. The days counted
  are the completions of the shared task, whoever made them, in the space's time zone. Whether the member has Habits
  switched on is read in their personal tenant, in a transaction of its own that ends before the space's. A schedule
  change and the end of a series apply to every member's habit of it.
- A share moves the owner's habits of the series that move into the space, and the return brings the owner's back
  (`projectTransfer/parts/habits.ts`); those of other members end with their memberships.
- A habit is listed while one of its occurrences is not trashed or its series row is active. `GET /api/habits` and
  `GET /api/habits/:seriesId` return `days` for the last 1 to 400 requested days and stats over at most 3660 days.

### The task tree

- A task sits under at most one parent task through the self relation `Tasks.subtasks` (side A, the parent) /
  `Tasks.parent` (side B, single-valued), seeded in `seedTenDatabases.ts`. A tree has at most `TASK_TREE_MAX_DEPTH`
  (10) levels (`tasks/taskTree.ts`).
- **Guard** (`tasks/taskTreeGuard.ts`, a relation edge write hook and delete hook). For every writer and both sides it
  takes the relation definition's lock, then the tenant's task tree advisory lock, then locks both tasks `FOR SHARE`
  in id order, and refuses a task under itself (`taskParentSelf`), a task of a recurring series as parent or subtask
  (`taskRecurringNotNestable`), a cycle (`taskParentCycle`) and a tree past the cap (`taskDepthExceeded`), measured on
  the stored tree, trashed tasks included.
- **No recurrence in a tree.** `applyRecurrenceCommand` refuses to start a series for a task with a parent or a
  subtask (`taskTreeNotRecurring`). It runs under the task's row lock, which the guard's `FOR SHARE` waits for, so
  the two checks cannot both pass.
- **Trash.** The Tasks cascade expansion (`tasks/taskTreeCascade.ts`) adds the series instances
  (*Recurring task series*) and every task below the root, so trashing a parent trashes its subtree under one
  `deletedAt` and restoring it brings back what was trashed with it. A subtask trashed alone leaves its parent; edges
  stay. Delete, restore and purge take the task tree lock shared before the series pre-lock hook locks any task.
- **Completion.** An item update hook sets each live subtask that is neither `done` nor `wontDo` to `done`, on the
  parent's completion day and as the parent's writer, when the parent becomes `done`; each subtask's write runs the
  hook again, so the whole subtree completes. Reopening a parent changes no subtask. A write that sets `done` takes
  the task tree lock shared in an update pre-lock hook, before it locks the task, so the subtasks it completes cannot
  move under it.

### Host Events (task in event)

- `hiddenUntil` and `effectiveDate` are stored, computed by the pure `computeTaskHostState`
  (`tasks/taskHostEventState.ts`), and recomputed by `recomputeTaskHostState` in the transaction of the write that
  makes them stale: a `hostEvents` edge change, an Event schedule update (tasks in id order), the Tasks transform on
  `date`. Time passing is not a trigger; readers compare `hiddenUntil` with the clock.
- The recompute locks the task row and reads the Events without a lock (the routes lock task then edge; Event updates
  lock Event then tasks). Only the Event an edge change names in the task's trail is held `FOR KEY SHARE`, which no
  update of the Event waits for.
- Trashing an Event recomputes its hosted tasks and keeps the edges. Restoring an Event locks every hosted task row
  (id order) and then deletes their `hostedTasks` edges as the Tasks process; the task is not put back.
- A task is done in an Event through its `completedInEvent` edge: written by the status hook when the task is
  completed while its last live dated host Event has not ended, or by
  `PUT /api/tasks/:id/completed-in-event/:eventId`, which completes it in one of its host Events, ended or not,
  replacing any edge to another Event, in the status write's
  transaction. A completion in an Event of another tenant is a pointer instead of an edge; the hook writes no edge
  beside it. Reopening a personal task removes it; a space's task keeps it until its project returns, which drops it.
  A task completed without the edge, from its own row on whatever day, reads `doneElsewhere` with that
  day in every Event it sits in; a `done` task with neither the edge nor a completion day reads `done` in each
  (`tasks/taskStateInEvent.ts`).

### Nightly rollover

- `core.tasksDayRollover` (`tasks/tasksDayRolloverAction.ts`) runs at 00:00 tenant time. Candidates: live `notDone`
  non-series tasks whose effective day is before today, not hidden, not completed in an Event, and not already in the
  result state (today, no times).
- `rolloverTaskWithClient` (`chokePoint/itemWrites.ts`) is the only system write of `date`/`timeFrom`/`timeTo`.
- Two passes of 100-row chunks (`SKIP LOCKED`, then waiting `FOR UPDATE`), each capped by
  `MAX_SWEEP_CHUNKS_PER_TENANT`.
- Recurring series: a pure SQL predicate preselects due series; the item-then-series transaction recomputes through
  the TypeScript recurrence owner and writes `missed` through a status-only handover; an existing latest occurrence is
  reserved `NOWAIT`, and so is the series' current task before an occurrence is created (55P03 rolls back the occurrence for
  retry). The series therefore never leaves a task while a member writes own values on it.
- The advance, the skip and the nightly close pass over the `skipped_dates` of a series, so none of them stores such a
  day. A skipped date is a day that was cancelled, or one whose stored task is in another tenant after its project was
  shared. A series started again has none of its predecessor's.

### Manual order

- `manualOrder` is a user-owned number of a task: its place among the tasks of its day, lower first. The mobile Tasks list sorts
  the tasks of a day by it, the tasks without one after those with one (by start time, then title). Moving a task
  writes it, and the task's `date` with it when the move puts the task on another day, in one patch through the
  choke point. The server reads it nowhere. In a personal tenant a series does not copy it to the next occurrence; in a
  space it is a member's own value, copied to the occurrences of a series with the others (*Recurrence model*).

### Value-link inheritance

Link rules declared in the `systemDatabases` manifest (engine: [data-model-and-writes.md](data-model-and-writes.md)):

| Rule | Source → target | Via |
|------|-----------------|-----|
| `taskProjectFromEvent` / `taskPeopleFromEvent` | Events `project`/`people` → Tasks | `Tasks.sourceEvents` |
| `transcriptProjectFromEvent` / `transcriptPeopleFromEvent` | Events → Transcripts | `Transcripts.event` |
| `transcriptCompanyFromProject` | Projects `company` → Transcripts | `Transcripts.project` |
| `fileProjectsFromTasks` | Tasks `project` → `Files.projects` (union) | `Files.tasks` |

- People rules use `valueFilter: { omit: { databaseKey: "systemSettings", propertyKey: "selfPerson" } }`. Copies lock
  the System settings row `FOR SHARE`; `setSelfPersonId` (`selfPerson.ts`) and other writers of the relation lock it
  `FOR UPDATE` and queue recomputation.
- Rules run in whichever process writes the via edge (`alldots-transcribe`, `alldots-api`, `alldots-agents`); later
  source changes go through `valueLinksPropagate` (`api` affinity). Only live sources are copied.
- Removing the via edge detaches that Event from the target's links in any state (`tasks/taskSourceEventLinkDetach.ts`,
  `transcription/transcriptCompanyLinkRelease.ts`); removing a transcript's Event also deletes its `company` link.
- A file holds one link per property: the first rule that links it (`fileProjectFromThread` or `fileProjectsFromTasks`)
  keeps it.

## Event trash: lock order

The Event delete hooks' order in the `itemDeleteHooks` list of `domainWriteHooks.ts` is part of the contract. Before
them, `accountCalendarEventDeletePreLockHook` locks an account calendar's row `FOR SHARE` before the Event's row, and
`accountCalendarEventDeleteHook` runs first and reads `readOnly` under that lock.

1. `valueLinkSourceDeleteHook`: locks the Tasks rows whose links the Event feeds (id order, `FOR UPDATE OF i`), then
   the links via `deleteValueLinkSourcesBySourceItem` ordered by item id, rule catalog position (`loadLinkRules`), link
   id.
2. `transcriptCompanyLinkReleaseItemDeleteHook`: each linked transcript's `company` link, last.
3. `eventHostedTasksDeleteHook` (`tasks/eventHostedTasksHooks.ts`): remaining hosted task rows.

A new delete hook that locks a row whose links the detach takes must take it in or before step 1. Transcript rows are
never locked by an Event trash (it must not wait for an open transcription match).

## Journal

- One live entry per `type` + `period`, reserved by a row in the choke point's `idempotency_keys` table, keyed by the
  private function shared with `getOrCreateJournalItem` (`journal/journalStore.ts`). The Journal module is the only
  module that writes such a row outside the choke point, for restore and merge only.
- Restore (`journal/journalRestoreHook.ts`, `repointJournalPeriodReservation`): takes the reservation with a no-op
  `INSERT … ON CONFLICT DO UPDATE`, refuses with `409` (`details.liveItemId`) when another live entry holds the period,
  else repoints it. No peer item row is locked.
- Duplicate merge (`journal/mergeJournalDuplicates.ts`, `lockJournalDuplicatePair`): requires a managed transaction;
  **lock order** reservation row, then both entries `FOR UPDATE`; the older entry survives. The duplicate's page is
  appended (`insertPageMarkdown`, origin `system`), user-owned edges move through `moveRelationEdgesWithClient`
  (`chokePoint/relationOps.ts`), `events` is rewritten by `syncJournalEventLinks`, `journalDay` by the Inbox owner
  (`inbox/moveJournalDayEdges.ts`), and the duplicate is trashed. An edge the survivor already holds is deleted from
  the duplicate, never refused. Refused edges are returned (`refusedEdges`) and logged after commit with ids, `code`,
  `field` only.
- Assistant access: `page.ensureJournalPeriod` creates or returns a period entry (needs Journal `write`, no approval);
  `page.mergeJournalDuplicates` is destructive and approval-gated for agents, its projection (`journal_merge`) pins the
  exact pair and the replay throws `ConflictError` if the merged pair differs.
- Undoing a confirmed journal-entry card removes its inserted blocks and its recorded edge (`writeRecordedEdge`), and
  never trashes the day.

## Sleep

- Sleep settings, plans and night exceptions are three sensitive system databases (`sleep/sleepModuleManifest.ts`); the
  sleep resync push is described under [Reminders and resync pushes](#reminders-and-resync-pushes).
- What a person sets for their sleep alarms lives on the server, never only on a device. The settings item holds
  `wakeRequiresCode` and `wakeCodes` (the codes, such as a scanned QR code, that alone stop a sleep alarm),
  `shortcutTriggers` (the Apple Shortcuts notifications posted around bedtime or the alarm: `id`, `anchor`
  `bedtime|alarm`, `offsetMinutes` within 480, `code`, `kind` `custom|sleepModeOn`) and `turnsOffSleepFocus`. A night
  exception holds `skippedTriggerIds`, the triggers turned off for that night only; `PUT /api/sleep/nights/:night`
  takes it as the whole list, an empty list creates no exception, and it never makes a night `changed`. The write hooks
  (`sleep/sleepWriteHooks.ts`) judge the shapes, and every write enqueues the sleep resync like any other sleep write.
  A device keeps at most a copy of these for what must run without the app (the alarm's Stop button, the wake
  guard); the server's value wins at the next read.
- `keepWakeDaysInOnePlan` (create/update hook of `sleepPlans`) removes the written plan's wake days from other plans
  (`ORDER BY id FOR UPDATE`, repeated until two empty selects); a `40P01` from that select becomes `409`.
- Push hold: `findSleepMuteUntil` (`sleep/sleepMuteWindow.ts`) returns the wake time when `enabled` and `muteSemp`. A
  push inside the window (except `approvals`-category kinds) is re-enqueued as `notificationFanout` with key
  `notification-fanout-deferred:<id>:<wake ISO>`, `preserve_run_at`, run at the wake time
  (`notifications/notificationFanoutJob.ts`). A notification resolved during the hold is not pushed at the wake time. A
  failing sleep read sends anyway.
- A `sleepNight:<night>` ref attached to a Semp message opens the settings, plans and that night's items for that one
  turn (`listSleepNightReadItemIds`); the prompt expands it only when `attachedThisTurn` or the project holds read on
  all three databases, otherwise `unavailable (no access)`. `loadSleepNights` requires REPEATABLE READ. The expansion
  is never stored.

## Transcription and recordings

### Process placement

- `services/alldots-transcribe` runs the media pipeline. It is the only process that runs `ffmpeg`/`ffprobe`, only from
  `src/mediaNormalization.ts` (system packages, fixed argv, no shell, SIGKILL timeout, zod-validated output). Others
  hand media work to it as a task with `queueAffinity: 'transcribe'`.
- `services/alldots-transcribe/src/queueRuntime.ts` runs one-slot runners: the pipeline (`transcriptionJob`), fast row
  creation (`transcriptionCreate`), short model tasks (`transcriptCardRecompute`, `transcriptSpeakerSuggestion`, voice
  notes) and Inbox attachment metadata.
- Graceful shutdown: the task polls `helpers.abortSignal` only between committed checkpoints
  (`throwIfShutdownRequested`), throws `TranscriptionInterruptedError`, re-enqueues by `fileItemId` and returns
  normally. The stop grace period (960 s, `deploy/docker/compose.yml`) is sized to one ASR chunk.
- The worker writes through the choke point only. Its write surface: Transcripts items and their system properties
  and checkpoints; the requested `project` and upload `event` edges at create; the match's `event` edge (and release of
  an edge to a trashed Event); `transcript` cards and their `sourceTranscript` edge; card rewrites of its own cards;
  link-rule values that follow its own edges.

### The Transcripts app module

- While the `transcripts` app module is off (data-model-and-writes.md, *App modules*) the two heartbeat actions that
  start transcription enqueue nothing for the tenant: the Files transcription trigger
  (`createFilesTranscriptionTriggerAction`) and the requeue sweep (`createTranscriptionRequeueSweepAction`), each
  deciding at the start of its transaction with `isTranscriptsAppModuleClosed`. A file created while it is off gets no
  job when the app module is switched on, since the trigger fires on creation; the sweep queues a failed transcript
  again at its first run after the switch. The heartbeats themselves stay enabled and keep firing.
- A change of an Event's participants made while it is off asks for no speakers either:
  `transcriptSpeakerSuggestionEdgeChangedHook` queues no `transcriptSpeakerSuggestion` job for the transcripts linked to
  the Event, deciding with `isTranscriptsAppModuleClosed` once it has those transcripts, so an edge write that names none
  reads no switch. The `people` edge is written as usual. A job queued before the switch runs and stores its cards,
  which are hidden. Nothing asks again when the app module is switched on; the next change of one of those edges does.
- The checkpoints the pipeline keeps on the Files item of a recording, among them the raw text of the transcription,
  are left out of what a read of that item answers while it is off, whoever the reader is; a read without a reader,
  which is how the pipeline reads them, still sees them (`transcriptionCheckpointsHider`, *App modules* in
  `data-model-and-writes.md`).
- `POST /api/recordings` (`alldots-api/src/recordingsHandler.ts`) is refused with 403 `app_module_disabled` while it is
  off, as `POST /api/transcriptions` is (`assertTranscriptsAppModuleOpen`). The check is the first statement of the
  route's preflight transaction, before the Event is looked up and before a byte of the body is read, so nothing is
  stored and no job is queued. The preflight commits before the body streams, so the same check is the first statement
  of the transaction that stores the item and calls `recordRecordingIntake` (the callback of
  `ingestUploadedFileWithTransaction`): an app module switched off while the body streamed refuses the upload there with
  403 `app_module_disabled`, and the item, the blob row and the stored bytes are rolled back and deleted. A
  `PATCH /api/app-modules` that comes after that check waits for the transaction (the switch rows are held `FOR SHARE`),
  so an upload that passed it queues its jobs, like a job that was already queued.
- A `transcriptionCreate` or `transcriptionJob` that is queued or running is not cancelled and not refused: the
  pipeline does not read the switch, and the transcript it stores is hidden until the app module is on. Inbox voice
  notes and attachment metadata run on `alldots-transcribe` as before.

### Transcription in a space

- An owner and an editor record (`POST /api/recordings`, which enters the space through `openRequestScope` as the files
  listener does) and transcribe (`POST /api/transcriptions`, its rerun), and a viewer only reads transcripts and plays
  recordings. The upload, the Transcripts item and the queued jobs belong to the space: the jobs carry the space as their
  tenant, and the worker calls the gateway as the space, so the owner's personal budget pays (`agents-approvals-and-ai.md`).
- A space has no self person, so nothing is marked as a member's own (`isMine` is false, `SpeakerCandidates.self` is
  null), and the speaker candidates are the space's People (the linked Event's participants are not read in a space).
- A space has no Inbox, Inbox item types or Processing proposals database, so its pipeline creates no card and makes no
  model call whose only result is a card. The match links the transcript to the one stored Event that overlaps the
  recording when no series occurrence overlaps it too, and otherwise leaves it unlinked for a member to link through the
  `event` relation (`TranscriptEventMatchOutcome` `unlinked`, no `transcript_event_match` call). The speaker suggestion
  asks nothing and no `transcriptSpeakerSuggestion` job is queued, so a member names a speaker from the candidates. A
  card recompute finds no card, and a transcript's delete has no open card to reject.
- A failed transcription's notification and problem go to the member who created the recording when that user is an
  active member of the space (`getActiveMemberOrOwnerUserId`), else to the owner.

### Recordings of a shared project

The move of a project takes along the transcripts of its projects, those of its Events that have no project, their
recordings, and the recordings not transcribed yet that a `recording_requests` row ties to a moved project or Event
(`projectTransfer/parts/recordings.ts`). Ids stay. `recording_requests`, `transcript_action_item_states` and
`item_automation` move with them, so what was transcribed is not transcribed and paid again.

- Of `items.computed` the checkpoints and results of the transcription cross (`files.prepare` with the files).
  `suggestSpeakers` and `eventRecommendation` quote other Events and People of the owner: they are parked and come back
  with the return.
- A job that was waiting is queued again in the target. A running one holds the move until the transfer is 10 minutes
  old; after that the move takes the last checkpoint, the job is queued in the target, and the old run finds its items
  gone and stops. A provider call the old run is still making then is made again, and paid again.
- A reference to what stays on the other side is emptied, parked and restored on the return: the project or Event of a
  recording request, the task of an action item and, where the space gets no copy of them, its person. The person of an
  action item otherwise becomes the copy in the space and the original again. A recording not transcribed yet follows
  the project its request names, and the Event only when it names none.

### Failures and diagnostics

- The outer handler converts every escaping failure into a typed error with a fixed message and stable code, no cause
  or provider text. Diagnostics are stored first; a failure while storing them never replaces the original.
- The streaming STT adapter (`services/alldots-ai-gateway/src/audioProviders/openAiStreamingTranscriptionProvider.ts`)
  refuses a frame when `bufferedAmount + frameBytes > 256 KiB` and fails the session with a content-free diagnostic.

### Pipeline locking

- **Lock order** in `services/alldots-transcribe/src/transcriptionTask.ts`: source Files item `FOR UPDATE`, transcript
  item `FOR UPDATE`, then `item_automation` `FOR UPDATE`, for every guard, checkpoint write, attempt start and failure
  record. No lock is held across gateway, storage or media work.
- A deleted source or transcript observed under these locks ends the job as a deleted stop (automation marked, items
  unchanged); it is never manufactured from a generic SQL error.
- `runPrepareStep`'s final write transaction runs at READ COMMITTED (asserted) so it sees a committed recording request;
  its read phase is REPEATABLE READ. Date precedence: `recorded_at`, media creation time, upload time.
- Match and speaker-suggestion steps do nothing for a transcript whose `status` is `done` (rechecked after the gateway
  call).

### Recording intake

- `recording_requests` (one per Files item) is written by `transcription/recordingIntake.ts`, inside the managed
  upload transaction under the blob lock, and by the project move (`projectTransfer/parts/recordings.ts`). Files row, then existing transcript, then Events (sorted) are reserved
  `FOR UPDATE NOWAIT`; 55P03 or a busy try-advisory answers `409 recording_busy`, marking the transaction
  rollback-only.
- The request is inserted `ON CONFLICT DO NOTHING`; first accepted values win. A NULL Event may get its first live
  claim; a different live Event is `recording_linked_elsewhere`. A trashed requested Event is normalized to none.
- `transcriptionCreate` and `transcriptionJob` are each enqueued only when their own key has no observed job; observed
  jobs are never replaced. A recording card's confirm records `transcriptionQueued` only for jobs it enqueued; its undo
  locks the Files row before removing jobs.
- The explicit "no Event" decision is `event_decision = 'noEvent'` (`RECORDING_EVENT_DECISION_NO_EVENT`); the default
  `'none'` means undecided. `setRecordingEventDecision` writes it in the card confirm; the match reads it first and
  returns `noEventChosen` without any write or model call.
- The create step writes the requested `project` (ordinary edge) and then the requested `event` edge (Event read with
  a row lock; trashed or missing gives no edge).

### Event match

- `Events.transcript` is one-to-many: an Event holds many transcripts, a transcript at most one Event (cardinality
  trigger). Each transcript keeps its own summary.
- Match (`transcription/transcriptEventMatch.ts`): one live candidate links directly as `system`; zero or several create
  one `kind = 'transcript'` card. With several, one bracketed paid call (`operation: 'transcript_event_match'`) may
  recommend a candidate; the recommendation only shapes the card, and the checkpoint on the Files item gates repeats.
  A personal recording that also overlaps an event of a shared project is never linked directly: with own candidates it
  gets the card, without any it stays unlinked (`recordingOverlapsSharedEvent`).
  The spaces are read before the match's transaction, which cannot lock their rows, so an event a space gets after that
  read does not hold the link back.
  A space has no Processing proposals database; see *Transcription in a space*.
- Recurring Events: virtual occurrences are candidates but never linked directly; the card targets
  `<seriesId>@<date>` and `confirmProposalWithClient` materializes the occurrence and writes the edge in one transaction.
- An edge to a trashed Event is no link (`readTranscriptEventEdges`); before writing a new edge the match or a pairing
  confirm deletes it (`releaseTrashedEventEdges`). A trashed Event is confirmed under `lockItemTrashEpoch`
  (`FOR SHARE`).

### Speakers

- Diarization keys stay in `computed.segments`; who a key is lives on the user-owned `speakers` edge with metadata
  exactly `{ speaker }`. `assertSpeakerEdgeWritable` (choke point) enforces a real key and one person per key, locking
  the transcript.
- Only `alldots-transcribe` creates `transcript` cards: the match step and the suggestion step
  (`transcription/transcriptSpeakerSuggestion.ts`). Only a human confirm writes a `speakers` edge. In a space neither step creates a card.
- Confirm adds missing Event participants with `createRelationIfAbsentWithClient` (insert-only, no metadata
  replacement, records `addedRelations` in history).
- **Lock order:** card first, then transcript. A manual assignment (`transcription/transcriptSpeakerAssignment.ts`)
  locks the key's card, then the transcript, re-looks up the card and takes it `NOWAIT` (`409 version_conflict`), and
  settles it with `settleSpeakerCardWithClient`. Producers that lock the transcript first take cards only `NOWAIT`.
- Suggestions are asked again when a transcript's `event` edge or the Event's `people` edges change
  (`transcriptSpeakerSuggestionEdgeChangedHook` enqueues `transcriptSpeakerSuggestion`, and nothing while the
  `transcripts` app module is off). The checkpoint binds the Event id and candidate ids; only `needsClarification`
  cards untouched by the user are refreshed. The job asks nothing for a transcript still `processing` that has no
  checkpoint yet (the pipeline's own step asks); a run whose checkpoint no longer matches the binding it reads at its
  write enqueues the job again.

### Transcript cards recompute

- A user instruction on a card enqueues `transcriptCardRecompute` (key
  `transcript-card-recompute:<proposalId>:<instructionEntryId>`) in the revise transaction.
- `alldots-transcribe` rewrites only its own `transcript` cards: snapshot, gateway call outside transactions, then a
  locked write that fails if `aiVersion` moved. The model may only choose among existing candidates or edit the
  current new-item proposal; user-edited keys are preserved. Each instruction is answered by exactly one
  `threadRevision` entry. Logs carry ids and codes only.

### Action item states and refs

- `transcript_action_item_states` is written by `transcription/transcriptActionItemStates.ts` under the
  transcript's row lock (route `PUT /api/transcripts/:id/action-items/:actionItemId/state`); a purge removes its rows
  through their foreign keys (data-model-and-writes.md, *Storage*). The project move
  (`projectTransfer/parts/recordings.ts`) takes them to the other tenant.
- `transcriptSegment` refs are validated and labelled in batches (`transcription/transcriptSegmentRef.ts`), labelled by
  `resolveTranscriptDisplayName` plus the time stretch.

## Library

- Books and Movies contracts (`library/libraryModuleContract.ts`) declare which user-owned fields automation may fill;
  the job fills a field only when it is empty, after rechecking the automation lock and item in its write transaction.
- `library/libraryMetadataConfig.ts` owns the supported sources (`none`, `openLibrary`, `tmdb`); an unsupported config
  fails with a fixed-message `LibraryMetadataConfigurationError` before enqueue, sweep, job processing and dispatch,
  writing nothing.
- Covers: bytes are staged before the transaction (`library/libraryCoverStorage.ts`, fresh `<tenant>/blobs/<uuid>`
  key, no I/O under locks). The transaction reserves automation, then the item, then the blob (item-before-blob). A
  `runAfterCommit` marker decides cleanup; an unknown commit outcome retains the bytes.
- The custom routes (retry, cover candidates list, refresh and select) find the item with `locateLibraryItem`, which
  answers 404 for an item of a closed database before anything is read or written (data-model-and-writes.md,
  *App modules*).

## Blobs, uploads and files

### Ownership and collection

- The `blobs` row (`blobs/blobsStore.ts`) is the ownership record. `deleteBlobIfUnreferenced` locks the blob
  `FOR UPDATE`, then runs a fresh reference-checking `DELETE` and returns the `storage_key`. Bytes are deleted by the
  caller after commit, best-effort (failure logged, never retried).
- A blob-owned item hook, registered first, validates every schema-declared `file`/`image` reference and takes
  `FOR KEY SHARE` on each blob in id order (item-then-blob order). Missing and foreign blobs give the same validation
  error. Reference scans accept any UUID letter case.
- An open Processing proposal (not `confirmed`/`rejected`, `CLOSED_PROPOSAL_STATUSES`) whose envelope names a blob id is
  a reference (`inbox/proposalBlobReferences.ts`); `assertValidProposalEnvelope` takes `FOR KEY SHARE` on the blobs it
  names.
- `blobs.detected_mime_type` is written only by `blobs/fileUploadStore.ts` from the bounded content detector, only
  when previously NULL, under the blob row lock. The Files create transform derives `type` only from it.

### Uploads and attach

- An upload streams outside the transaction, then takes the blob `FOR UPDATE` and the tenant's app module switch rows
  `FOR SHARE` (`lockAppModuleSwitches`, as a point read takes them, so a `PATCH /api/app-modules` waits for the
  upload and an upload that starts after it committed sees the switch), looks for the lowest-id live Files item that is
  not a satellite of a disabled app module (`findFileItemByBlobId` with `hideSatellites`) and creates it through the
  choke point if absent, so bytes that only a hidden item holds get an item of their own while the app module is off
  and reuse the first item again once it is on. The Inbox step that files an attachment (`fileFromAttachment`, and the
  recording card confirm that uses it) looks the item up the same way. Duplicate bytes are cleaned after commit; a
  failed transaction deletes only its own new bytes, and keeps them when its `COMMIT` has no known outcome
  (`isCommitOutcomeUnknown`): the committed row may name them, and later uploads of the same bytes are matched to it.
- Attach (`blobs/uploadAttachTarget.ts`, `attachUploadedFileWithClient`), still under the blob lock: target row
  `FOR UPDATE NOWAIT`, then the Files row `NOWAIT`, then a recheck that the Files item's `file.blobId` is the ingested
  blob. 55P03, a trashed Files item or a mismatch answer `409 upload_attach_conflict`; every attach failure marks the
  upload transaction rollback-only.
- A caller that needs a row the upload has to wait for takes it with `beforeBlob` of the ingest, which runs first in the
  transaction, before the blob: an item update takes its item before its blobs.
- Bytes copied into another tenant: the copy of a mail attachment into a space (`mail/mailThreadSpaceCopyRoutes.ts`) reads
  the personal tenant's bytes and passes them to `ingestUploadedFileWithTransaction` in the space's scope, as an upload
  passes its body. The space gets a blob of its own, under its own storage key, with the type detected from the bytes; the
  same file copied again finds the space's live Files item, which keeps its name and gets the linked project when it does
  not have it. The project's row is held from the start of the transaction (`beforeBlob`), and the edge is written as an
  attach writes it.
- The upload media-type header only admits an upload; it never determines classification.

### Serving

- `GET /api/blobs/:id` answers 404, as for an unknown blob, when `isBlobHeldOnlyByHiddenItems` (`blobs/closedBlobs.ts`)
  holds: at least one item references the blob and each of them lies in a closed database, is a satellite or lies under
  an item of a closed database or under a satellite (data-model-and-writes.md, *App modules*). Any other reference
  serves it, a mail attachment and an Inbox attachment included. The `Content-Disposition` file name comes from the
  lowest-id live Files item that is not a satellite of a disabled app module (`findFileItemByBlobId` with
  `hideSatellites`), else the blob id.

### Streams

- `BlobStorageWriter.writeStream` (`mail/blobStorage.ts`) attaches to its source before its first `await`, buffers
  bounded behind preparation, and on failure destroys the source with the first error, removes partial bytes and
  rethrows that error unchanged.
- `blobs/openBlobFromRoots.ts` observes cleanup of a stream it still owns before falling back to the other root
  (`settleBlobReadStream` in `packages/shared`, 5 s cleanup allowance); a cleanup failure, deadline or abort forbids
  fallback and keeps the original error primary.
- Tenant export (`tenancy/tenantExportJob.ts`) retries a key in the other root on `ENOENT` and records it in
  `missingBlobIds` only when both roots miss.

## Adjacent rules

Rules recorded with these domains that apply more broadly:

- **Queue affinity:** every queue task declares `queueAffinity` (`TASK_AFFINITIES = ["api", "agents", "transcribe"]`
  in `@alldots/queue`; module tasks in their manifest). `resolveTaskAffinitySets` (`moduleTasks.ts`) is the single
  resolver; `@alldots/module-registry` keeps its own literal tuple and must not import `@alldots/queue`.
- **Module task dependencies:** a module task needing composition-root objects exports `set<Name>Delivery(next | null)`;
  the runtime of its affinity binds before starting and unbinds on stop; an unbound handler throws (queue retries).
- **Queue task as agent without a run:** a queue task may write one reversible user-owned relation edge as an agent
  with no run and no project only after re-reading under lock that the property has no edge and no value link; this
  identity has no grants and no send permission.
- **Semp problem episodes:** `semp_problem_occurrences` keeps one receipt per keyed occurrence of a problem
  (`semp/sempProblemsStore.ts`); a repeated key adds no count.
- **Regenerated Semp replies:** `regenerateSempReply` (`semp/sempMessagesStore.ts`) replaces the latest done reply only
  when it made no writes, handed no work to a space and precedes no compaction; the replaced turn's event range is
  hidden from the model via `replaced_by_message_id`, never deleted.
