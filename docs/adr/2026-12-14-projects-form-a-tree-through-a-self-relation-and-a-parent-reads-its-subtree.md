---
status: accepted
date: 2026-12-14
area: [backend, mobile]
supersedes: []
superseded-by: null
---

# Projects form a tree through a self relation and a parent reads its subtree

## Context

The owner wants a project to hold subprojects: a large project is split into parts, and the parent shows everything its
parts hold (tasks, files, events, mail threads, people) without anyone copying it there. A subproject can later move
under another parent, and a project can become top level again.

What existed when this was decided:

- Projects had no hierarchy. A task, file or event relates to a project through an ordinary relation edge, and a task has
  one project (`Tasks.project` is single-valued), so a task cannot belong to a parent and to its child at once.
- Pages keep their parent in a JSON property (`parentItemId`), which is not an edge: related counts, search and
  realtime do not follow it, and no cardinality rule applies to it.
- Projects had no relation to itself. A domain adds a rule to an edge write through a relation edge write hook, which
  runs in the write's own transaction (`docs/architecture/data-model-and-writes.md`, _Domain hooks and registries_).
- The architecture rule for a hierarchy walk is the iterative, per-level `getItemPath` shape.
- Alldots is unreleased and its schema is one baseline recreated on every deploy
  (`docs/architecture/migrations-and-seeding.md`), so the seed is edited in place and no existing account is reconciled.

Rejected:

- **A parent id in a JSON property, as Pages do.** A parent set that way is no edge, so the related counts, the search
  index and the realtime invalidations that already follow every edge would each need a second path for it, and nothing
  would limit a project to one parent.
- **Copying or rewriting content onto the parent.** Moving a subproject would need a bulk rewrite of every item that
  points at it, a task could not keep both projects, and the copies would drift from the content they copy.
- **A materialized path or a closure table.** Both are extra state that every move must keep in step with the edges, for a
  tree that is small (ten levels at most) and read through indexed edges anyway.
- **An iterative walk in application code for every read.** The related counts, the item lists and their counts, and the
  facets are single statements over a filter; a filter that needs one query per level cannot be part of them.
- **`SERIALIZABLE` isolation for the guard instead of locks.** It turns the race into serialization failures that every
  caller of an edge write would have to retry.
- **More than one parent per project.** An item related to a project through two parents would be counted twice, and
  the cycle check would no longer be a walk up one chain.
- **Writing a row of every ancestor when something below it changes.** Counts are derived when they are read, so a write
  to an ancestor would exist only to announce a change: it would move the ancestor's version and `updatedAt`, send
  `item` events for rows that did not change, and fail the `ifVersion` of a client that is editing the ancestor.

## Decision

- **A tree through a self relation.** `Projects.subprojects` (side A) and `Projects.parent` (side B) are the two
  properties of one `one_to_many` system relation of the Projects database to itself. The stored edge goes from the
  parent (item A) to the child (item B). It is an ordinary edge written through the choke point, so related counts,
  search and realtime come with it. A move is one `relation.set` on `parent`, and clearing the parent removes the edge.
- **Content is read through the subtree, never copied.** An item keeps its direct project. The filter
  `relation_in_project_subtree` `{ property, value }` matches an item related to the project `value` or to any live
  project below it, and `relation_path_in_project_subtree` `{ path, value }` does the same for an item whose
  intermediate item (two relations: item to intermediate, intermediate to Projects) is related to it. The reads that scope content by a project (the related collections of a project, the mail thread
  list with its changes and facets, the transcript list) take `includeSubprojects`, default `true`, where `false`
  returns the project's own content only. A creating write is never widened: an item created in the parent's detail
  belongs to the parent.
- **The subtree is one `WITH RECURSIVE`, and this is an exception to the iterative walk.** The filter compiles into the
  statement of a list, a count or a facet, so the whole subtree is read as one uncorrelated subquery, evaluated once per
  statement. It stays bounded the way the iterative walk is: by ten levels, and by the ids already on the path, so a
  cycle in stored edges (which the guard refuses to write) ends the walk instead of looping. A project that is trashed
  ends its branch, so everything below it is left out, and the project a walk starts from is not checked.
- **A guard for every edge write.** `projects/projectTreeGuard.ts` is registered as a relation edge write hook and delete
  hook, so it runs for every writer and every write path, from either property. It refuses with a `ValidationError`
  carrying `details.code`, in this order: `projectParentSelf`, `projectSystemNotNestable`, `projectParentCycle`,
  `projectDepthExceeded` (`details.maxDepth`, 10). A system project, one that carries `systemActive` (true or false), is
  never a parent or a child: the system creates those projects as the anchors of the app modules and the system
  databases, and the lists a person manages leave them out (`USER_PROJECTS_FILTER`). The guard measures the stored tree,
  trashed projects included, since a trashed project keeps its edges and a restore must not be able to close a cycle or
  pass the limit.
- **Ten levels, root is level 1.** One constant (`PROJECT_TREE_MAX_DEPTH`) is shared by the guard and by every walk, so a
  walk reaches every project a stored tree can hold and its cost has a fixed bound.
- **Locks and isolation.** The guard decides inside the write's transaction, under the relation definition's cardinality
  lock and a tenant-scoped lock on the projects tree, both held to the end of the transaction, and relies on READ
  COMMITTED, so of two moves that are fine alone and not together the second is refused. No writer of a tree edge may
  raise the isolation level. The writers that announce a project's ancestors read them under the same tree lock in
  shared mode, held to their commit: a move of an ancestor then either committed before the read or waits for that
  writer, so no ancestor is announced before the record that changed its counts is committed. A write of an edge to a
  project, or a trash or restore of a project, therefore waits for a move that has not committed. The order of the locks
  and what each holder excludes are in `docs/architecture/data-model-and-writes.md`, _The project tree_.
- **What a subproject does not inherit.** Only the place in the tree. Not AGENT.md and guidance, heartbeats, MCP grants,
  database grants, mail signals (domains, addresses, keywords), `company` (the derived `Events.company` stays through the
  direct project), status and deadline. Whatever grants authority to an agent or tells it what to do stays with the
  project it was written for, so a person moving a project cannot widen an agent's reach by accident. People are read
  through the subtree like any other related content; mail signals are the project's own, and the tree only decides
  between several matches of one thread.
- **Trash changes no tree edge, and a purge removes only the purged project's own edges.** Trashing a parent does not
  trash its children. An edge to a trashed project is not live, so the children read as top level and nest again when it
  is restored. A purge removes the edges with the project's `item_relations`, and the children stay as roots.
- **Status does not cascade.** Closing a parent does not close its children, and a child finishing does not touch the
  parent.
- **A change below a project is announced to its ancestors, not written to them.** A project's counts are derived when
  they are read and stored nowhere. A thin `relation` invalidation after commit goes to the ancestors of a project when
  its parent changes, when a trashed or restored project has a parent, and when a record's edge to a project is
  created or deleted. A client that shows a project's counts fetches them again on one. The invalidation has no
  `updatedAt` and no ancestor row moves.
- **Clients build the tree from the `parent` relation.** A client treats a parent that is trashed or missing as no
  parent, builds roots and children with a function that is safe against a cycle, and moves a project with one
  `relation.set` on `parent`. It shows the guard's four codes as typed failures. It asks for the relation explicitly
  (`include=relations&relations.parent=`, or `include.relations` of a query): `parent` is empty for a root and for a
  trashed parent, and `subprojects` is capped at 50 per item, so the tree is built from each project's `parent`. It
  sends `includeSubprojects` on the reads above, reads the delete impact's top-level `subprojects` (present for a
  project only, so an absent field is 0), and fetches a project's related counts again on an ancestor invalidation.

## Mobile

How the mobile apps do what the last Decision bullet asks. The state and the actions live in `mobile/shared`; the Apple
and Android screens only render them
([[2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting]],
[[2026-10-24-mobile-copy-localized-natively-from-typed-state]]).

- **One tree function.** `ProjectTree` (`shared/domain`) is the only place that knows what lies below a project. The
  rows of the all-projects page, the Move-under picker, a project's subprojects, the subtree of its task list and the
  close offer all ask it. It is built from each project's `parent` and does not recurse. A project whose parent is not
  in the list (trashed, or not shared), is itself, or would close a cycle is a top-level project; of the projects of a
  cycle, the one that comes last in the incoming order is cut loose, so one list always gives one tree. A project listed
  twice counts once, as its first entry says. `PROJECT_TREE_MAX_DEPTH` is the server's ten.
- **A move is one `PUT /api/items/:id/relations/parent`** with `{"targetItemId": id}`, or `null` to clear the parent,
  through the same write path as every other write, so offline it waits in the ordered queue
  ([[2026-11-23-mobile-writes-wait-in-an-ordered-queue-without-a-connection]]). The device shows the move while it
  waits: the screen applies it at once (the project under its new parent, that parent open), and the queued request is
  projected into the kept answers (`QueuedWriteProjection` rewrites `relations.parent` of a kept projects page and of a
  kept item), so a read the offline layer answers from the device agrees with the screen. A move that a live server
  refuses is undone on the screen. A queued move that the server refuses later is dropped and counted with the other
  refused writes, and the kept answers are read again, which puts the project back where the server has it. A kept
  answer written before this decision has no `relations.parent` to rewrite, so it shows no projected move until the next
  read online.
- **A move the tree already knows is invalid is refused on the device and sends nothing.** `MoveProject` asks
  `ProjectTree.refusalOfMove`, which checks in the server's order: itself, a system project on either side, a parent
  that lies below the project, a tree that would pass ten levels. Clearing the parent and a move under the parent the
  project already has are never refused. The server stays the authority, because the device's tree can be stale: its
  four refusals (`details.code` `projectParentSelf`, `projectSystemNotNestable`, `projectParentCycle`,
  `projectDepthExceeded`) come back as the same typed `ProjectTreeRefusal` (`OWN_PARENT`, `SYSTEM_NOT_NESTABLE`,
  `CYCLE`, `DEPTH_EXCEEDED`; the first is not named `SELF` because Swift reads `.self` as a metatype), a value of
  `ProjectMoveOutcome.Refused`, never a message. The screen shows the value as its own localized text. Any other failure
  of the write is a `FailureKind` like every other write.
- **The tree page reads the skeleton whole.** A tree needs every project to know where each one belongs, so the
  all-projects page, when the whole Projects database is shown (not a related list), reads every matching item and every
  project with its `parent` relation expanded (`include.relations` of the query), at most 1000 of each
  (`QUERY_ALL_LIMIT`; a longer list is cut there), and shows no next page. The quick
  filter, the search and the filters do not hide the way to a match: the projects above a match are kept, dimmed when
  they do not match themselves, in each section the match is in (below). System projects are left out of that list
  because the device sends the database's `collectionFilter` with every query it makes (`CollectionFilters`): the
  server applies that filter itself only to the counts that ask for it with `collection: true`, never to a query. The
  catalog's read of the tree (`CatalogRepository.projectTree()`, for the pickers and the task list) sends no filter, so
  a system project is in that tree, marked `system`, and the guards and pickers leave it out. The Move-under picker
  asks `ProjectTree.moveTargetsOf`, which is `refusalOfMove` run over every project, so it offers exactly the projects
  a move would not refuse: neither the project itself, nor anything below it, nor a system project, nor a project so
  deep that the subtree would pass ten levels; the screen adds no rule of its own. The picker offers "Top level" only
  while the project has a parent (`MovePicker.canClearParent`).
- **The tag sections of the all-projects page stay, and the tree is nested inside them.** The decision of
  [[2026-12-05-a-collections-declared-property-sections-its-list-instead-of-a-chip-bar]] holds for the Projects
  database as for every other collection: the list is sectioned by `tags`, a project is in the section of each of its
  tags, the section of the projects with none is always shown, a section heading collapses it, the rows of a section
  follow the order of the status options, and a project is dragged from one section to another
  (`CollectionAction.MoveToSection`). The tree is inside a section, and it changes one thing of that decision: a
  section can list a project whose own tags do not include the section's value, when the project lies under a project
  the section shows (below), so "a project with several tags is listed once per tag" holds for
  `CollectionSection.rows` and no longer for the tree rows. `CollectionSection.rows` stays the flat list of the
  section, the projects that hold its value, and `CollectionSection.tree` holds the section as `ProjectTreeRow` rows,
  each with its depth in that section, its number of children, whether it is open, whether it is dimmed and whether it
  has a parent (`hasParent`). The shared layer fills `tree` only where the database nests, the list layout is shown and
  its section property is one the person can move (`sectionsMovable`, not a system property); in the gallery, on the
  board, under a system section property, in a database that has no section property and in every other list `tree`
  is empty, the sections are drawn flat, and a screen draws a section as a tree only when its `tree` has rows. Inside
  one section:
  - A project is a top-level row of the section unless the project it lies under is shown in the same section; it is
    then listed under that project and is not a top-level row as well. The project is still in the section of each of
    its tags, so it can be a top-level row in one and nested in another, as one of its parents is shown in the first
    and not in the other.
  - The projects below a project that a section shows are shown under it, in the order of the database, whatever their
    own tags, when they match what the list is narrowed by or lie above a project that does (a done project that the
    quick filter hides, with nothing that matches below it, is not shown), and so are theirs by the same rule, so a
    project shows its subprojects in every section it is shown in. A project whose parent is trashed or unknown reads
    as a top-level project, and a cycle is cut by `ProjectTree` as above. Depth is counted from the section, and a tree
    nests as deep as the server allows, ten levels.
  - The top-level rows of a section follow the order of the status options and then the order of the database. A row
    is listed only while every project above it in the section is open.
  - A project that does not match the quick filter, the search or the filters is shown, dimmed and open, above a
    project that does, from the one just above it up to the first project that matches. That first match is not dimmed,
    and is shown in the section when it is one of the section's own projects or lies below a project the section shows
    (the rule above), and otherwise is not. So a matching child hangs under its dimmed parent in every section the
    child is in.
  - Whether a project is open is one fact per project, kept in the shared ViewModel
    (`CollectionAction.Tree.ToggleExpanded`) and the same in every section that shows it. Every project that has
    children starts open, the project another one is moved under is opened, and Retry forgets what was opened and
    closed. A dimmed project is always open.
- **A drop on a project sets its parent, and a drop on a section sets the tag.** The drop on another project's row is
  `CollectionAction.Tree.Move`, a drop on the Top level zone, which stays under the list while some project lies under
  another, is the same without a parent, and a row's menu offers "Top level" while the project has a parent. A project
  cannot be dropped on itself or on a row below it in the same section: such a row does not light up and takes no drop.
  It answers the drag as one that does not accept it (`.forbidden`, no drop performed) instead of standing aside, so
  that the drag is not handed to the section around it, which would take the project out of its parent. That the
  system resolves nested drop destinations so was not seen on a running app: the row's answer is unit tested, the
  outcome is the intent of the design. A drop on a section is `MoveToSection`:
  - A project with no parent is moved by `MoveToSection` writing the tags, as every item of a sectioned collection is.
  - A project that lies under another one is moved by the same `MoveToSection`, which the shared layer writes as one
    defined action in two halves. First the parent is cleared (`PUT /api/items/:id/relations/parent` with `null`), and
    only when the server has that, the tags are written with the version the project had, because a relation write
    bumps no version. Both halves are shown at once, and the list is read again after the second, also when it failed.
    A read that the window's own change announcement starts between the halves sees the parent cleared and the tags
    not yet written, so the project can show in its old section until the tag write ends; the read after the second
    half is the last, so the list ends as the server has it.
  - A clearing that is refused or fails is undone and shown as the failure of a move under a project is, and nothing
    else is written, so the tags are left as they were. A tag write that fails after the clearing leaves the project at
    the top level with its tags put back, and shows that failure. A drop on the section the project was dragged from
    (`from` equal to `to`) only clears the parent and writes no tags, also when the project is shown in that section
    only because its parent is and holds none of its value: it then stays where its own tags put it, which may be
    another section. A drop that would give the project the value it holds already only clears the parent too.
  - Offline, the two writes wait in the ordered queue
    ([[2026-11-23-mobile-writes-wait-in-an-ordered-queue-without-a-connection]]), the clearing first. Replay keeps
    that order, a refusal drops only the write it refused, and a conflict on the tag write is retried with the current
    version. A clearing that the server refuses only at replay, which the device could not see, does not keep the tag
    write from being replayed; the project then ends up in the section with its parent kept.
  - A project that is shown only as a dimmed parent is not among the loaded items, so a drop of it on a section is
    ignored. A section whose value is derived, or that is not movable, refuses the drop before anything is written, and
    a project whose earlier write is still running is not moved again, whether the move is a drop on a section or on
    a project.
- **`includeSubprojects` is sent where the server reads it.** A project's related lists (`CollectionScope.Related`,
  whose filter is `relation_in_project_subtree` when it is on and `relation_contains` when it is off) and the facets of
  the mail list take it always, and the mail thread list and its changes take it only when they name a project, because
  without `projectId` the parameter has no meaning. The scope's own default is `false`, a plain direct relation, which
  is right for every collection but a project's, and the places that open a project's lists set it: the project's
  detail, the Tasks filter and the mail list start at `true`, and their "Only this project" switch sends `false`. The
  switch is on when the flag is off, and each of the three screens reads and writes it through one helper. The kept
  mail list is one file per view, so the flag is part of the view key. The project task list does not send it: the
  device holds the tasks and reads their subtree from `ProjectTree.subtreeOf`, so the list and the tree can never
  disagree.
- **`ItemFilterMatch` reads the subtree filter as the project itself.** The device evaluates a filter for an item it
  made up while the write waits. `relation_in_project_subtree` is matched as a direct target (the device knows which
  project the person was in, not which projects lie below it), so an item tied to a subproject shows in the parent's
  kept list only once the server has it. `relation_path_in_project_subtree` matches nothing, as every node the device
  does not know does, because the intermediate item of that path is not among what the device made up. Both rather leave
  an item waiting than show it where it does not belong.
- **Closing a project can close what is below it.** The close offer ("Close subprojects too") is made when a project is
  set to `done` or `archived` and it has an active descendant. "Subproject" there means every active descendant, not
  only the direct children. The status of the project itself is written first and it is not rolled back; each descendant
  then gets its own status patch, in the order the tree lists them, and the first failing write ends the run and keeps
  what was closed before. Status still does not cascade on the server, so nothing is closed unless the person says so.
- **The delete impact carries `subprojects`**, the count the server reports for a project (0 when absent), so the
  confirmation of a delete can say how many projects the delete leaves without a parent. The server's impact also lists
  the direct children as a related row of the Projects database, which would name the same projects a second time; the
  device drops that row whenever `subprojects` is above 0 and shows the count alone.
- **An item of a subproject says so.** In a list that holds the items of a project and of its subprojects, a row whose
  project is not that project shows a chip with the name of the subproject: on the Tasks list
  (`TaskRow.fromSubproject`), on the rows of a project's related collections (`CollectionRow.subproject`) and on the
  mail threads (`MailThreadItem.fromSubproject`). The list names the project it stands for (`subtreeOf`: the project
  of the target, or the project of the mail list, and only while `includeSubprojects` is on), because a filter is
  opaque to the screen and the chip needs the project to compare with. An item tied to the project and to a subproject
  is the project's own and shows no chip. The rows of a mail search show none either: the search covers the mailbox,
  not the project. The chip is one view (`SubprojectChip`) for the three lists.
- **The project filters show the path, and the project picker searches by it.** The Tasks and the mail filter list each
  project with the names above it, so two projects of the same name are told apart; these filter lists have no search
  field of their own. The project picker of a task or an event does search, by any name of the path, in the shared
  ViewModel (`ItemDetailsAction.SearchProjects`) with the same `pathMatches` as the relation picker, so no platform
  repeats the rule.
- **Dragging a project onto another is a hint, and the shared guard decides.** While a drag is over a row, the screen
  answers it, and lights the row up, unless the row is the dragged project itself or lies below it among the rows of
  that row's own section, and the top level answers it unless the project is top level already. The screen knows the
  dragged project only from the last drag that lifted (what a drag carries can be read only at its drop), so a drag
  that began in another window may land anywhere, and a drag that the system cancels leaves the last project
  remembered until the next lifts. That check only decides what lights up: a system project, a tree that would pass ten levels and every
  other invalid move are refused by `refusalOfMove` when the move is sent, and the refusal is shown as above.

## Consequences

- The satellite rule of [[2026-12-10-a-disabled-app-module-closes-its-databases-to-every-reader]] holds for the new
  filter as for the other relation conditions: for a reader, an edge to a satellite of a disabled app module does not
  exist, in the related counts as in the filter a row carries.
- A parent's counts follow what lies below it only for the changes above. The trash or restore of a content record
  announces its own `item` events and nothing to the ancestors of its project.
- A condition through an intermediate item has its own subtree filter node, `relation_path_in_project_subtree`
  `{ path: [property, property], value }`, next to `relation_path_contains`, which keeps naming the project it is
  given. Hop 2 must be a relation to Projects, else `validation_failed` on `filter`. The Transcripts row of a project
  uses it for the path through the recording's event, so a recording that only an event of a subproject carries is in
  the row of its parent, and every related row of a project is its own row plus the own rows of its descendants. A
  route that names an intermediate item for a reason other than the project, such as a record's company through its
  project, has no subtree form, since a subproject does not inherit the company.
- Every writer of the tree edge has to go through the choke point. A tree deeper than ten levels, or one with a cycle,
  can only exist if rows were written outside it; a walk ends there rather than failing, and the filter reads the first
  ten levels.
- The related list of a project shows its subprojects as the one Projects row, never its parent. The parent is shown by
  the project's own detail.
- The guard and the announcements run for every edge write of every relation; each returns before reading the tree
  unless the relation is the tree or reaches Projects (`docs/architecture/data-model-and-writes.md`).
