# Corrections to sp-01b69e94-1796-4eed-8b73-12f6a153c2ce (mail, calendar events and people of a shared project on the iPhone and iPad)

## The sentence after a failed end, the subpage of a record and a file name (2026-12-28)

Questions of the implementer (thr_zchj4ikpr5) through the controller.

**1. Does the subpage of somebody else's health record say whose it is?**

- **No, it is read-only without the line** (chosen, a known limit). The state of the note editor says `readOnly` and no more, and the record's own page has the line. *The owner's name in the state of the editor* is rejected: a value through the shared layer and CoreKit for one line that stands a level above.

**2. What does a person read when the end of a sharing failed because of events?** `sharing.blocked.eventsNotSaved` ends with "then share the project".

- **A second key, `sharing.blocked.eventsNotSaved.end`** (chosen by the controller). Both screens know which of the two failed: a failed share leaves `ProjectSharingPhase.NONE`, a failed end `SHARED` (`ProjectSharingState`). The deletion of a shared project on the Mac is stopped by the obstacle of a failed end and uses the same sentence. `sharing.blocked.calendarSignIn` speaks of neither and serves both.
- *A known limit.* Rejected: the person would be told the opposite of what they do.
- *One sentence for both.* Rejected: "then try again" does not say what, and there is no such button.

**3. Which UI test has the project's list?** `SmokeFlowTests+SharedProject.swift`; a file `+SpaceMail` does not exist.

Exact changes in `issues/items/sp-01b69e94-1796-4eed-8b73-12f6a153c2ce.md`:

- ````` a file and a subpage of it likewise. ````` became ````` a file of it likewise; a subpage of it is read-only, without that line (known limit). `````
- ````` in the place of `sharing.failed.return`; `sharing.end` ````` became ````` in the place of `sharing.failed.return`, and for `eventsNotSaved` the sentence `sharing.blocked.eventsNotSaved.end`; `sharing.end` `````
- ````` | `sharing.blocked.calendarSignIn` | ````` became ````` | `sharing.blocked.eventsNotSaved.end` (after a failed end) | These events could not be saved to your connected calendar yet. Open each one, change or delete it, then end the sharing again. | Tyto události se zatím nepodařilo uložit do připojeného kalendáře. Každou otevři, uprav nebo smaž a pak sdílení ukonči znovu. |⏎| `sharing.blocked.calendarSignIn` | `````
- ````` each row of the table of step 4b, for both reasons; ````` became ````` each row of the table of step 4b, for both reasons; for `eventsNotSaved` the sentence after a failed end speaks of ending and in the other two places of sharing, `calendarSignIn` has one sentence for all three; `````
- ````` SmokeFlowTests+SpaceMail.swift ( ````` became ````` SmokeFlowTests+SharedProject.swift ( `````

Exact changes in `issues/items/sp-84bd84f8-1812-40cb-a373-a219e9327689.md`:

- ````` in `.none` and in `.shared` with an `obstacle` of events; there ````` became ````` in `.none` and in `.shared` with an `obstacle` of events, where the sentence for `eventsNotSaved` is `sharing.blocked.eventsNotSaved.end`; there `````
- ````` tells `sharing.failed.return.events` with the sentence of the reason in an alert ````` became ````` tells `sharing.failed.return.events` with the sentence of the reason after a failed end in an alert `````
- ````` in each of the three phases and for both reasons: the sentence, ````` became ````` in each of the three phases and for both reasons: the sentence (for `eventsNotSaved` after a failed end `sharing.blocked.eventsNotSaved.end`; `calendarSignIn` has one for all three), `````

## The hand trial and what could not be tried (2026-12-28)

The question, the options and the reasons are in `issues/decisions/sp-390f5223-6fda-4579-8d45-54a7fdacbdbe-corrections.md`, section *The hand trial and what could not be tried*. This record has the same rule for its criterion tried by hand.

Exact changes:

- ````` the pull request names the folder in the thread's storage on the Mac mini, outside the worktree, that holds a picture of each, and the pictures are not attached to the pull request: ````` became ````` the pull request names the folder in the thread's storage on the Mac mini, outside the worktree, that holds a picture of each scenario tried, and the pictures are not attached to the pull request. The pull request body has the trial table: every scenario is PASS, or NOT TRIED with its reason. A scenario that is NOT TRIED here is tried by sp-3e23e46f-de27-4f4e-936f-069c4a51487a or sp-c9ee45f8-5b88-407f-92fb-f0ea9846477d and does not block this pull request; a FAIL does. The same table, with the evidence of each row, is the file `trials/sp-01b69e94-1796-4eed-8b73-12f6a153c2ce/table.md` in a thread's storage on the Mac mini, and the pull request names its folder. These are the scenarios: `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.

Actor of *The hand trial and what could not be tried*: the same, 2026-12-28.
