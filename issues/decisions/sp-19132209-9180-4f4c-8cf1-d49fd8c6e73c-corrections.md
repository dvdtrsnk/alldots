# Decision: what keeps the mail of a shared meeting right across two tenants

Question: building `sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c` (11/12, thr_e7jysy9ah6) needed state and files its record does not name. The controller agreed. Read at `d857eed60`.

- **`adopted` and `revision`** (chosen). Two jobs cross from the personal tenant into the space, and either can be repeated or overtaken. Options: *the job carries the previous and the new fields*, as the record said
  (rejected: an older job that runs late writes the older time), *compare with the space's Event only* (rejected: a field a member changed could not be told from one the invitation gave).
- **`invited_by`, `mail_revision`, `meeting_uid`** (chosen) in the facts of the space. The guard asks who invited on every write, and a member with an invitation of the same UID must find the project's Event. *Ask the
  personal tenant of each member* is rejected: no read of a space looks into it. Since the UID lets somebody answer a meeting in another's name, the three leave the server in no way. `event_calendar_facts` is a table the
  export of a space takes whole, so its columns have to be named in `EXPORT_EXCLUDED_COLUMNS`; at `d857eed60` they are not.
- **Resend** sends what was never sent. *Send a sent one again* is rejected: a personal tenant refuses it too.
- **An event another member moved in** can exist only with sp-929bcb78-87d6-4d43-9da6-a271f6aca09d (13/03), which waits for this issue; the rule and its test stand there.

## Exact changes

Line breaks inside a quote are written as `⏎`.

`issues/items/sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c.md`:

- ````` address and the whole `invitation` object of the edge. The move writes it, ````` became ````` address and the whole `invitation` object of the edge; `adopted`, the fields a received meeting's invitation last gave the Event, and `revision`, counted by each change of the guests, so that the two jobs come to the same end when they are repeated or run out of order. The move writes it, `````
- ````` `organizedByOthers` for the guest's, with organizer and guests as name, address and answer. The `people` edges ````` became ````` `organizedByOthers` for the guest's, with organizer and guests as name, address and answer; `invited_by`, the user whose mailbox invited, and `mail_revision`, the `revision` its guests were written from, on the organizer's; `meeting_uid`, the UID the mail names, on the guest's, which lists no attendees. These three serve the server alone: no answer, export, search, agent tool or sync frame carries them (`EXPORT_EXCLUDED_COLUMNS` for the export, which takes the rest of the table). The `people` edges `````
- ````` - The participant routes answer in a space for this person: invite, withdraw, resend. ````` became ````` - The participant routes answer in a space for this person: invite, withdraw, resend (`POST .../people/:personId/invite` sends an invitation that was never sent again; a sent one is `409` as in a personal tenant). `````
- ````` The update of the invitation and a job with its previous and its new fields commit together, and the job adopts the fields in the space as the system writer, by the rule of `invitationEventFields.ts`: today both happen in one transaction, and across two tenants the previous values would be gone after a failure. ````` became ````` The update of the invitation and a job commit together, and the job adopts the current invitation's fields in the space over the fields of `adopted`, as the system writer, by the rule of `invitationEventFields.ts`; then it stores them as `adopted`. Today both happen in one transaction; across two tenants the previous values would be gone after a failure, and a job that carried them could write an older time over a newer one. `````
- ````` - The return gives the owner's rows back. An event of another member that this member moved in (sp-929bcb78-87d6-4d43-9da6-a271f6aca09d) becomes a local one of the owner without guests' mail; that member's Invitations item stays theirs. ````` became ````` - The return gives the owner's rows back. `````
- ````` eventAttendanceRouteHandlers,eventCalendarFactsStore}.ts, `sharedEventMailStore.ts` (new) ````` became ````` eventAttendanceRouteHandlers,eventCalendarFactsStore,boundEventWriteGuard,calendarLockRead,invitationRouteHandlers,sync/spaceEventPairingJob}.ts, backend/packages/data/src/calendar/{sharedEventMailStore,sharedEventMailJob,sharedEventMailSpace,sharedEventGuests}.ts (new) `````
- ````` - backend/packages/data/src/projectTransfer/parts/events.ts, backend/packages/data/src/projectTransfer/transferTables.ts, tests ````` became ````` - backend/packages/data/src/projectTransfer/parts/{events,eventKinds,eventMail,eventsReturn,edges}.ts, backend/packages/data/src/projectTransfer/{projectEventLinks,transferTables}.ts, tests⏎- backend/packages/data/src/tenancy/{spaceExportTables,tenantExportJob}.ts (the class of the table, the three columns no export carries) `````
- ````` 0001_baseline.sql (`shared_event_mail`) ````` became ````` 0001_baseline.sql (`shared_event_mail`, the three columns of `event_calendar_facts`) `````
- ````` - After the return the edges have their invitations, ````` became ````` - A UID planted in a meeting that came by mail is in no answer to any member, the person it came to among them, in the space: item, timeline, bindings, attendance, search, an agent's tool, a sync frame and what `/api/sync` sends; and not in an export of the space, which has none of the three columns of section 1 either.⏎- An invitation that was never sent is sent by `POST .../people/:personId/invite` in the space, once; a sent one is `409`.⏎- The jobs of sections 2 and 3 repeated, stopped between their two commits, and run in the wrong order after two changes: the Event has the last time and the facts the last answer.⏎- After the return the edges have their invitations, `````

`issues/items/sp-929bcb78-87d6-4d43-9da6-a271f6aca09d.md`:

- ````` with the binding of the person who moves it; mail of the item ````` became ````` with the binding of the person who moves it. When the project returns, an event that another member moved in and whose guests or organizer are reached by mail becomes a local one of the owner without guests' mail; that member's Invitations item stays theirs. Mail of the item `````
- ````` - An editor who moves an item out, a viewer who moves one in, ````` became ````` - An editor moves two meetings in, one with guests invited from their mailbox and one that came to them by mail, and the project returns: both are local events of the owner that the owner can change, nothing in the owner's tenant names the editor's mailbox or the UID of either meeting, a change by the owner mails nobody, no mail left because of the return, and the editor's Invitations item is unchanged.⏎- An editor who moves an item out, a viewer who moves one in, `````
- ````` `transferSteps.ts`, `transferJob.ts`, tests) ````` became ````` `transferSteps.ts`, `transferJob.ts`, `parts/eventMail.ts`, `parts/eventsReturn.ts`, tests) `````

## Correction of a sentence

The review of pull request 2525 found the sentence about resending ambiguous: it could read as an invitation that was never sent a second time. Options: *leave it, since the criterion is clear*
(rejected: the Task and the criterion should say the same), **reword it** (chosen). The rule does not change.

`issues/items/sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c.md`:

- ````` sends an invitation that was never sent again; a sent one is `409` as in a personal tenant) ````` became ````` sends an invitation that has never been sent; one already sent is `409`, as in a personal tenant) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
