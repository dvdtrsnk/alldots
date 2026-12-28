# sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e handover: [shared-spaces-13 14/14] Move a single item between two shared projects

## What was delivered

- A single item moves from one shared project into another for the person who owns both: `moveBetweenOwnTenants` with three tenant steps in one transaction (source space, the person's own tenant, target space). `POST /api/items/:id/move-to-project` no longer answers `item_not_shareable` with `reason: null` for this way, dry run included.
- `projectTransfer/moveItemBetween.ts` prepares and moves, `insertBetween.ts` writes the target, `betweenEvents.ts` and `betweenEventsInTheWay.ts` carry events. The transfer job runs them as the plan `itemBetween`.
- A page that returns to a space it left is merged into the document it left there, before the transaction.
- A conversation the target space keeps already stays the one it keeps: what arrives joins it.
- The move waits for a change of guests that is still on its way to the calendar.
- Kept mail goes with a moved project: a conversation that a staying project shows too stays and the target gets a copy. The members' bodies are asked for first and their links to the projects that left are deleted afterwards.
- `docs/architecture/tenancy-and-security.md` describes the third tenant and what its step may write. The sentence of section 6 of the client contract that began with "Until" is removed.

## Entry points and contracts dependents build on

- `takeItem(half, waiting, overrides?)` takes a set out of a space; `insertMovedAgent` writes the agent of moved projects.
- A refused move between two spaces of which the person owns one answers `403 space_owner_required`.

## Tests

`__tests__/moveItemBetween.test.ts` (the acceptance criteria, stops after each step, statement log, the two table comparisons, kept mail, agent there and back) and `services/alldots-api` `moveItemRoute.test.ts`.

## Deviations from the specification and spec seams

- The preparation of the files of a company, which the record implies for copies made from originals, is unreachable: the companies database is locked and has no file or image property.

## Known limits

None known.

## Follow-ups from review

See the pull request.
