## What was built

- `shared_project_places` with its store, the move writing it and the return giving areas and parent back; `GET /api/shared-projects/places`, `PUT /api/shared-projects/:projectId/place`, jobs that drop rows with a membership or a purged space.
- `GET /api/projects/:projectId/personal-links`, `GET /api/shared-projects/copies`.
- Relation reads of a personal item list targets in shared projects with `spaceId`; rules of one-or-many hold over edges and pointers; setting a single value of a personal item replaces edge and pointer in one transaction.
- Journal page links to Events of shared projects are kept as pointers.

## Readings of the record

- The pointer from the owner's parent project to the shared project stays beside the place (the preview of a share names shared subprojects by it); `PUT .../place` by the owner keeps it in step and leaves the place's own parent column empty. An owner who did not share the project gets the parent their place held as a member, where no pointer or edge is above the project.

## Known limits

- A parent that is shared later is restored only if it is back at the return.
- A subproject's pointer and its place parent can differ.
- An area removed while a return runs can stay on the returned item.
- A parent chain that the return refuses for depth can be accepted below a shared project.
- After two handovers, the sharer who set a parent as a member in between does not get it back at the return.
- A new owner who set a parent as a member, then as the owner linked and unlinked another by a relation route without writing the place, gets the member-time parent back.
- An earlier parent of a member's place row shows again after that member links and unlinks a parent by the relation routes, and a new owner's return can restore it. Record sp-93e1a6d3-1a38-4b60-9c6d-164ced19b7c4 (13/15) ends this limit.
