# Handover: a new thing made in a shared project goes there, also offline

Repository-Issue: sp-e7b28fbe-0940-4fad-a0ec-2a09b6efbc57

## Delivered behavior

- **What was read of a shared project stays known** when a later read fails (`MergedCatalogRepository`, remembered in
  `TenantStates`). A project never read gives its root alone and is in `ProjectTree.unread`; every tenant whose last
  read failed is in the new `ProjectTree.unanswered`. The root of a listed shared project is always the space's.
- **A new task takes the tenant of its project** (`NewTaskPlace`): the list's catalog, else the projects read once
  more, else `ItemTenants.known`. A project none of them knows is not sent; the draft comes back with a notice.
- A move to a project the list does not know says so. A new subtask names the tenant of its parent.
- A linked mail project missing from a tree whose space did not answer is an error, not gone.
- `SharedTasksLiveSDKTest` and `ProjectMailLiveSDKTest`: the fake servers answer and announce what the real one does.

## Notes for dependants

- A missing project in a `ProjectTree` is known to be gone only when its tenant is not in `unanswered`.

## Known limits

- A task added before anything was read, when the second read fails too and `ItemTenants` names a space the person
  only reads, is sent; the server refuses it.
- A slower, older read of the projects can replace what a newer one remembered; it shows only if a later read fails.
