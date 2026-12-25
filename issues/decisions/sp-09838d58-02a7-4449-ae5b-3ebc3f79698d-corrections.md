# Decision: what the copies of health records keep, and what an export leaves out

Question: building `sp-09838d58-02a7-4449-ae5b-3ebc3f79698d` (11/14, thr_vb34ggnuhr) needed columns and files its record does not name, and an export still held a value of a withheld record. The controller
agreed. Read at `9a3148cce`.

- **`removed_project_ids`** (chosen). A record shown at two projects can be taken off one by another member; `removed_at` can only say that all of it is gone. Options: *write the person's row at once*
  (rejected: it lies in another tenant, and one transaction never writes in both).
- **`source_item_id`, `source_blob_id` and `storage_key`** (chosen). The job compares the whole, so it has to know which original a file or subpage copies; and bytes that were written before their row
  would stay on the disk after a stopped run. *Compare by name and content* is rejected: two documents can share both.
- **The account.** `ON DELETE CASCADE` alone is rejected, for it would leave the copies in the spaces with nothing that names them; the copies are erased first.
- **The options.** The export already left out the items. The label of an option somebody made for their record ("Oncology") is a value of it and stood in the property all the same. *Leave out all custom
  options* is rejected: the owner's own are theirs.
- *Touches* was compared with the commits of the branch; besides the agreed files it names `types.ts` (the mark in `ItemRow`) and the triggers of the baseline that refuse a write.

## Exact changes

Line breaks inside a quote are written as `⏎`.

`issues/items/sp-09838d58-02a7-4449-ae5b-3ebc3f79698d.md`:

- ````` - Tenant table `shared_health_records` of the space: `item_id` (the copy), `user_id` (whose it is), `source_item_id`, `suspended_at` (the original is in the trash), `removed_at`; and `shared_health_record_items`: every further item the copy is made of (its files, subpages), unique over the item and the copy. A document of two shown records is there once with a row for each and goes with the last. No answer shows `source_item_id` to anybody but `user_id`. ````` became ````` - Tenant table `shared_health_records` of the space: `item_id` (the copy), `user_id` (whose it is), `source_item_id`, `suspended_at` (the original is in the trash), `removed_at`, `removed_project_ids` (the projects somebody else took the record off, until the job has written that into the person's row).⏎- Tenant table `shared_health_record_items`: every further item the copy is made of (its files, subpages), unique over the item and the copy, with `source_item_id` and, for a file, `source_blob_id` (which original it copies) and `storage_key` (the key reserved for its bytes before they are written, so that a stopped run leaves none that nothing names). A document of two shown records is there once with a row for each and goes with the last.⏎- No answer shows a `source_item_id` of either table to anybody but the person the record belongs to. `user_id` references `users` with `ON DELETE CASCADE`. **Trap:** the cascade takes the rows only, and after it nothing knows the copies; so the deletion of an account erases the person's copies in every space before the user goes. `````
- ````` leaves out these items, their documents, blobs and edges, but for those of the person who asks; ````` became ````` leaves out these items, their documents, blobs and edges, and the custom options of Health records that only those copies use (the label of an option is a value of the record), but for those of the person who asks; `````
- ````` - An export of the owner holds nothing of the record of another member, and of their own everything. ````` became ````` - An export of the owner holds nothing of the record of another member, the label of an option only that record uses among it, and of their own everything. `````
- ````` {copiesStore,copyRecord,syncSharedCopy,transferSteps,transferTables,shareMove,returnMove,returnTake}.ts ````` became ````` {copiesStore,copyRecord,pointerEdges,sharedCopyHooks,syncSharedCopy,transferSteps,transferTables,shareMove,returnMove,returnTake}.ts `````
- ````` (the two tables, the kind) ````` became ````` (the two tables, the kind, the triggers of the guard) `````
- ````` - backend/packages/data/src/{domainWriteHooks,index}.ts, backend/packages/data/src/chokePoint/ ````` became ````` - backend/packages/data/src/{domainWriteHooks,index,types,worker}.ts, backend/packages/data/src/blobs/blobsStore.ts, backend/packages/data/src/db/pool.ts, backend/packages/data/src/idempotency/idempotentTransaction.ts, backend/packages/data/src/testSupport/, backend/packages/queue/src/⏎- backend/packages/data/src/chokePoint/ `````
- ````` backend/packages/data/src/tenancy/{membershipsStore,spaceExportTables}.ts ````` became ````` backend/packages/data/src/tenancy/{membershipsStore,spaceExportTables,tenantExportJob}.ts `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
