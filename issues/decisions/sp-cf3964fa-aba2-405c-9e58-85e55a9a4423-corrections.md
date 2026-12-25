# Decision: how long a sharing waits for a working run, and what becomes of the run

Question: the record lets a move wait "up to 10 minutes" for a run that is working and then close it. From when does the time count, and does the work go on in the space? Asked by the controller after the same question on `sp-ed8198a2-9de2-4d91-a787-9ee3930f842a`. Read at `acdef6625`, with `projectTransfer/parts/agent.ts` and `agentStops.ts` of pull request 2544 at `416a07e5e`.

- **From the creation of the transfer** (chosen), as for a transcription that runs: the time is on the transfer already and bounds the wait of the whole move. *From the first attempt that finds the run* is rejected: it needs a column for a difference nobody sees.
- **The run is closed as `interrupted` and not started again** (chosen). Runs are the owner's history and stay with them. *Go on in the space, as a transcription does* is rejected: a run has no checkpoint, so its writes would be made a second time, in front of the members, with what it read in the owner's other databases.
- *Wait without an end* is rejected: one long run would hold the project back.

## Exact changes

`issues/items/sp-cf3964fa-aba2-405c-9e58-85e55a9a4423.md`:

- ````` A run that is working is waited for up to 10 minutes and then closed; a new run ````` became ````` The move waits for a run that is working until the transfer is 10 minutes old, counted from the creation of the transfer; after that it closes the run in the owner's tenant as an error with the code `interrupted`, and nothing starts it again, neither there nor in the space. A new run `````
- ````` - After two rounds of sharing and ending, ````` became ````` - A sharing that meets a working run moves nothing and leaves the run alone while the transfer is younger than 10 minutes. An attempt after that ends the sharing as done and the run as an error with the code `interrupted`, and the space has no run of it.⏎- After two rounds of sharing and ending, `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
