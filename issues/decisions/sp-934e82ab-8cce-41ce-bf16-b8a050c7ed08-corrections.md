# Decision: what the build of files and pages corrects in its record

Question: thr_rr4dwi986c built sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08 (branch `bb/shared-spaces-11-04-take-a-project-s-files-and-p-thr_rr4dwi986c`, `4b2526640`)
and found the list of files too short and two sentences the code cannot follow. They were read against that code.

1. **Files the Task needs.** Options: *keep the list and move the code into the named files* (rejected: the order of the move, the return and the copies of the
   earlier issues have to change with their new parts), **name what the Task needs** (chosen): all of `projectTransfer/`, the purge of the trash, the list of exported
   tables, the kinds of a copy and the document with the lock order. Four files of `docs/` stay as they are and leave the list.
2. **The lock on the parent of a subpage.** Options: *add `FOR KEY SHARE`* (rejected: each of the three operations already takes the parent `FOR NO KEY UPDATE`, which is
   stronger, before it writes), **say that the lock is there** (chosen). The move takes its items `FOR UPDATE`, so either one waits for the other, and the later one sees
   what the first did. The rule in `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-project-transfer.md` says "at least `FOR KEY SHARE`" and holds.
3. **A blob without a hash.** Options: *fill the hash in the target's row* (rejected: a blob without one, today only the speech of a Semp message, is one no upload is
   compared with; with a hash it would meet the unique index of the tenant and be merged with another file), **keep the hash in the transfer's record only**
   (chosen). It still proves the copy. It follows that such a file is copied also when the target has the same bytes, which the criterion on shared files says from now on.

## Exact changes

`issues/items/sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08.md`; line breaks inside a quote are written as `⏎`:

- ````` A missing hash is computed. A worker ````` became ````` A missing hash is computed into the transfer's own record; the blob row keeps the source's, so one without a hash gets none in the target either. A worker `````
- ````` A target that already holds the same hash keeps its blob and the reference goes there. ````` became ````` A target that already holds the same hash keeps its blob and the reference goes there; a blob without a hash always gets a row of its own. `````
- ````` - Whoever makes, converts or duplicates a subpage takes the item under which it is put `FOR KEY SHARE`, because `parentItemId` has no foreign key. ````` became ````` - Whoever makes, converts or duplicates a subpage has to hold the item under which it is put, because `parentItemId` has no foreign key. `docs/pageOperations.ts` does so already: `lockLiveItem` (for a new or converted one through `lockLiveParent`) takes that item `FOR NO KEY UPDATE`, which waits for the move and then finds no item, so nothing changes there. `````
- ````` - backend/packages/data/src/projectTransfer/parts/{files,pages}.ts, backend/packages/data/src/projectTransfer/{prepareBlobs,preparePages,transferSteps}.ts, tests⏎- backend/packages/data/src/db/migrations/0001_baseline.sql (`docs`, `project_transfer_blobs`, `project_transfer_pages`) ````` became ````` - backend/packages/data/src/projectTransfer/ (the whole directory), tests and their fixtures in backend/packages/data/src/testSupport/⏎- backend/packages/data/src/db/migrations/0001_baseline.sql (`docs`, `project_transfer_blobs`, `project_transfer_pages`, the kinds `file` and `page` of `project_transfer_copies`) `````
- ````` - backend/packages/data/src/docs/{docsStore,docPersistence,docHistory,pageTrash,pageOrphanSweep,pageOperations,pageOwnerDatabase,pageConvertApproval}.ts⏎- docs/architecture/data-model-and-writes.md, docs/architecture/tenancy-and-security.md (the sections named above) ````` became ````` - backend/packages/data/src/docs/{docsStore,docPersistence,docHistory,pageTrash}.ts and the new `docs/detachedParent.ts`⏎- backend/packages/data/src/chokePoint/itemTrash.ts and backend/packages/data/src/trash/purgeExpiredTrash.ts (a trashed subpage of a shared project is not purged)⏎- backend/packages/data/src/tenancy/spaceExportTables.ts (the two new tables)⏎- docs/architecture/data-model-and-writes.md, docs/architecture/tenancy-and-security.md, docs/architecture/transactions-and-side-effects.md (the sections named above) `````
- ````` (bytes cross as a copy, now also by the transfer). ````` became ````` (bytes cross as a copy, now also by the transfer). `docs/architecture/transactions-and-side-effects.md`: the lock order of the move, with `doc_snapshots` before `docs`. `````
- ````` - A file with the bytes of one the target already has is shared, not refused, in both directions. ````` became ````` - A file with the hash of one the target already has is shared, not refused, in both directions; one without a hash is copied, also when the target has a file with the same bytes, and still has none afterwards. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
