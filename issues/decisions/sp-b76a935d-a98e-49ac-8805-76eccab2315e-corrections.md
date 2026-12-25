# Decision: what the build of the return corrects in its record

Question: thr_kjfs4jkxd2 built sp-b76a935d-a98e-49ac-8805-76eccab2315e (branch
`bb/shared-spaces-11-03-09-move-a-project-back-when-thr_kjfs4jkxd2`, `88d63cd31`) and found five points in which the record is silent or says something else than
the code has to do. They were read against that code.

1. **Content no part can bring back yet.** Options: *bring back what can be moved and purge the space* (rejected, the purge erases the rest, which somebody
   made), *forbid files and pages in a project space until then* (rejected, a rule for a few days in every writer), **refuse the return and change
   nothing** (chosen). A project with such content is not shared today, but a member can add some afterwards. sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08,
   sp-ed8198a2-9de2-4d91-a787-9ee3930f842a and sp-cf3964fa-aba2-405c-9e58-85e55a9a4423 each say that they add their content "in both directions", so none needs a change.
2. **How long the 409 holds.** Options: *until the transfer is finished* (rejected; after the move the space is `deleting`, and to answer 409 there would tell a former
   member that a project was there), **until the move, then 404** (chosen). A handover is refused during any transfer: a share that has not settled still sends the
   invitations of the owner who started it.
3. **What the purge asks.** Options: *compare every table with a fresh seed* (rejected, the seed of a later version differs and every purge would stop), **items and
   databases** (chosen). A view, an option or a grant cannot be written after the move, and the move takes them; a new criterion proves that before the purge.
4. **Files the Task needs** and the list did not name.
5. **Rows of `mail_thread_space_links`.** They are in the owner's tenant and name the space. sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce wants the owner's own thread back
   with an ordinary edge `Threads.project`, which is the same result, so nothing there contradicts. sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 removes the table later. Options:
   *leave them to it* (rejected, a link of today would point to a purged space), **turn them into edges here** (chosen).

## Exact changes

`issues/items/sp-b76a935d-a98e-49ac-8805-76eccab2315e.md`; line breaks inside a quote are written as `⏎`:

- ````` role changes, removals and a handover are refused with `ConflictError` `project_transfer_running` until the transfer is finished or failed. Members keep working until the move. ````` became ````` role changes and removals are refused with `ConflictError` `project_transfer_running` until the move; afterwards the space is `deleting` and these answer 404 as for any deleted space, and after a return that failed they work again. A handover is refused during any transfer, a share that has not settled included. Members keep working until the move. `````
- ````` database, view and option that the seed did not make. ````` became ````` database, view and option that the seed did not make. A part of `transferParts.ts` that is not built refuses in this direction too: until sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08, sp-ed8198a2-9de2-4d91-a787-9ee3930f842a and sp-cf3964fa-aba2-405c-9e58-85e55a9a4423 are in, a space that holds files, pages, events, recordings or agent content ends the return `failed` with `project_not_shareable`, and nothing changes. Otherwise the purge would erase what no part took. Each of the three opens both directions for its part. `````
- ````` becomes a `Threads.project` edge in the same way (the space's own mail: sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce). ````` became ````` becomes a `Threads.project` edge in the same way, and so does a row of the owner's `mail_thread_space_links` that names this space, for as long as that table exists (sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 puts pointers in its place); the row is deleted. The space's own mail comes back with sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce. `````
- ````` begins with a check that only rows of its seed are left. When anything else is there, ````` became ````` begins with a check that no item and no database beyond those of its seed is left. Views, options and grants are not asked for: the move takes every view and grant that the seed did not make and gives the owner's property every option (a criterion proves it before the purge), and nothing writes them once the move has committed, since a member finds no membership and work without a member no `active` space. When an item or a database is there, `````
- ````` `personalSpaceLinksStore.ts`, `parts/`, tests) ````` became ````` `personalSpaceLinksStore.ts`, `parts/`, the new files of the return, tests) `````
- ````` {spaceDeletion,deleteAccount,membershipsStore,spaceInvitations,spaceMembers,tenantPurgeJob}.ts⏎- backend/packages/data/src/tenancy/forEachActiveTenant.ts and the openers of memberless content work in a space ````` became ````` {spaceDeletion,deleteAccount,membershipsStore,spaceInvitations,spaceMembers,spaceProfilesStore,tenantPurgeJob}.ts⏎- backend/packages/data/src/tenancy/forEachActiveTenant.ts, backend/packages/data/src/db/pool.ts, backend/packages/shared/src/tenantScope.ts and backend/packages/queue/src/index.ts (the tenant row that memberless content work holds in a space)⏎- backend/packages/data/src/inbox/proposalReferenceInvalidation.ts (the `spaceId` of card results), backend/packages/data/src/docs/pageMarkdown.ts (the paragraph in an original's notes), backend/packages/data/src/index.ts `````
- ````` and a handover, an acceptance and a removal during a return, are refused with the named error. ````` became ````` and an acceptance and a removal between the start of a return and its move, are refused with the named error, and with 404 after the move. A handover is refused during a share that has not settled and during a return.⏎- A space with a file, a page, an event, a recording or agent content whose part is not built ends the return `failed` with `project_not_shareable`; the space stays `active` with all of it, and the personal tenant is unchanged. `````
- ````` - The purge refuses a space with one planted item outside the seed, and the item is moved. ````` became ````` - The purge refuses a space with one planted item outside the seed, and the item is moved.⏎- With a view, an option and a grant that a member made in the space: after the move and before the purge the space holds no view and no grant beyond those of its seed, and the owner has all three. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
