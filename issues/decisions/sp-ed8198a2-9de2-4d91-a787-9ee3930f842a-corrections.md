# Decision: what 11/05 refuses, how 11/11 takes such a series along, and the files of 11/05 to 11/07

Question: the controller accepted two refusals found while sp-ed8198a2-9de2-4d91-a787-9ee3930f842a was built and asked for the files the three open issues 11/05,
11/06 and 11/07 touch. What has to be said where, so that no record contradicts another? Read at `0501fe7c3` (11/05), `c27114e05` (11/06) and `a2e7e5b2f` (11/07).

1. **A bound series with a live day of another project.** Read in `projectTransfer/parts/events.ts` and `calendar/sync/`: the series in the space leaves such a day
   out by its `exceptionDates`, and an entry the provider's version lacks goes out with the next push as a cancellation of that day. So 11/05 refuses it, as accepted.
2. **How 11/11 takes it along.** It said nothing about it. Options: *the day goes along with its series* (rejected: its content belongs to another project, which was not
   shared), *the series shows its ordinary occurrence there* (rejected: the owner has the day twice, and a pass would bring the changed day into the space), *the day is
   written into the stored provider version as if it had been sent* (rejected: the next answer of the provider lacks it, which reads as a day given back, and another
   member's copy that becomes the source has no such version), **the entry stays on `exceptionDates` and a table of the space marks it as one no calendar is told**
   (chosen: every reader stays as it is, and the mark holds for each member's binding).
3. **A push in conflict or failed.** An event the provider does not have where it is cannot be bound, for there is no remote event to bind. Refused, and a pending push is
   waited for, as accepted. This is a row of its own, since 11/11 does not lift it. The sentence that a push in conflict or failed goes along is now about an event the
   provider has in its calendar; without that the two contradicted each other.
4. **What a person sees of it** is not decided here. The preview of sp-5ba81059-535d-4c56-b30e-f5b11f5880d3 has counts and no reason for it, and the sheets have no text
   that says what to do. The controller was told what is missing; no text was made up.
5. **Files.** Each list was compared with the branch's own commits, without what it took from 11/02 to 11/04. Every changed file is now covered. Files named and not
   changed so far stay: a list says where an issue may work. What the added
   documents have to say is in *Documents* of 11/05 and 11/06.
6. **Instructions the owner emptied in the space (11/06).** Task 3 decides by who saved the text last, and an emptied text has no row to say so. Options: *treat it as if nobody
   had changed it* (rejected: the text from before the sharing would steer the agent again, against the owner's last word), *keep an empty row* (rejected: every reader
   takes a row for instructions), **the version row records who emptied it** (chosen, as accepted by the controller). A heartbeat that waits for a review reaches no agent,
   as the proposed text does.

## Exact changes

Line breaks inside a quote are written as `⏎`.

`issues/items/sp-ed8198a2-9de2-4d91-a787-9ee3930f842a.md`:

- ````` bound events that came with a project, their return, and recordings that move. ````` became ````` bound events that came with a project, their return, and recordings that move. `docs/architecture/data-model-and-writes.md`, *One write path*, where it says that a move does not carry `computed` values: those of files and transcriptions are the exception. `docs/architecture/transactions-and-side-effects.md`, *Mandatory lock orders*: where the move and the return take the sync guards of the calendar accounts. `````
- ````` A day with another project than its series stays with a pointer. ````` became ````` A day with another project than its series stays with a pointer. A series bound to a connected calendar that has such a live day is refused (part `calendarEvents`) until sp-c07c84f7-756b-4e6a-b253-592796a9a1de: the series in the space could leave the day out only by an exception date, and its push would delete the provider's occurrence. `````
- ````` until then the project is refused (part `mailEvents`) | ````` became ````` until then the project is refused (part `mailEvents`) |⏎| an event of a connected calendar that the provider does not have where it is (never created there, or moving out of it) and whose push is in conflict or failed | the project is refused (part `calendarEvents`); while that push is pending, the move waits | `````
- ````` A push in conflict or failed goes along in that state. ````` became ````` A push in conflict or failed of an event that the provider has in its calendar goes along in that state. `````
- ````` one event of each kind of the last two rows is refused with the part's name and is unchanged, in the project and in the calendar. ````` became ````` one event of each kind of the last three rows, or with a bound series that has a live day of another project, is refused with the part's name and is unchanged, in the project and in the calendar. With a pending create or move between calendars it waits, and moves once that is sent. `````
- ````` - backend/packages/data/src/projectTransfer/parts/{events,recordings}.ts, tests ````` became ````` - backend/packages/data/src/projectTransfer/parts/{events,eventKinds,eventAccounts,eventsReturn,recordings,part}.ts, backend/packages/data/src/projectTransfer/{movedRows,parkedRowsStore,returnMove,returnTake,shareMove,transferTables}.ts, backend/packages/data/src/__tests__/ (the tests of the move and of row-level security) `````
- ````` calendar/{calendarBinding,calendarBindingStore}.ts (exports the parts need) ````` became ````` calendar/{calendarBinding,calendarBindingStore,eventMergeProposals}.ts (exports the parts need) `````
- ````` calendar/sync/{calendarSyncStore,boundEventPushStore,eventPushStore}.ts (the ````` became ````` calendar/sync/{calendarSyncStore,boundEventPushStore,boundEventSyncRecordStore,eventPushStore,returnedRemoteStateStore}.ts (the `````
- ````` - docs/architecture/domain-calendar-tasks-and-media.md ````` became ````` - docs/architecture/{domain-calendar-tasks-and-media,data-model-and-writes,transactions-and-side-effects}.md `````

`issues/items/sp-cf3964fa-aba2-405c-9e58-85e55a9a4423.md`:

- ````` the owner's `PUT` of a text or of `{ "proposed": "accept" | "discard" }` ends it. ````` became ````` the owner's `PUT` of a text or of `{ "proposed": "accept" | "discard" }` ends it.⏎- Instructions the owner emptied last in the space are the owner's last word too, and stay empty. An emptied text leaves no row, so `project_agent_guidance_versions.cleared_by` records who emptied it. `````
- ````` it comes back switched off and marked for review. ````` became ````` it comes back switched off and marked for review, and reaches no agent until then. `````
- ````` 0001_baseline.sql (`project_agent_guidance`, ````` became ````` 0001_baseline.sql (`project_agent_guidance`, `project_agent_guidance_versions.cleared_by`, `````
- ````` `docs/architecture/data-model-and-writes.md`, *Storage*: the keys. ````` became ````` `docs/architecture/data-model-and-writes.md`, *Storage*: the keys. `docs/architecture/tenancy-and-security.md`, *Project spaces*, where it says that everything the seed did not make goes back: except the MCP servers of the space, which end with it. `````
- ````` - backend/packages/data/src/projectTransfer/parts/{agent,agentNotifications}.ts, tests ````` became ````` - backend/packages/data/src/projectTransfer/parts/{agent,agentHeartbeats,agentNotifications,agentReturn,agentStops}.ts, backend/packages/data/src/projectTransfer/{movedRows,parkedRowsStore,returnMove,returnTake}.ts, backend/packages/data/src/__tests__/, backend/packages/data/src/testSupport/ `````
- ````` - backend/packages/data/src/mcp/{mcpGrantsAdminStore,mcpToolInvocation}.ts, ````` became ````` - backend/packages/data/src/mcp/{mcpAgentPageGrants,mcpGrantsAdminStore,mcpToolInvocation,projectAgentSummary}.ts, backend/packages/data/src/agentRuns/agentRunsStore.ts, backend/packages/data/src/manifest/permissionManifest.ts, backend/packages/data/src/projects/projectHold.ts, `````
- ````` - backend/services/alldots-api/src/ (the handler of the instructions) ````` became ````` - backend/services/alldots-api/src/ (the handler of the instructions, tests) `````
- ````` - docs/architecture/agents-approvals-and-ai.md, docs/architecture/data-model-and-writes.md (the sections named above) ````` became ````` - docs/architecture/{agents-approvals-and-ai,data-model-and-writes,tenancy-and-security}.md (the sections named above) `````

`issues/items/sp-80e30530-0b02-4807-9faf-954a102c7921.md`:

- ````` projectTransfer/{locateMovedItem,translateRequest,movedIdsStore,returnMove,returnSchema,transferTables}.ts, tests ````` became ````` projectTransfer/{locateMovedItem,translateRequest,movedIdsStore,movedCreateKeysStore,pointerEdges,exports,returnMove,returnSchema,transferTables}.ts, tests `````
- ````` - backend/packages/data/src/db/migrations/0001_baseline.sql (`moved_ids`) ````` became ````` - backend/packages/data/src/db/migrations/0001_baseline.sql (`moved_ids`), backend/packages/data/src/tenancy/spaceExportTables.ts, backend/packages/data/src/__tests__/{tenancyCatalog,rowLevelSecurity}.test.ts⏎- backend/packages/data/src/index.ts, backend/packages/data/package.json (exports, those of test fixtures too) `````
- ````` chokePoint/itemsStore.ts (`insertItemWithReplay`), ````` became ````` chokePoint/itemsStore.ts (`insertItemWithReplay`), backend/packages/data/src/chokePoint/personalValueOps.ts, `````
- ````` `errorContract.ts`, `customRouteMount.ts`), backend/services/alldots-api/src/__tests__/ ````` became ````` `errorContract.ts`, `customRouteMount.ts`, `routeTable.ts`), backend/services/alldots-api/src/pageMarkdownHandler.ts, backend/services/alldots-api/src/__tests__/ `````

`issues/items/sp-c07c84f7-756b-4e6a-b253-592796a9a1de.md`:

- ````` - A single item moved by sp-929bcb78 ````` became ````` - **A bound series with a live day of another project**, which sp-ed8198a2-9de2-4d91-a787-9ee3930f842a refuses, goes along without the day, and nothing is deleted at the provider. The day is on the `exceptionDates` of the series in the space, so every reader leaves it out, and the tenant table `event_days_elsewhere` (`series_id`, `day`; deleted with the series) marks that entry as one that no calendar is told. It names neither the item nor its project.⏎  - Whatever is sent to a provider or compared with its version leaves a marked day out of the `exceptionDates`, through whichever member's binding, so also after a successor took over and after a change of the series' start or rule. A merge of the provider's `exceptionDates` keeps the marked day. A split gives the marks from its day on to the new series.⏎  - No exception that a calendar has of a marked day is offered to the space, neither the source's nor another member's.⏎  - The day's item stays the owner's with its own state and push: the pass brings the provider's changes of that day to it, and a change of it, or its trash, is written as that one day of the series, whose remote state is now the bound one.⏎  - Back: the marks go, and with each its entry of the `exceptionDates`, unless the provider excludes the day too. Series and day are together as before.⏎- What sp-ed8198a2-9de2-4d91-a787-9ee3930f842a refuses because its push is in conflict or failed stays refused.⏎- A single item moved by sp-929bcb78 `````
- ````` `docs/architecture/tenancy-and-security.md`: the two tables. ````` became ````` `docs/architecture/tenancy-and-security.md`: the three tables. `````
- ````` eventPages,subscribedEventsImport, ````` became ````` eventPages,eventSeriesFuture,cancelledOccurrences,subscribedEventsImport, `````
- ````` `event_calendar_facts`, `shared_companion_events`, the refusal of a push) ````` became ````` `event_calendar_facts`, `shared_companion_events`, `event_days_elsewhere`, the refusal of a push) `````
- ````` - After the return every Event is the owner's as before ````` became ````` - **A day of another project.** A weekly series in the owner's writable calendar has two live days in another project: one with a changed time, one that differs by its project only. After the move, a change of the series' name and of its start time by an editor, a sync, the takeover by another member's copy and the return, the fake provider has seen no deletion and no exception date for either day. Each day is once in the owner's timeline with its content, and in the space only as a day the series leaves out. A change the owner makes to it reaches the provider as a write of that one day, and a change of it there reaches the owner's item and no row of the space. The same without a write for a series somebody else organizes.⏎- After the return every Event is the owner's as before `````
- ````` - backend/packages/data/src/projectTransfer/parts/events.ts,  ````` became ````` - backend/packages/data/src/projectTransfer/parts/{events,eventKinds,eventsReturn}.ts,  `````
- ````` - The isolation suite covers the two tables ````` became ````` - The isolation suite covers the three tables `````

## A push in conflict beside a waiting cancellation

Question: In which state does a push in conflict or failed go into the space when a cancellation of a day waits beside it? Read at `0a87c1abf`.

- **Chosen:** pending. In the space one push of the series carries the rule and the left-out days together, and a conflict or failed state would hold the waiting cancellation back until somebody answers it. Any write of a space makes the series' push pending in the same way.
- Rejected: keeping the conflict or failed state, because the provider would keep the cancelled day. Rejected: refusing the project, because nothing is lost by sending the series again.

Exact changes in `issues/items/sp-ed8198a2-9de2-4d91-a787-9ee3930f842a.md`:

- ````` A push in conflict or failed of an event that the provider has in its calendar goes along in that state. ````` became ````` A push in conflict or failed of an event that the provider has in its calendar goes along in that state, unless a cancellation of a day waits beside it: then the series' push is pending, as after any write of a space. `````
- ````` - An edit whose push was waiting at the moment of the move reaches the provider once, in both directions. ````` became ````` - An edit whose push was waiting at the moment of the move reaches the provider once, in both directions.⏎- A push in conflict or failed goes along in that state, unless a cancellation of a day waits beside it: then the series' push is pending, as after any write of a space. `````

## How a day of another project names its series

Question: the record says that a day with another project than its series "stays with a pointer". Which row is that? The review of pull request 2533 asked for it, and the controller accepted the correction. Read at `d47006f54`.

- **No row** (chosen): the day keeps `seriesId`, a property, and the series keeps its id in the space, so the name stays right. The series leaves the date out by its `exceptionDates`, as the transfer decision says of a stored day whose project is elsewhere.
- *A row of `personal_space_links`* is rejected: the table holds edges between a personal item and one of a space, and there is no edge between a day and its series.
- *Clear `seriesId`* is rejected: the day would come back from an ended sharing as an event of its own.

An older entry of this file quotes the sentence as it was then; this one holds. No other record says it.

Exact changes in `issues/items/sp-ed8198a2-9de2-4d91-a787-9ee3930f842a.md`:

- ````` A day with another project than its series stays with a pointer. ````` became ````` A day with another project than its series stays with the owner and keeps naming its series by `seriesId` (the id does not change); the series in the space leaves that date out. No pointer row is written: `personal_space_links` holds edges, and the series is a property. `````
- ````` - A cancelled day does not come back; a day of another project stays the owner's. ````` became ````` - A cancelled day does not come back. A day of another project stays the owner's with the same `seriesId`, the series in the space leaves its date out, and no row of `personal_space_links` is written for it. `````

## From when the ten minutes for a running transcription count

Question: the record lets a move wait "up to 10 minutes" for a transcription that runs. From when, and what becomes of the job when the time is over? The review of pull request 2533 asked, and the controller accepted the correction. Read at `acdef6625`, with `projectTransfer/parts/recordings.ts` of that pull request.

- **From the creation of the transfer** (chosen): the time is on the transfer already, survives a restart of the job, and bounds the wait of the whole move. *From the first attempt that finds the run* is rejected: it needs a column for a difference nobody sees.
- **Then the run goes on in the target** (chosen): the move takes the last checkpoint and queues the job there. Nothing closes the old run; it finds its items gone and stops. *Close it from the move* is rejected: the run is in another process, and the move holds no claim on it.
- **One provider call may be paid twice** (accepted): the one the old run is making when the time is over. *Wait for it without an end* is rejected: a long recording would hold the project back. The criterion promised one charge for every running transcription; it promises it now for one that ends within the time.

Exact changes in `issues/items/sp-ed8198a2-9de2-4d91-a787-9ee3930f842a.md`:

- ````` the move waits up to 10 minutes for it, then closes the run at its last checkpoint, and it continues in the target. ````` became ````` the move waits for it until the transfer is 10 minutes old, counted from the creation of the transfer; after that the move takes the last checkpoint, the job is queued in the target and continues there, and the old run finds its items gone and stops. Only a provider call the old run is still making then is made and paid again. `````
- ````` a running one ends once with one charge, and one never transcribed stays so. ````` became ````` one that runs and ends before the transfer is 10 minutes old holds the move and ends once with one charge, one that runs longer continues in the target from its last checkpoint and ends once there, and one never transcribed stays so. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
