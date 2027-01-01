# Corrections of sp-f5a378c5-4ef7-4770-8911-5fbe0c91241c

## The task of the weekly cleanup is a word of the seed (2027-01-01, request 246)

**Question.** The record said that the seed reads the `seed.` keys of three catalogs, and had the implementer look for other words in the manifests only. The thread that carries out the issue found one that the seed itself writes: `journalWeeklyCleanup.task` (`journalWeeklyCleanupAction.ts`, called by `seedSystem.ts`).

**Decision.** By the controller on 2027-01-01; the owner was not asked. The key is named, and the check covers the seed and the manifests. The other key of that catalog with the same beginning is read when the cleanup runs and does not count. The last criterion allowed that no file is named, which cannot be.

Exact changes:

- Task 1: ````` the keys that begin with `seed.`, which the seed reads from the catalogs of `calendar`, `sleep` and `inbox`. A file without such a key leaves the digest, those of `seed/i18n/` among them. The implementer checks that no manifest writes other words and names the place in the code; if one does, its keys count too. ````` became ````` the keys that begin with `seed.`, which the seed reads from the catalogs of `calendar`, `sleep` and `inbox`, and `journalWeeklyCleanup.task` of the catalog of `journal`, which it writes as the task of the weekly cleanup (`seedSystem.ts`, `createJournalWeeklyCleanupHeartbeat`). A file without such a key leaves the digest, those of `seed/i18n/` among them. The implementer checks that the seed and the manifests write no other word of a catalog and names the place in the code; if one does, its key counts too. `````
- Acceptance criteria: ````` keeps the digest, and that a changed `seed.` key, migration, seed file or manifest changes it. ````` became ````` keeps the digest, and so does `journalWeeklyCleanup.duplicatesHeading`, which is read only when the cleanup runs; and that a changed `seed.` key, `journalWeeklyCleanup.task`, migration, seed file or manifest changes it. `````
- Acceptance criteria: ````` names the `i18n` files whose words reach the database, or says that there are none, with the place in the code. ````` became ````` names the `i18n` files whose words reach the database, with the place in the code. `````

## Actor and model

Actor: `claude-delegated-by-david`, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: `claude-opus-5-6`. Date: 2027-01-01.
