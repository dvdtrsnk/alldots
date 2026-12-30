# Corrections to sp-71dc7fe4-e709-445b-aac2-ad81466263f5

## What the implementation found (2026-12-30, request 191)

**Question.** The implementer built the record and asked for four corrections. The controller accepted them, each to be checked against the code.

- *Files.* The rules of which field names an item need a file of their own, because detekt limits the functions of `ItemCopies.kt`. Whether `arguments` is that of an approval request is known by the path of the answer, so `ItemSweep.kt` hands the path over.
- *A fourth place.* `leftWithout` ends with a search for the id in every text field of the answer (`holdsValue`). It compares the `value` of a facet's choice too, also a member's id, which comes without a `label`.
- *`properties` never taken away.* The answer about a task goes as a whole when its `sinceTime.log` names an Event that is gone: only in a list the log entry loses the Event (`withoutNamesOf`). The record promised more than that.
- *A field the table did not have.* The candidates of an Inbox card carry a `seriesId` with no `kind`.

**Rejected.** Taking the Event out of the log in the task's own answer too: the task opens offline from its row in a kept list as it is (`OfflineLayer.itemCopy`, `OfflineStore.newestObject`). A criterion proves it; if it fails, this is the way. Counting the candidates of an Inbox card: `/api/inbox/cards` is served in the person's own tenant only, and nothing is lost or shown to anybody else.

**Decision.** All four, as the exact changes say.

**Exact changes**

- Context, the table: `````| `value` beside `label` and `count` | `/api/databases/:id/facets` | yes for a relation; for a select it is the option's key, which is no UUID, and a member's id comes without a `label` |````` became
  `````| `value` beside `label` and `count` | `/api/databases/:id/facets` | yes for a relation; for a select it is the option's key, which is no UUID, and a member's id comes without a `label` |⏎| `seriesId` beside `occurrenceDate`, with no `kind` | `context.candidates[]` of `/api/inbox/cards`, which only the person's own tenant has | the repeating Event, but it is not counted: a known limit (Out of scope) |`````
- Context, under the table: `````So three things are wrong, and no other: the series of a task, the fields directly in `properties`, and the arguments of a foreign tool.````` became
  `````So four things are wrong: the series of a task, the fields directly in `properties`, the arguments of a foreign tool, and a member's id in a facet (`value` beside `count` with no `label`), which the search for an id still standing compares.`````
- Task, point 4: `````4. **The `properties` of an item that is still there are never taken away**, neither from a row nor from an answer about the item. A row or an answer about an item goes with its own `id`.````` became
  `````4. **The `properties` of an item that is still there are never taken away because of a field that names no item.** The answer about a task whose `properties.sinceTime.log` names an Event that is gone still goes, as today; the task then opens offline from its row in a kept list.⏎5. **`value` beside `count` with no `label`** in a facet is not compared.`````
- Touches: `````- `mobile/shared/data/src/commonMain/kotlin/cz/alldots/app/data/ItemCopies.kt`````` became
  `````- `mobile/shared/data/src/commonMain/kotlin/cz/alldots/app/data/ItemCopies.kt`⏎- `mobile/shared/data/src/commonMain/kotlin/cz/alldots/app/data/ItemFields.kt` (new): which field names an item⏎- `mobile/shared/data/src/commonMain/kotlin/cz/alldots/app/data/ItemSweep.kt`: it hands over the path of the answer it reads the ids of`````
- Out of scope: `````- The projection of a deletion that waits````` became
  `````- The series of an Event in `context.candidates[]` of `/api/inbox/cards`: a kept card can go on offering a day of a repeating Event that was deleted, in the person's own tenant only, until the cards are read again.⏎- The projection of a deletion that waits`````
- Acceptance criteria: `````- One table test over every row of the table in the Context, each````` became
  `````- One table test over every row of the table in the Context but the Inbox's, each`````
- Acceptance criteria: `````- The existing tests of `RemovedItemTest`````` became
  `````- A task whose `properties.sinceTime.log` names a gone Event, with a kept `GET /api/items/<task>` and a kept list that has its row: the removal of the Event removes the task's own answer, and the task still opens without a connection, with its `properties`, from the row.⏎- The existing tests of `RemovedItemTest``````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-30.
