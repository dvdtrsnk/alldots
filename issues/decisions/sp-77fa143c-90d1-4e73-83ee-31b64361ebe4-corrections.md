# Decision: what 11/15 changes besides the pages it returns

Question: the branch of `sp-77fa143c-90d1-4e73-83ee-31b64361ebe4` (11/15, `1679f4043`) changes a shared type and sections of two documents that its record does not name. Are they part of the issue?

- **`PageDuplicateOutput.blockId` is `string | null`** (chosen). The record says that the duplicate of a returned page writes no block, so there is no id to answer. Options: *answer an id that names nothing*
  (rejected: the caller would look for a block that is not there), *refuse the duplicate* (rejected: the Task wants it).
- **The documents** say today that every original gets its document back with the updates of the space, and that a differing value is written to the original's notes. Both stop being true with this issue, so
  their sections belong to it, and the two tables to the list of tables. *Leave them to a later issue* is rejected: the documents would be wrong until then.
- The tests and fixtures the record already asks to change are named by their directories.

## Exact changes

Line breaks inside a quote are written as `⏎`.

`issues/items/sp-77fa143c-90d1-4e73-83ee-31b64361ebe4.md`:

- ````` *Subpages* (a returned page has no block and is no orphan) and *One owner, one writer* (both tables); `docs/architecture/tenancy-and-security.md`: what a copy never takes along. ````` became ````` *Subpages* (a returned page has no block and is no orphan), *One owner, one writer* (both tables) and *Documents and their items* (the original's document is not written on the way back); `docs/architecture/tenancy-and-security.md`: both tables in the list before *An operation that writes in two tenants*, the paragraph *What comes back* (a returned page in the place of the original's notes), and what a copy never takes along. `````
- ````` and its duplicate gets a row of its own. ````` became ````` and its duplicate gets a row of its own. The answer of `page.duplicate` then has `blockId` `null`. `````
- ````` - docs/architecture/{data-model-and-writes,tenancy-and-security}.md ````` became ````` - backend/packages/data/src/{__tests__,testSupport}/ (the tests and fixtures of the return and the copies)⏎- backend/packages/shared/src/genericOperations/port.ts (`PageDuplicateOutput.blockId` becomes `string | null`)⏎- docs/architecture/{data-model-and-writes,tenancy-and-security}.md (the sections of step 4) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
