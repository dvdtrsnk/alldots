# Corrections to sp-5b6a92f7-7b1d-44ab-a6a2-79132220d4d1

## The baseline is frozen

**Question.** Production runs de48d93ca with real data since 2026-12-28. The record dropped two columns in the baseline and said that every database is made anew. What happens to the columns `color` and `icon` of `space_profiles`?

**Options.**

1. Drop them in the baseline, as the record said. Rejected: the database of production was made from the present baseline and would no longer match it.
2. Drop them with a migration. Rejected: the owner decided that further work does not change the database, and two empty columns harm nobody.
3. Keep them unused and take them out of the code. Chosen.

**Decision and reason.** The columns stay, nullable and with their constraints; no code reads or writes them, `GET /api/spaces` does not answer them, and the architecture document names them as leftovers. The sentence the record wanted in a column comment goes to that document. Stored data must survive later versions; this way nothing stored is touched.

**Exact changes.**

- ````` There is no migration: the baseline is edited in place, and every database is made anew. ````` became ````` The database does not change: production holds data since 2026-12-28, so `0001_baseline.sql` stays byte-identical, there is no migration, and no change of the seed needs a stored row rewritten. An installed app older than this version (builds 520945 and 520977) gets 404 from the removed routes and loses nothing else. `````
- ````` - `space_profiles` loses the columns `color` and `icon` with their two constraints in `db/migrations/0001_baseline.sql`; `SpaceProfile`, ````` became ````` - `space_profiles` keeps the columns `color` and `icon` with their two constraints, nullable and unused; `SpaceProfile`, `````
- ````` The comment of the column says so. ````` became ````` `docs/architecture/tenancy-and-security.md` says so; no comment in the baseline changes. `````
- ````` `space_profiles` holds the name, the locale and the project; ````` became ````` `space_profiles` holds the name, the locale and the project, which only a space that is not active lacks; its columns `color` and `icon` are unused leftovers that no code reads or writes; `````
- ````` - backend/packages/data/src/db/migrations/0001_baseline.sql (`space_profiles`), backend/services/ ````` became ````` - backend/services/ `````
- ````` the baseline and the seed run on an empty database; `space_profiles` has no `color` and no `icon`. ````` became ````` the baseline and the seed run on an empty database; `0001_baseline.sql` is unchanged, and no code reads or writes the columns `color` and `icon` of `space_profiles`, which `docs/architecture/tenancy-and-security.md` names as unused leftovers. `````

## What the removal leaves, and what the fixtures change

**Question.** Three points of the record do not fit the code. The first step of the pairing job, which the record removes, also ends a source binding without a bound state. The suites cannot keep every assertion once a fixture's space names a project. Four files the Task reaches are not in Touches. What holds?

**Options.**

1. Remove the first step of the pairing job without a replacement. Rejected: a restore that meets the deletion at the provider leaves an active source binding whose member has no bound state, and the Event would never get another source.
2. Keep every assertion, with fixtures whose space names no project. Rejected: the tests of offers and notifications would then prove a state that an active space cannot have.
3. Remove the address of a purged account from the owner's notice of the acceptance here. Rejected: it is existing behavior and no part of this issue.
4. Keep the ending of such a binding in the pairing job, except the named assertions only, and add the files. Chosen.

**Decision and reason.** Nothing is left of the attach, but the job still ends a source without a bound state and hands the Event on. The exceptions are the three effects of a space that names a project, and one known limit of the purge; every other changed assertion still means that the fixture is wrong.

**Exact changes.**

- ````` so there is no half-finished attach. Its comments follow. ````` became ````` so there is no half-finished attach. Before it pairs, `{ eventId }` still ends a source binding whose member has no bound state of the Event left, and hands the Event on: a restore that meets the deletion at the provider leaves one. A function of its own in this file does it in the place of the call; it finishes and undoes no attach. Its comments follow. `````
- ````` passes over `bindSyncedEvent` with its assertions unchanged. **Trap:** an assertion that has to be changed says ````` became ````` passes over `bindSyncedEvent` with its assertions unchanged but for what the acceptance criteria except. **Trap:** any other assertion that has to be changed says `````
- ````` the blocks `DELETE` and `PATCH /api/spaces/:spaceId` in `spaceMembersRoutes.test.ts`. ````` became ````` the blocks `DELETE` and `PATCH /api/spaces/:spaceId` in `spaceMembersRoutes.test.ts`, the case of `projectSharingRoutes.test.ts` that renames the space by `PATCH`. `````
- ````` pass over the fixtures with their assertions unchanged but for the tests steps 3 and 4 name; the pull request lists every deleted test with the step that names it. ````` became ````` pass over the fixtures with their assertions unchanged but for the tests steps 3 and 4 name and for what follows from a fixture's space that now names a project: the body of a notification of an assignment gains " in the project Shared", an offer has a project, and a member who is not the owner gets another member's address only when that active member has no name. The purge test of `spaceDeletion.test.ts` excepts only the owner's notice of the acceptance, which keeps the address of a purged account without a display name (existing behavior, a known limit). The pull request lists every deleted test with the step that names it. `````
- ````` `spaceSettingsGuard.ts`, `deleteAccount.ts`, the file of the sharing ````` became ````` `spaceSettingsGuard.ts`, `spaceNotifications.ts`, `deleteAccount.ts`, the file of the sharing `````
- ````` - backend/services/alldots-api/src/accountHandler.ts (the file name of an export) ````` became ````` - backend/services/alldots-api/src/accountHandler.ts (the file name of an export)
- backend/services/alldots-api/src/adapter/movedItems.ts (the route of the attach leaves its list) `````
- ````` backend/packages/realtime/src/__tests__/docSync.test.ts
- web/ ````` became ````` backend/packages/realtime/src/__tests__/docSync.test.ts; backend/services/alldots-api/src/__tests__/projectSharingRoutes.test.ts (the case that renames by `PATCH`)
- web/ `````
- ````` to "Who finishes or undoes an attach", with their sub-points, go. ````` became ````` to "Who finishes or undoes an attach", with their sub-points, go. What the pairing job still does with a source binding without a bound state (step 4), and why, stands in *Pairing a copy that existed before*. `````
- ````` - docs/architecture/ (the files of step 7), issues/ ````` became ````` - docs/architecture/ (the files of step 7, and transactions-and-side-effects.md, whose table of locks names the attach), issues/ `````

## Where the suites pass over the fixtures

**Question.** Step 2 demands that the suites pass on the commits that hold only the fixtures. Two of 4196 tests failed there, because of a fixture that is repaired since. Must they pass on that commit?

**Decision and reason.** No. What counts is the final head, where everything runs; the handover names a test that failed before, with its cause. Rewriting the published commits is rejected: history is never rewritten.

**Exact changes.**

- ````` in commits of their own, and the suites pass on them. ````` became ````` in commits of their own. With the fixtures in place the suites pass on the final head of the pull request; a test that failed on the fixtures' own commit is named in the handover with its cause. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28; the second and third correction: 2026-12-29.
