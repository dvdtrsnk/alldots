# Corrections to sp-46db8f9c-c0ae-4647-bd0c-0ce149c89407

## The copy keys, and what closes a sheet from elsewhere (2026-12-31, request 221)

**Question.** The implementer found that the new words of the dialog also need their keys in `mobile/scripts/architecture-policy.json`, which *Touches* did not name, and that some ways to close the sheet do not start in the sheet that holds the take. Do those ask too?

**Rejected.** Asking there as well: a notification, a link and a second sheet close every sheet of the tab through the app's navigation, which knows nothing of a recorder. A question there is another change than the one of this issue.

**Decision.** *Touches* names the file. The ways from elsewhere stay as they are and are named as out of scope.

Exact changes:

- *Touches*, after ````` - `mobile/docs/architecture.md` `````: added ````` - `mobile/scripts/architecture-policy.json` (the three copy keys of the Recordings dialog) `````
- *Out of scope*, before ````` - A second tap on the icon of the tab in front, `````: added ````` - What closes every sheet of a tab from somewhere else than the sheet that holds the take: a notification or a link the person taps, and the attendee name (or the move of one occurrence of a task) in a second sheet opened over it, for example from the event row of a transcript pushed over the page. The recording goes without a question there, as before. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-31.
