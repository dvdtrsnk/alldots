# Decision: what 11/08 does not tell about events, and projects without a sharing

Question: thr_kjqw6gkj54 built `sp-5ba81059-535d-4c56-b30e-f5b11f5880d3` (11/08) and met three cases its record leaves open. The controller accepted the corrections. Read at `c0e5c4e4c` and in the branch of 11/08.

- **A project in a space made by hand answers 404** (chosen): no transfer brought it there, so there is no state, no root and nothing to end. *Answer `none`* is rejected: it offers a share that would have to start from a space, which no move does. *Answer `shared`* is rejected: `end` brings a project back to where its share took it from, and this one came from nowhere. No client lists such a project, and sp-5b6a92f7-7b1d-44ab-a6a2-79132220d4d1 removes these spaces.
- **A bound event whose later change needs a sign-in is a known limit** (chosen). The move waits for a locked series with a pending push and for a waiting change of guests (`parts/events.ts`), and ends after half an hour as `no_progress`. *Name it as `calendarSignIn` now* is rejected: the reason of a waiting change of guests is in its job, not in a push the function reads, and both need an account that lost its sign-in between a change and the share. *Move it without waiting* is rejected: a locked series records no change for its source at the move, so the change would be lost. Nothing is lost by the limit: nothing moves, and after the sign-in a new try goes through.
- **An event that has not reached its calendar is not counted in `connectedCalendarEvents`** (chosen). *Count it* is rejected: whether it gets there is not known yet, and the count is made of the kind `bound`. The wording covers the whole kind `unsent`, so also an event whose calendar was changed. The criterion that compares the preview with the move leaves such events out, because the move waits until they are bound.

The client contract says all three as well: it promised a sharing for any project the person can read, and a client reads `reason` and the count from it.

## Exact changes

`issues/items/sp-5ba81059-535d-4c56-b30e-f5b11f5880d3.md`:

- ````` and answer 404 for one the user cannot read. ````` became ````` and answer 404 for one the user cannot read. A project that a space made by hand holds (no transfer brought it there) has no sharing: every sharing route answers 404. `````
- ````` The preview counts the events it concerns (`connectedCalendarEvents`). ````` became ````` The preview counts the events it concerns (`connectedCalendarEvents`). An Event still waiting to reach its calendar (kind `unsent`: its first push, or the one after a change of its calendar) is not counted. `````
- ````` `calendarSignIn` for one of the kind `unsent` whose push carries one of `ACCOUNT_PUSH_ERROR_CODES`. It gives id, name, ````` became ````` `calendarSignIn` for one of the kind `unsent` whose push carries one of `ACCOUNT_PUSH_ERROR_CODES`. **Known limit:** a bound Event with a pending push that needs a sign-in (one of a locked series, or a change of guests) is not named; its move ends `no_progress` and moves nothing, and so does a new try until the sign-in. The function gives id, name, `````
- ````` kind by kind, for a project with every kind the preview names. ````` became ````` kind by kind, for a project with every kind the preview names and no event that still waits to reach its calendar. `````

`issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-client-contract.md`:

- ````` space, at `/api/projects/...` without a space in the path. ````` became ````` space, at `/api/projects/...` without a space in the path. A project that a space made by hand holds has no sharing: every route here⏎answers `404 not_found`, also to a person who can read it. `````
- ````` - `failure.reason` is `null` when nothing but a new try helps. ````` became ````` - `failure.reason` is `null` when nothing but a new try helps. One case is not told apart: an event already in its calendar whose later⏎  change waits for a sign-in (one that only its calendar changes, or a change of guests) ends the share as `no_progress` with the reason `null`. `````
- ````` are the events among `shared.events` that stay in the owner's Google or⏎other connected calendar. ````` became ````` are the events among `shared.events` that stay in the owner's Google or⏎other connected calendar, without those still waiting to be saved there. `````

## How fast the preview answers with many connected events (2026-12-26)

Question: the preview was to answer within a second for a project of 5,000 items, whatever they are. Events of a connected calendar are read one by one, about 2 ms each, and 5,000 of them took 11 s on the Mac mini (measured for PR #2621, reported by the controller). What does the record ask for?

- **One second with up to 300 such events among the 5,000 items, and the limit is named** (chosen; the second became three, see *Three seconds for the preview*). A project with more of them gets its answer later, and the answer is right. *One second for any 5,000 items* is rejected: it needs a second way to read the connected events in bulk, beside the one that decides for a single event, for a project hardly anybody has. *No number* is rejected: a preview that grew slow for ordinary projects would then break nothing.
- No criterion and no other record repeats the number for the preview.

Exact changes in `issues/items/sp-5ba81059-535d-4c56-b30e-f5b11f5880d3.md`:

- ````` It answers within a second for a project of 5,000 items and changes nothing. ````` became ````` It answers within a second for a project of 5,000 items of which up to 300 are events of a connected calendar, and changes nothing. **Known limit:** such events are read one by one (about 2 ms each; 5,000 of them took 11 s on the Mac mini). `````

## Three seconds for the preview (2026-12-27)

Question: with 300 events of a connected calendar among its 5,000 items the preview took 2.1 s on the Mac mini (measured for PR #2621, reported by the controller), not the second the record asked for. Is the code to become faster or the number to change?

- **Three seconds, with the measured time beside it** (chosen). The preview is asked once, before a sharing that itself takes longer, and nothing is written while it runs. *One second* is rejected: it needs a second way to read a project in bulk beside the one that decides what may be shared, and two ways can disagree. The number of connected events and the known limit stay.
- The client contract and the records of the apps name no time for the preview.

Exact changes in `issues/items/sp-5ba81059-535d-4c56-b30e-f5b11f5880d3.md`:

- ````` It answers within a second for a project of 5,000 items of which up to 300 are events of a connected calendar, and changes nothing. ````` became ````` It answers within three seconds for a project of 5,000 items of which up to 300 are events of a connected calendar (measured 2.1 s on the Mac mini), and changes nothing. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26, *Three seconds for the preview* 2026-12-27.
