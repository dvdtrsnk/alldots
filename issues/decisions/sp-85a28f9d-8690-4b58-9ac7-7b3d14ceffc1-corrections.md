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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-30.
Actor of *Names with no id beside them*: the same, 2026-12-30.
