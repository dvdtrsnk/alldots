# Decision: how long a sharing waits for a working run, and what becomes of the run

Question: the record lets a move wait "up to 10 minutes" for a run that is working and then close it. From when does the time count, and does the work go on in the space? Asked by the controller after the same question on `sp-ed8198a2-9de2-4d91-a787-9ee3930f842a`. Read at `acdef6625`, with `projectTransfer/parts/agent.ts` and `agentStops.ts` of pull request 2544 at `416a07e5e`.

- **From the creation of the transfer** (chosen), as for a transcription that runs: the time is on the transfer already and bounds the wait of the whole move. *From the first attempt that finds the run* is rejected: it needs a column for a difference nobody sees.
- **The run is closed as `interrupted` and not started again** (chosen). Runs are the owner's history and stay with them. *Go on in the space, as a transcription does* is rejected: a run has no checkpoint, so its writes would be made a second time, in front of the members, with what it read in the owner's other databases.
- *Wait without an end* is rejected: one long run would hold the project back.

## Exact changes

`issues/items/sp-cf3964fa-aba2-405c-9e58-85e55a9a4423.md`:

- ````` A run that is working is waited for up to 10 minutes and then closed; a new run ````` became ````` The move waits for a run that is working until the transfer is 10 minutes old, counted from the creation of the transfer; after that it closes the run in the owner's tenant as an error with the code `interrupted`, and nothing starts it again, neither there nor in the space. A new run `````
- ````` - After two rounds of sharing and ending, ````` became ````` - A sharing that meets a working run moves nothing and leaves the run alone while the transfer is younger than 10 minutes. An attempt after that ends the sharing as done and the run as an error with the code `interrupted`, and the space has no run of it.⏎- After two rounds of sharing and ending, `````

## What confirms somebody else's change (2026-12-26)

Question: a heartbeat may run in the owner's tenant again when "the owner was the last to change it". Does any change by the owner count, a rename too, and does a line added from a drift finding confirm the instructions? Asked by thr_s72igjysyq; the controller accepted.

- **Only an act that shows the owner has the task before them confirms it** (chosen): writing the task, and switching on a heartbeat that waits for review. *Any change by the owner* is rejected: with a rename, a new time or a pause the owner says nothing about a task an editor wrote, and it would then run in the owner's own tenant, where an agent may write to nearly everything. *Nothing but an explicit step of review* is rejected: who writes the task has said what it is to do.
- **The row names whose change is unconfirmed, and not who changed it last** (chosen), since the second would forget the editor with the owner's next rename. A heartbeat nobody else changed names nobody and needs no confirmation: *ask the owner to confirm their own new rule* is rejected.
- **A line from a drift finding confirms nothing** (chosen). It is appended without the owner reading the rest, so the text keeps its last author, and a proposed text goes on waiting. *Treat it as a save of the owner* is rejected: one tap on a finding would accept an editor's whole text.
- The words "confirmed" and "unconfirmed" are defined in the Task once, and the criterion refers to it.

Exact changes in `issues/items/sp-cf3964fa-aba2-405c-9e58-85e55a9a4423.md`:

- ````` It runs again when its task, rule and state are those from before the sharing or the owner was the last to change them; otherwise, and when a member made it, it comes back switched off and marked for review, and reaches no agent until then. `project_heartbeats` therefore records who changed it last. ````` became ````` It runs again when its task, rule and state are those from before the sharing or the owner confirmed it last, which means that no change of another person is unconfirmed; otherwise, and when a member made it, it comes back switched off and marked for review, and reaches no agent until then. `project_heartbeats` therefore records whose change is unconfirmed: a change by another person names that person, and one that the owner alone changed names nobody and runs again; once somebody is named, the owner takes it over only by writing the task or by switching on a heartbeat that waits for review, and a rename, a new rule or any other switching by the owner does not. `````
- ````` and the owner's `PUT` of a text or of `{ "proposed": "accept" | "discard" }` ends it. ````` became ````` and the owner's `PUT` of a text or of `{ "proposed": "accept" | "discard" }` ends it. A line the owner adds by resolving a drift finding confirms nothing: the text keeps its last author and a pending proposed text stays. `````
- ````` and the owner can accept or discard it. Unchanged ones run on. ````` became ````` and the owner can accept or discard it. Unchanged ones run on, and so does a changed one that the owner confirmed last (as the Task defines): `project_heartbeats` records whose change is unconfirmed (as the Task defines). One whose rule, task or state the owner alone changed in the space runs again as it is now. A table over what the owner does to a heartbeat an editor changed: writing its task and switching it on while it waits for review confirm it; a rename, a new rule, switching it off and on again otherwise do not, and it comes back switched off and marked for review. A line the owner adds by resolving a drift finding to a text an editor saved last leaves that text unconfirmed, and one added while a proposed text waits leaves the proposed text there. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25, *What confirms somebody else's change* 2026-12-26.
