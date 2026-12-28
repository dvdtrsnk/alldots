## What was built

- `shared_project_places` with its store, the move writing it and the return giving areas and parent back; `GET /api/shared-projects/places`, `PUT /api/shared-projects/:projectId/place`, jobs that drop rows with a membership or a purged space.
- `GET /api/projects/:projectId/personal-links`, `GET /api/shared-projects/copies`.
- Relation reads of a personal item list targets in shared projects with `spaceId`; rules of one-or-many hold over edges and pointers; setting a single value of a personal item replaces edge and pointer in one transaction.
- Journal page links to Events of shared projects are kept as pointers.

## Readings of the record

- The pointer from the owner's parent project to the shared project stays beside the place (the preview of a share names shared subprojects by it); `PUT .../place` by the owner keeps it in step.

## Known limits

- A parent that is shared later is restored only if it is back at the return.
- A subproject's pointer and its place parent can differ.
- An area removed while a return runs can stay on the returned item.
- A parent chain that the return refuses for depth can be accepted below a shared project.
