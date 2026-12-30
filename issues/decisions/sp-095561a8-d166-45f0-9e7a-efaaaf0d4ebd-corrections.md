# Corrections to sp-095561a8-d166-45f0-9e7a-efaaaf0d4ebd

## A read under way when the order is written (2026-12-30, request 197)

**Question.** The Context said that the data layer lays the person's own writes over every answer whose request went out before the server acknowledged them. The implementer found that this does not hold for a read already running when the write is made. Does the Task change?

**Rejected.** To keep the sentence: `OfflineLayer.read` takes the state of the queue before it asks for the answer, so it knows no write made after that. To keep the versioned rule for the order because of it: that is the mistake this issue repairs.

**Decision.** Only the Context changes. The acknowledgement of the write tells the open lists to read again (`LayerState.settled`), so an old place shown by such a read lasts until that new read.

**Exact changes**

- Context: `````**A read from before the write still shows it.** The data layer lays the person's own writes, `PUT /api/items/:id/personal` among them, over every answer whose request went out before the server acknowledged them (`QueuedViews`). So the list does not need `WrittenTasks` for the order in a space.````` became
  `````**A read begun after the write shows it.** The data layer lays the person's own writes, `PUT /api/items/:id/personal` among them, over the answers of the reads begun after the write (`QueuedViews`), and the acknowledgement of the write starts a new read of the list. So the list does not need `WrittenTasks` for the order in a space. A read already running when the order was written can show the old place until that new read.`````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-30.
