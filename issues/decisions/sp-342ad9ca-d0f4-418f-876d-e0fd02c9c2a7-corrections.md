# Corrections of the issue sp-342ad9ca-d0f4-418f-876d-e0fd02c9c2a7

## A late area at an address in an ended space (2026-12-28)

The implementer (thr_q8us4esx3s) asked for three corrections: Task 1 names only the personal tenant, two files the code
needs are not in Touches, and tasks have no `priority`.

- **Chosen: Task 1 covers an address in an ended space of the person too.** A request to an ended space is followed
  through the person's personal words, and `bringOptions` reads the options from the personal tenant for it. So the
  owner's area would reach the space the project is in now, which is what this issue stops. A criterion proves it.
- *Rejected: leave the ended space to another issue.* It is the same call of `bringOptions`, and the leak would stay
  open until then.
- *Rejected: refuse a write of areas at such an address.* Every other late write there is followed.
- **Chosen: the check that an area is the person's own moves into `sharedProjectPlacesStore.ts`,** used by the route of
  places and by the followed write. *Rejected: a second copy of the check in `translateRequest.ts`.* The Task asks for
  the same refusal, and two copies can differ.
- **Chosen: an exception in epic 11 for `publicSurface.test.ts`,** which sp-5b6a92f7-7b1d-44ab-a6a2-79132220d4d1 changes too.
  *Rejected: a `Blocked by` edge.* One line of a list of names is no reason to hold either issue.
- **Chosen: a repeated create leaves a row that is there as it is.** The Task said only that the areas go into the row, so
  a create sent again with its idempotency key would undo areas the person chose since. *Rejected: write them each
  time,* for that reason.
- **Chosen: the example of an own option is `status`.** Tasks have no `priority`. *Rejected: no example,* for the
  criterion is easier to test with a real property.

Exact changes in `issues/items/sp-342ad9ca-d0f4-418f-876d-e0fd02c9c2a7.md`:

- ````` in the personal tenant of the person who writes, for a project that is in a space, ````` became ````` in the personal tenant of the person who writes, or in an ended space of theirs, for a project that is in a space, `````
- ````` the row is made when there is none. ````` became ````` the row is made when there is none. A create that is repeated leaves a row that is there as it is. `````
- ````` - backend/packages/data/src/projects/sharedProjectPlacesStore.ts ⏎ ````` became ````` - backend/packages/data/src/projects/sharedProjectPlacesStore.ts, sharedProjectViews.ts (the check of the areas moves from the route's code into the store) ⏎ - backend/packages/data/src/projectTransfer/exports.ts, backend/packages/data/src/__tests__/publicSurface.test.ts (the export of the write of the areas) ⏎ `````
- ````` - Late writes of an item at its old address, with every ````` became ````` - Late writes of an item at its old address, one in an ended space included, with every `````
- ````` and the person's row has it. ⏎ ````` became ````` and the person's row has it. The same create sent again after the person chose other areas keeps those. ⏎ - A project is shared, taken back and shared again. The owner sets an area at the address in the first space: the ⏎   owner's row has it, and its name is in no column of the second space. ⏎ `````
- ````` (as `priority`) ````` became ````` (as `status`) `````

Exact change in `issues/items/sp-5c245428-a287-4510-a69a-8b09b356ad28.md`:

- ````` whoever merges second takes the base in and runs the tests of the shared file again. ````` became ````` whoever merges second takes the base in and runs the tests of the shared file again. The same holds for sp-342ad9ca-d0f4-418f-876d-e0fd02c9c2a7 and sp-5b6a92f7-7b1d-44ab-a6a2-79132220d4d1 of epic 12, which both change the list in `publicSurface.test.ts`: the one adds a name, the other takes names out. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6.
Date: 2026-12-28.
