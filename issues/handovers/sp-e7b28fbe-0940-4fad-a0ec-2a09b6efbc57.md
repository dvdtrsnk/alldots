# Handover: a new thing made in a shared project goes there, also offline

Repository-Issue: sp-e7b28fbe-0940-4fad-a0ec-2a09b6efbc57

## Delivered behavior

- **What was read of a shared project stays known** when a later read fails (`MergedCatalogRepository`, remembered in
  `TenantStates`). An older, slower read does not replace what a newer one
  remembered. A project never read gives its root alone and is in `ProjectTree.unread`; every tenant whose last
  read failed is in the new `ProjectTree.unanswered`. The root of a listed shared project is always the space's.
- **A new task takes the tenant of its project** (`PlaceNewTask`, `shared/domain`, a file beside those the record's
  Touches name): the list's catalog, else the projects read once more, else `ItemTenants.known`. A project none of them
  knows is not sent; the draft comes back with a notice. A space the registry names is only read
  when the projects read by then say so; else the task is sent and the server refuses a viewer.
- A move to a project the list does not know says so. A new subtask names the tenant of its parent.
- A linked mail project missing from a tree whose space did not answer is an error, not gone.
- `SharedTasksLiveSDKTest` and `ProjectMailLiveSDKTest`: the fake servers answer and announce what the real one does.

## Notes for dependants

- A missing project in a `ProjectTree` is known to be gone only when its tenant is not in `unanswered`.

## Known limits

- None.
