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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
