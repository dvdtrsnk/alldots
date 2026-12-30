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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-30.
