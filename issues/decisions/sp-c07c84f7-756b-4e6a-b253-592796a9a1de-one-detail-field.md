# A change of the description or link of a locked event sends that field only

Correction of `sp-c07c84f7-756b-4e6a-b253-592796a9a1de` ([shared-spaces-11 11/13]): one rule of Task section 3, one acceptance criterion and the baseline's entry in `## Touches`. Asked by the controller.

## Question

A change of the description or the link of a locked Event made `private_details` of the writer's binding false. The flag covers both fields, on the series and on all its days. So the next push writes the space's value of the field nobody changed over the member's private one, and the next sync brings private values into the space. Is there a small change that ends this?

## Decision and reason

Yes: the flag stays, and the push sends the field that was changed.

- **A flag per field was not taken.** `privateDetails` goes through some twenty files of the sync, the push, the move and the attach route, with its conditions in about ten of them, and open issues change several of these files. It would also not be enough: the flag belongs to the binding, so a change of the series' link would still give away the link of each day.
- **Sending only the changed field** needs one column beside `person_fields`, its writer in the hook that records the intent, and one condition where `boundEventFields` puts the member's own values in for a binding with private details. What makes the flag false (`sharesDetails`) goes.
- What it costs: when the member later changes that description in their calendar, the space keeps its own, as for every binding with private details. Nothing private is lost or shown by that.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-c07c84f7-756b-4e6a-b253-592796a9a1de.md`, in their order there:

```diff
-- **The change goes out through the writer's own calendar.** When the writer's binding is an `observer`, the pre-lock hook makes it the `sourceOfTruth` first, in the write's transaction, under the rows a handover holds; the former source becomes an `observer` (a `mirror` too). While a push of the Event waits, the write is `409 conflict`. When the change is one of description or link, `private_details` of that binding becomes false in the same transaction, else the push would leave it out.
+- **The change goes out through the writer's own calendar.** When the writer's binding is an `observer`, the pre-lock hook makes it the `sourceOfTruth` first, in the write's transaction, under the rows a handover holds; the former source becomes an `observer` (a `mirror` too). While a push of the Event waits, the write is `409 conflict`. `private_details` of that binding stays as it is. When it is true and the change is one of description or link, the push sends the field that was changed, and only that one: `bound_event_push_state` names it (`detail_fields`, written with the intent for the item that was changed, a day included), and for the other one the push goes on taking the value of the member's own version, as for every binding with private details. A further change through the same binding adds its field while the push is not `sent`; one through another binding starts anew. Neither field is ever brought from that member's calendar into the space. For an Event without a lock nothing changes.
-- backend/packages/data/src/db/migrations/0001_baseline.sql (the role and its index, `event_calendar_facts`, `shared_companion_events`, `event_days_elsewhere`, the refusal of a push)
+- backend/packages/data/src/db/migrations/0001_baseline.sql (the role and its index, `event_calendar_facts`, `shared_companion_events`, `event_days_elsewhere`, the refusal of a push, `bound_event_push_state.detail_fields`)
+- **Private details stay.** A member with a writable copy has a description and a link of their own in it, on the series and on one day of it. They change only the description in the space, then only the link, then the time, each on the series and on that day: the provider gets the changed field and keeps the member's own value of the other one and of the other item; the same when the push meets a newer version and is repeated. After the next sync no value of theirs is in the space.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
