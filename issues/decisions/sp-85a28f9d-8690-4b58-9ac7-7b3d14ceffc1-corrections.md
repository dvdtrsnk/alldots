# Corrections to sp-85a28f9d-8690-4b58-9ac7-7b3d14ceffc1

## Rows that name an item, and what else the removal reaches (2026-12-30, request 185)

**Question.** The implementer found that the record names neither `WriteQueue.kt`, which holds acknowledged writes of an
item with its values, nor the JVM tests it asks for; that the schema and the list of databases would go with an id they
hold; and that a list has elements that name the item as `taskId` or `personId`, for which it says only that the list
stays.

**Rejected.** Every element that names the item goes. A thing of its own that the person can still read, such as an event
or a recording that only refers to a task or a person, would vanish from an offline list.

**Decision.** An element goes only when it would not exist without the item. The desk compared the elements with what the
server writes into the four lists: a trace (`CalendarTaskTraceTimelineItem`), a birthday (`CalendarBirthdayTimelineItem`)
and a task of an event (`EventTaskRow`) are such rows, and no other element of these lists has a `taskId` or `personId`.
It found one more reference of the same kind: the `outcome` of a trace holds the `id` and `title` of the event its task
moved into. Left out whole, as a field whose value is the item, it makes the app drop the trace
(`TimelineEntryDto.toTrace`), so only the event's `id` and `title` go. Acknowledged writes are forgotten, unsent and
refused ones never. Decided by the controller; the case of the `outcome` is the desk's, by the same rule.

**Exact changes**

- Task, step 1: `````the lists `/api/databases/:id/query`, timeline, agenda and `/api/transcripts` always stay, with their other rows.````` became
  `````the lists `/api/databases/:id/query`, timeline, agenda and `/api/transcripts`, and `/api/schema` and `/api/databases`, always stay, with their other rows. In a list an element that names the item as `taskId` or `personId` is taken out only when it is a row about that item and nothing else: a `trace` of a task, a `birthday` of a person, a task in the `tasks` of an event. Anything else that only refers to the item is a thing of its own and stays, without the reference and the name it shows for it; so a `trace` whose task moved into an event that is gone keeps its `outcome` with the `kind`, without the event's `id` and `title`.`````
- Task, step 1: `````lists them, as today.````` became
  `````lists them, as today.
   - Acknowledged writes of the item still held for the projection are forgotten. A write that is unsent or was refused is never forgotten by this.`````
- Touches: ``````KeptMoves.kt`, `QueuedWriteProjection.kt`,````` became
  ``````KeptMoves.kt`, `WriteQueue.kt`, `QueuedWriteProjection.kt`,`````
- Touches: `````- `mobile/shared/data/src/commonTest/kotlin/cz/alldots/app/data/`````` became
  `````- `mobile/shared/data/src/commonTest/kotlin/cz/alldots/app/data/`
- `mobile/shared/data/src/jvmTest/kotlin/cz/alldots/app/data/`, with one stub route in `SyncSocketTestSupport.kt``````
- Acceptance criteria: `````- A `404` for an item the device made and has not sent````` became
  `````- One table of the elements of a list that name a task or a person: a trace, a birthday and a task of an event go with their item, and their list and event stay; an element of its own that refers to the item stays without the reference and the name. A trace whose task moved into a deleted event is still shown offline, without the event's title. `/api/schema` and `/api/databases` still answer after every removal.
- An acknowledged write of a deleted item is not laid over a kept answer any more, and an unsent one still waits.
- A `404` for an item the device made and has not sent`````

## Names with no id beside them (2026-12-30, request 186)

**Question.** The Task says that a gone item leaves everything the device keeps of the space. The server sends some names
with no id beside them: `eventName` and `lastEventName` of a task state (`EventTaskState`), and the name of a speaker
rendered into the summary of a recording (`renderMeetingNotes`). The client corrects a kept answer by the id, so it
cannot find them.

**Rejected.** An id beside each name in the server's answer: the server is out of scope.

**Decision.** Such a name stays until its answer is read again, and the removal marks that answer stale. The answer need
not be found: a change that names an item makes stale every kept answer of the space but the reads of one item or one
database (`NAMED_READS` in `KeptChange.kt`), and no such read holds a name without its id. A frame does this today; a
removal told by a `404` alone has to do it too. A limit accepted by the controller, on the implementer's request.

**Exact changes**

- Task, first paragraph: `````It holds for every item of a space the server can name, whatever its database.````` became
  `````It holds for every item of a space the server can name, whatever its database. The one exception is a name the server sends with no id beside it (*Out of scope*): it stays in the answer, and the removal marks that answer stale (point 1).`````
- Task, step 1: `````is never forgotten by this.````` became
  `````is never forgotten by this.
   - The kept answers of the space turn stale as after a frame that names the item (`KeptChange.Naming` in the space), also when a `404` told of the removal: every answer but the reads of one item or one database, and those that name it. The names with no id beside them (*Out of scope*) stand only in answers that so turn stale: the timeline, the agenda, the tasks of an event, the recordings and one recording.`````
- Out of scope: `````- A link or mention inside the text of another page.````` became
  `````- A link or mention inside the text of another page.
- A name the server sends with no id beside it (`eventName` and `lastEventName` of a task state, a speaker name rendered into the summary of a recording): it stays until that answer is read again. The answer is marked stale by the removal, so that opening the list or the recording online reads it again.`````
- Acceptance criteria: `````holds its title or text; both lists still answer````` became
  `````holds its title or text, but for a name with no id beside it (*Out of scope*); both lists still answer`````
- Acceptance criteria: `````keep all their rows without that name, and no kept answer holds it.````` became
  `````keep all their rows without that name, and no kept answer holds it, but for a name with no id beside it (*Out of scope*). An answer that still holds such a name is stale after the removal: opening its list or its recording online reads it again, and the name is gone. The same holds when a `404` told of the removal and no frame did.`````

## Names of a gone event beside its id (2026-12-30, request 187)

**Question.** Two more names of a deleted event stay readable offline, and both have its id beside them. A recording
without a name of its own is called by its event (`resolveTranscriptDisplayName`), and the row holds that event as
`event`. An entry of a task's `sinceTime.log` holds `eventId` and `eventName`, and the lists of tasks carry it.

**Rejected.** To count them among the names that stay until the next read: the client can find both by the id.

**Decision.** Both are repaired here. The names of a recording are compared with the event's `name` in the same answer,
so a name the person gave stays. An entry of the log without an event is one the server writes too
(`taskHostEventState.ts`). This is the last extension of the issue: apart from what point 1 names, any other place where only a name
stays until the next read online, with or without an id beside it, is a line in the handover, and an item that can still be opened offline stays a defect. Decided by the
controller.

**Exact changes**

- Task, first paragraph: `````The one exception is a name the server sends with no id beside it (*Out of scope*): it stays````` became
  `````The one exception is a name that *Out of scope* lets stay, such as one the server sends with no id beside it: it stays`````
- Task, step 1: `````Anything else that only refers to the item is a thing of its own and stays, without the reference and the name it shows for it; so a `trace`````` became
  `````Any other element that names it by one of these two fields is a thing of its own and stays, without the reference and the name it shows for it. In the same way a `trace``````
- Task, step 1: `````without the event's `id` and `title`. The trash list````` became
  `````without the event's `id` and `title`. Two names of a gone event stand beside its id and go with it. In the recordings and in one recording whose `event` it is, `displayName` and `suggestedName` become an empty text where they equal the event's `name`; a name that differs stays, and the recording stays in the list and opens. In a list, an entry of a task's `sinceTime.log` that names the event loses `eventId` and `eventName`, and the entry stays. The trash list`````
- Out of scope: `````opening the list or the recording online reads it again.````` became
  `````opening the list or the recording online reads it again. Apart from what point 1 names, any other place found where only a name stays until the next read online, with or without an id beside it, is named in the handover and not repaired here. An item that can still be opened offline is a defect of this issue.`````
- Acceptance criteria: `````holds its title or text, but for a name with no id beside it (*Out of scope*);````` became
  `````holds its title or text, but for a name that *Out of scope* lets stay;`````
- Acceptance criteria: `````no kept answer holds it, but for a name with no id beside it (*Out of scope*).````` became
  `````no kept answer holds it, but for a name that *Out of scope* lets stay.`````
- Acceptance criteria: `````is still shown offline, without the event's title. `/api/schema`````` became
  `````is still shown offline, without the event's title. The same table has one row each for a recording of a deleted event, listed and opened offline without the event's name while a name of its own stays, and for a task's `sinceTime.log` in a kept list, whose entry stays without `eventId` and `eventName`. `/api/schema``````

## Mail that only a relation names (2026-12-30, request 188)

**Question.** Point 4 does not ask about mail. A conversation or message that a kept answer names only as the relation of
another item carries no database there, so the client cannot tell that it is mail and asks about it once.

**Rejected.** To find the database of each relation through the kept schema: more code, for a question that changes
nothing for the person.

**Decision.** It is asked about like any other item. The controller accepted this only if the route never answers `404`
or `item_moved` for mail the person can still read. The desk checked it in the server:

- `GET /api/items/:id` in a space (`itemsHandler.ts`) finds any item of the space that is not deleted
  (`findItem`, `getItemsByIds`). It looks at the tenant and at closed app modules only, and no app module owns the mail
  databases (`appModuleCatalog.ts`). The role of the member, who added the conversation and in whose mailbox it lies
  play no part.
- Kept mail cannot be put in the trash by a member (`shared_mail_read_only`, `sharedMailWriter.ts`).
- `item_moved` is answered only after the space did not find the item, and only for a tenant of the person that holds it
  (`answerElsewhere`, `locateMovedItems`). Then the item left the space, and point 3 applies.
- Relations of an item of a space name items of that space only: a link of a personal conversation to a space is stored
  in the personal tenant (`personal_space_links`).
- Two kept conversations that merge leave one. The item of the other is erased, which its frame tells as a deletion
  already, and no route opens it by its old item id (`resolveKeptThreadId`). Its relations go to the one that stays.

No criterion repeated the old words.

**Exact changes**

- Task, step 4: `````items of a lost project, and mail.````` became
  `````items of a lost project, and mail the device keeps as mail (what an answer of `/api/mail/` or a query of a mail database shows, and an item whose kept answer names a mail database as its own). An item that only a relation of another item names is asked about like any other, whatever its database, as the answer does not say it.`````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-30.
Actor of *Names with no id beside them*: the same, 2026-12-30.
Actor of *Names of a gone event beside its id*: the same, 2026-12-30.
Actor of *Mail that only a relation names*: the same, 2026-12-30.
