package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.FacetResult
import cz.alldots.app.domain.OpenedCollection
import cz.alldots.app.domain.ProjectContext

internal fun CollectionDatabase.header() = CollectionHeader(id, key, name, icon, color, searchPlaceholder)

/**
 * What the last answers hold: the database, the loaded items and where the next page starts. The project tree holds
 * all its matching items at once, so it has no next page, and [projects] are every project of the database, matching
 * or not, which give the tree its shape; any other collection has none.
 */
internal class CollectionLoaded(
    val opened: OpenedCollection,
    val items: List<CollectionItem>,
    val nextCursor: String?,
    val projects: ProjectContext?,
    val unavailableProjects: List<String>,
) {
    /** The same answer over the database as [opened] has it now. */
    fun withOpened(opened: OpenedCollection) =
        CollectionLoaded(opened, items, nextCursor, projects, unavailableProjects)

    /** The same answer with [items] in place of its own: an item changed or moved. */
    fun withItems(
        items: List<CollectionItem>
    ) = CollectionLoaded(opened, items, nextCursor, projects, unavailableProjects)

    /** The same answer with [projects] in place of its own: a project moved. */
    fun withProjects(projects: ProjectContext) =
        CollectionLoaded(opened, items, nextCursor, projects, unavailableProjects)
}

/**
 * What the screen shows for [loaded] under [inputs], with the sheet's [facets] and the project [tree] when the
 * collection has one; the filter sheet, creation, writes and their failures carry over. A list or gallery of a database
 * that declares a section property is sectioned by its values whatever it is ordered by; a board always keeps its
 * status columns. The list of the projects of a database that nests (`tree`) shows the projects of each of those
 * sections as a tree, and the gallery and the board keep them flat. [subtreeOf] is the project whose subprojects' items
 * the list holds, if it is such a list.
 */
internal fun collectionState(
    loaded: CollectionLoaded,
    inputs: Inputs,
    facets: List<FacetResult>,
    previous: CollectionState,
    tree: CollectionTreeFlow? = null,
    subtreeOf: String? = null,
): CollectionState {
    val opened = loaded.opened
    val database = opened.database
    val rows = loaded.items.map { it.toRow(database, subtreeOf) }
    val layouts = database.layouts()
    val layout = inputs.layout?.takeIf { it in layouts } ?: database.defaultLayout(layouts)
    val first = inputs.sortOf(database).firstOrNull()
    val axis = inputs.shownAxis(database)
    val sectioned = database.sectionProperty()?.takeIf { layout != CollectionLayout.BOARD }
    // Within a section the rows follow their status, unless the person ordered them by a column.
    val statusOrder = database.groupProperty().takeIf { inputs.column == null }
    val sections = sectioned?.let { sectionsByValue(loaded.items, rows, it, statusOrder) }
        ?: sectionsOf(rows, database, layout, axis, opened.today)
    val movable = sectioned != null && !sectioned.system
    val nested = tree != null && movable && layout == CollectionLayout.LIST
    val nestedSections = if (nested) tree.nest(loaded, sections, statusOrder) else sections
    val shown = nestedSections.marked(loaded, movable, previous.readOnly)
    return CollectionState(
        phase = if (rows.isEmpty()) CollectionPhase.EMPTY else CollectionPhase.CONTENT,
        header = database.header(),
        search = inputs.search,
        quickFilters = database.quickFilters.map { QuickFilterChip(it.key, it.label) },
        selectedQuickFilter = inputs.quickKey,
        sorts = database.sorts(),
        selectedSort = axis,
        descending = if (inputs.axis != null) inputs.descending else first?.descending ?: false,
        layouts = layouts,
        layout = layout,
        sections = shown,
        filterSheet = previous.filterSheet?.copy(groups = filterGroups(database, facets, inputs.selections)),
        sectionsMovable = movable,
        sectionPropertyKey = database.movedProperty(sectioned, layout, axis)?.key,
        activeFilterCount = inputs.selections.count,
        hasMore = loaded.nextCursor != null,
        // The server gives a system-owned title itself, as to a day of the journal, and refuses an item that brings one.
        canCreate = database.title?.system == false && database.uploadProperty() == null,
        canUpload = database.uploadProperty() != null,
        creating = previous.creating,
        saving = previous.saving,
        writeFailure = previous.writeFailure,
        uploadFailure = previous.uploadFailure,
        tree = tree?.view(loaded),
        table = tableOf(loaded, inputs, previous.readOnly),
        closeOffer = previous.closeOffer,
        unavailableProjects = loaded.unavailableProjects,
        move = previous.move,
        refusal = previous.refusal,
        bring = previous.bring,
    )
}

/** [this] with each of its rows, flat and nested, saying whether it takes another section. */
internal fun List<CollectionSection>.marked(
    loaded: CollectionLoaded,
    movable: Boolean,
    screenReadOnly: Boolean,
): List<CollectionSection> {
    fun CollectionRow.marked() = copy(takesNewSection = movable && loaded.takesSection(id, screenReadOnly))
    return map { section ->
        section.copy(
            rows = section.rows.map { it.marked() },
            tree = section.tree.map { it.copy(row = it.row.marked()) },
        )
    }
}

/**
 * The property a move to another section of [layout] writes: the one the list is [sectioned] by, else the one its
 * groups are the values of; `null` for sections of another kind and for a property the person cannot write.
 */
private fun CollectionDatabase.movedProperty(
    sectioned: CollectionProperty?,
    layout: CollectionLayout,
    axis: SortAxis?,
): CollectionProperty? {
    val grouped = layout == CollectionLayout.BOARD || axis == SortAxis.GROUP
    return (sectioned ?: groupProperty().takeIf { grouped })?.takeIf { !it.system }
}

/** A collection that could not be shown: [kind] is `null` for an unexpected failure. */
internal fun collectionFailure(kind: FailureKind?, database: CollectionDatabase? = null) =
    CollectionState(phase = CollectionPhase.ERROR, failure = kind, header = database?.header())

/** [this] with the pending work and refusals a failed read does not end. */
internal fun CollectionState.adding(previous: CollectionState) =
    copy(
        creating = previous.creating, uploadFailure = previous.uploadFailure, move = previous.move,
        bring = previous.bring, refusal = previous.refusal,
    )
