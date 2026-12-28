# Decision: Whose copies an invited person sees, and which files 13/01 changes

Question: section 3 gave an invited person an empty list of copies, while the client contract (section 4) says "for an invited person those they brought in". Which holds? And which files outside its list does the issue need? Asked by thr_syqmyb2w5i, both approved by the controller. Read at its branch, `506e7b5e3`.

- **The contract holds** (chosen): sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c lets an editor bring a person or company of their own into the project, and sp-09838d58-02a7-4449-ae5b-3ebc3f79698d a health record. They then have an original and a copy, as the owner does, and the client hides the copy only when it knows the pair. *An empty list* is rejected: it was written before those two issues, and every such record would be shown twice. The criterion that said "none for an invited person" changes with it.
- **The files are named** (chosen): the option of an area is removed in `propertyOptionRemoval.ts`, rows go with a membership or a project (`sharedProjectPlacesHooks.ts`, `domainWriteHooks.ts`, `tenantPurgeJob.ts`), the return gives the places back (`restorePlaces.ts`, split from `restoreParked.ts`), and the rule of one value counts rows too (`relationPointerValues.ts`, `pointerEdges.ts`, `movedItems.ts`). *One file for the routes, the store and the hooks* is rejected: a hook would import the routes. `relatedOps.ts` leaves the list, since it stays as it is.
- **One transaction in the personal tenant** (chosen; found while the records were compared). sp-80e30530-0b02-4807-9faf-954a102c7921 writes a pointer and the edge it replaces one after the other and relies on no read path reading pointers. This issue makes relation reads list them, so a read between the two writes would answer two targets of a relation that holds one. For a personal item both lie in the personal tenant, and the branch writes them in one transaction already. *Hiding one of the two in every read* is rejected: each reader would have to know the rule. For an edge in a space nothing changes: a read there knows no pointers.

## Exact changes

`issues/items/sp-8907ffd7-27f2-487c-b8fd-1b7c8abebf4e.md`:

- ````` An invited person gets an empty list, and the former owner keeps theirs after a handover while they are a member. ````` became ````` An invited person gets the pairs of what they brought into the project themselves (none otherwise), and the former owner keeps theirs after a handover while they are a member. `````
- ````` The rules of the relation (one or many) hold over edges and rows together. ````` became ````` The rules of the relation (one or many) hold over edges and rows together. A relation read lists the rows from here on, so where the edge of a personal item and the row that replaces it, or the other way round, both lie in the personal tenant, one transaction writes both; the two writes of sp-80e30530-0b02-4807-9faf-954a102c7921 stay for an edge in a space. `````
- ````` for the owner, none for an invited person or a stranger, none whose original is in the trash, ````` became ````` for the owner, for an invited person only what they brought in themselves and before that nothing, none for a stranger, none whose original is in the trash, `````
- ````` - A new link of a diary entry to a shared project is an edge after the return. ````` became ````` - A new link of a diary entry to a shared project is an edge after the return.⏎- A relation of a personal item that holds one item is set from a personal target to one in a shared project and back: every read answers exactly one target, also when a write fails half way. `````
- ````` - backend/packages/data/src/projects/sharedProjectPlacesStore.ts (new), backend/packages/data/src/projectTransfer/{personalSpaceLinksStore,returnMove,parts/items}.ts⏎- backend/packages/data/src/chokePoint/{relationOps,relationExpansion,relatedOps}.ts, backend/packages/data/src/journal/journalEventLinks.ts⏎- backend/packages/data/src/tenancy/spaceExportTables.ts, backend/services/alldots-api/src/ (`sharedProjectsHandler.ts`, `routeMatrix/`, `__tests__/`)⏎- docs/architecture/tenancy-and-security.md ````` became ````` - backend/packages/data/src/projects/{sharedProjectPlacesStore,sharedProjectPlacesHooks,sharedProjectViews}.ts (new), backend/packages/data/src/projectTransfer/{personalSpaceLinksStore,pointerEdges,restorePlaces,restoreParked,returnMove,parts/items,parts/itemsClasses,parts/edges}.ts (`restorePlaces.ts` is new)⏎- backend/packages/data/src/chokePoint/{relationOps,relationExpansion,relationPointerValues,propertyOptionRemoval}.ts (`relationPointerValues.ts` is new), backend/packages/data/src/journal/journalEventLinks.ts⏎- backend/packages/data/src/{domainWriteHooks,index}.ts, backend/packages/data/package.json (exports), backend/packages/data/src/__tests__/⏎- backend/packages/data/src/tenancy/{spaceExportTables,tenantPurgeJob}.ts, backend/packages/shared/src/genericOperations/rows.ts (the target with a `spaceId`)⏎- backend/services/alldots-api/src/ (`sharedProjectsHandler.ts`, `adapter/movedItems.ts`, `routeMatrix/`, `__tests__/`)⏎- docs/architecture/{tenancy-and-security,data-model-and-writes}.md `````
- ````` `docs/architecture/tenancy-and-security.md` (the two tables, the routes). ````` became ````` `docs/architecture/tenancy-and-security.md` (the two tables, the routes), `docs/architecture/data-model-and-writes.md` (where the areas and the parent of a shared project are kept, the ids without a key). `````

## One parent, and which reads list shared targets (2026-12-28)

Two questions of thr_syqmyb2w5i after the third review round of its pull request, decided by the controller (thr_47nas5ebvw) and compared with the branch `bb/shared-spaces-13-01-place`, commit 221749e29.

- **The earlier parent of a place is a known limit here, and sp-93e1a6d3-1a38-4b60-9c6d-164ced19b7c4 ends it** (chosen). The parent of a shared project is a pointer, or a column of the place row for a member who is not the owner. The relation routes write the pointer only, so the column shows again when the pointer goes. *Repairing it in this issue* is rejected: it was the third round on the same mechanism, and six issues wait for this one.
- **`GET /api/items/:id/relations` lists no shared target** (chosen). The Task named the reads in a parenthesis, and the review took it for examples. *Adding the route* is rejected: no screen of the client contract reads a shared target from it.

How sp-93e1a6d3-1a38-4b60-9c6d-164ced19b7c4 does it, compared with the code:

- **Writing the pointer empties the column** (chosen). Where a pointer is, the column is then empty already, so unlinking needs no write and there is nothing for a read or the return to bring back. Every pointer of the relation routes is written by `writePointerEdge`, the choke point's path for a link that crosses tenants, and the column by the store of its own table; no second writer appears.
- **The share writes no parent into the row** (added): it writes the pointer in the same move, and the column of a former owner would show again after a handover.
- **The read treats every role alike** (added): the exception for the owner hid the parent of a member who became the owner, although the return restores it.
- *Emptying the column when the link is removed* is rejected: four paths remove a pointer (the delete, the set, the edge that replaces it, the undo), one writes it.
- *The pointer alone, for members too* is rejected: a pointer below a project of the member's own is named when that project is shared, and the preview would name a project of somebody else.

It waits for sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e and sp-342ad9ca-d0f4-418f-876d-e0fd02c9c2a7, which change the same files.

Exact changes in `issues/items/sp-8907ffd7-27f2-487c-b8fd-1b7c8abebf4e.md`:

- ````` The pin and its order stay the member values they are. ````` became ````` The pin and its order stay the member values they are. Known limit until sp-93e1a6d3-1a38-4b60-9c6d-164ced19b7c4: a member who set the parent with `PUT .../place` and then links the project to another one and unlinks it by the relation routes sees the earlier parent of the place row again, and the return can restore it when they have become the owner. `````
- ````` A title is not read across tenants; the client has it. ````` became ````` A title is not read across tenants; the client has it. These are all the reads that list shared targets: `include=relations` and the item pages; `GET /api/items/:id/relations` is not one of them. `````

In `issues/items/sp-2b40b0a0-dc8f-4aaf-884c-81d7e0258d2b.md`:

- ````` the epic has fourteen. ````` became ````` the epic has fifteen. `````
- ````` (12/12, more CI shards for the backend integration tier) was added on 2026-12-26 and waits for nothing. ````` became ````` (12/12, more CI shards for the backend integration tier) was added on 2026-12-26 and waits for nothing. sp-93e1a6d3-1a38-4b60-9c6d-164ced19b7c4 (15/15, one parent of a shared project per person) was written on 2026-12-28 from the review of sp-8907ffd7-27f2-487c-b8fd-1b7c8abebf4e; it comes last of those that change the same files, after sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e and sp-342ad9ca-d0f4-418f-876d-e0fd02c9c2a7 of epic 11, and sp-3208b86f-a02f-449e-9f38-2e79493f2ca1 waits for it. `````

In `issues/items/sp-3208b86f-a02f-449e-9f38-2e79493f2ca1.md`:

- ````` sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e, sp-877f5873 ````` became ````` sp-de1fcaa0-ba73-474f-9c17-0a2ffb23a92e, sp-93e1a6d3-1a38-4b60-9c6d-164ced19b7c4, sp-877f5873 `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-26.
Actor of *One parent, and which reads list shared targets*: the same, 2026-12-28.
