---
status: accepted
date: 2026-12-05
area: [mobile]
supersedes: [2026-11-27-collections-have-no-area-target-and-a-schema-declared-facet-bar]
superseded-by: null
---

# A collection's declared property sections its list instead of a chip bar

## Context

[[2026-11-27-collections-have-no-area-target-and-a-schema-declared-facet-bar]] let a database declare one
`facetBarProperty` (Projects declares `tags`), and the shared `CollectionViewModel` showed that property's values as
a bar of chips above the list that filtered it. The owner wants no bar: every project should appear in a section of
the list for each of its tags, the projects without a tag in an unsorted section, and a project moved between those
sections by drag and drop. A project's tags are still edited in its details.

That record's other decision, that collections have no area target, is not affected.

## Decision

- This narrows the facet bar part of
  [[2026-11-27-collections-have-no-area-target-and-a-schema-declared-facet-bar]]. A database still declares one
  `select` or `multi_select` property in its module manifest, and the wire and domain keep the name
  `facetBarProperty`, so the server and the schema contract do not change. The app shows no chip bar and reads no
  facet for it.
- In the list and gallery layouts, the shared `CollectionViewModel` sections the rows by that property's values,
  whatever the rows are ordered by: one section per value an item holds, in the order of the property's options and
  then of first appearance, and last an `UNSORTED` section of the items holding none. Within a section the rows
  follow the order of the options of the database's status property (for projects: long-term, in progress, done,
  archived, the order the seed declares), a status the quick filter hides is simply absent, the rows without a
  status come last, and otherwise the server's order is kept. The unsorted section is shown even while empty, so that an item can be moved into it. An item that
  holds several values is in each of their sections. The board keeps its status columns.
- `CollectionAction.MoveToSection(itemId, from, to)` moves an item between those sections: the item loses the value
  `from` and gains `to`, keeping its other values; moving it to the unsorted section (key `""`) clears the property,
  and a single select holds only `to`. The ViewModel shows the move at once, writes it through
  `CollectionWrites.update` with the item's version, takes the saved item on success, and on a refused write puts
  the item back unless a newer read replaced it meanwhile. A second move of an item whose move is still being written
  is ignored, because it would write with a stale version. A system property or a derived value is refused as
  `REJECTED` without a write. `CollectionState.sectionsMovable` tells the native screen whether rows can be dragged.
- The filter sheet still offers the declared property, even before the schema knows any of its values, and a row
  still lists its values in its subtitle.
- On Apple, a row is dragged as `CollectionItemTransfer`, a `Codable` `Transferable` of the app's exported type
  `app.alldots.collection-item` (its title as plain text for other apps), declared in the app's Info.plist beside the
  calendar's item type. A SwiftUI `List` keeps a drag among its own rows to itself and takes the drop only in the
  section it started from, so while the sections are movable the list is drawn as grouped cards on a scroll view
  instead of a `List`. Each section, its heading included, takes the drop and proposes a move, so the system draws
  no copy badge; a collapsed section takes it on its heading. Tapping a heading collapses or expands its rows; which
  sections are collapsed is view-local state of the screen, not of the shared ViewModel, and is not kept when the
  screen is closed. Android has no collection screen yet, so nothing changes there.

## Consequences

- The projects list costs one facet request less per change of the query.
- Filtering the projects by a tag goes through the filter sheet only.
- A project with several tags is listed once per tag, so a list with many such projects is longer than its item
  count.
- The schema key's name no longer describes what the app does with it; renaming it is a server and client contract
  change left to a later decision.
