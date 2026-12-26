package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.ProjectContext
import cz.alldots.app.domain.moveTargetsOf
import cz.alldots.app.domain.pathMatches
import cz.alldots.app.domain.spaceId
import cz.alldots.app.domain.toProjectNode

/**
 * The sections of the all-projects list with their projects nested. Each section of [sections] (the flat sections the
 * list has by tag, whose projects are in [CollectionSection.rows]) comes back with its [CollectionSection.tree]:
 *
 * - A project of a section is a top-level row of it, unless the project it lies under is shown in the same section: it
 *   is then listed under that project and is not a top-level row as well. A project is in the section of each of its
 *   tags, so it is a top-level row in one and nested in another when only one of them shows its parent.
 * - The projects below a project shown in a section that match what the list is narrowed by ([matching] holds those
 *   that do) or lie above one that does are shown under it, in the order of the database, whatever their own tags, and
 *   so are theirs by the same rule, so a project shows its subprojects wherever it is shown. A project that is neither,
 *   such as a done one the quick filter hides, is not shown under it.
 * - A parent that is trashed, or not in [context], is no parent, so the project is a top-level row.
 * - A project that does not match what the list is narrowed by is shown, dimmed and open, above a project of the
 *   section: the projects that do not match, from the one just above it up to the first project that does match. That
 *   first match is not dimmed, and is shown in the section when it is a project of the section itself or lies below a
 *   project the section shows (the rule above), and otherwise is not. So a matching child hangs under its dimmed
 *   parent, in each of its sections.
 * - Top-level rows follow the order of the options of [status], as the flat section does, and then the order of the
 *   database. A row is listed only while every project above it in the section is open: the projects
 *   named in [expanded], and every dimmed one.
 *
 * A matching project that [context] does not know (created between the two reads) has no parent and nothing below it.
 */
internal fun nestSections(
    sections: List<CollectionSection>,
    database: CollectionDatabase,
    context: ProjectContext,
    matching: List<CollectionItem>,
    expanded: Set<String>,
    status: CollectionProperty? = database.groupProperty(),
): List<CollectionSection> {
    val nesting = SectionNesting(database, context, matching, expanded, status)
    return sections.map { section -> section.copy(tree = nesting.rowsOf(section)) }
}

/** What [nestSections] reads once for every section: which projects match, which are shown at all, and their order. */
private class SectionNesting(
    private val database: CollectionDatabase,
    context: ProjectContext,
    matching: List<CollectionItem>,
    private val expanded: Set<String>,
    status: CollectionProperty?,
) {
    private val tree = context.tree
    private val matched = matching.associateBy { it.id }
    private val known = context.items.associateBy { it.id }
    private val statusRank = statusRanks(status)

    /** The projects that match and the ones above them: the only projects a list narrowed by a search shows. */
    private val shown = LinkedHashSet<String>().also { ids ->
        matched.keys.forEach { id ->
            ids += id
            ids += tree.ancestorsOf(id)
        }
    }
    private val databaseOrder = HashMap<String, Int>().also { order ->
        (context.items + matching).forEach { order.getOrPut(it.id) { order.size } }
    }

    fun rowsOf(section: CollectionSection): List<ProjectTreeRow> {
        val rows = ArrayList<ProjectTreeRow>()
        val pending = ArrayDeque<Pair<String, Int>>()
        topLevelOf(displayedIn(section)).asReversed().forEach { pending.addLast(it to 0) }
        while (pending.isNotEmpty()) {
            val (id, depth) = pending.removeLast()
            val row = rowOf(id, depth) ?: continue
            rows += row
            if (row.expanded) below(id).asReversed().forEach { pending.addLast(it to depth + 1) }
        }
        return rows
    }

    private fun rowOf(id: String, depth: Int): ProjectTreeRow? {
        val item = itemOf(id) ?: return null
        val below = below(id)
        val dimmed = id !in matched
        return ProjectTreeRow(
            row = item.toRow(database),
            depth = depth,
            childCount = below.size,
            expanded = below.isNotEmpty() && (dimmed || id in expanded),
            dimmed = dimmed,
            hasParent = tree.parentOf(id) != null,
            closed = item.toProjectNode(database).closed,
        )
    }

    private fun itemOf(id: String): CollectionItem? = matched[id] ?: known[id]

    private fun below(id: String): List<String> = tree.childrenOf(id).filter { it in shown }

    /** The projects of [section] and the dimmed ones above them, and every project shown below any of those. */
    private fun displayedIn(section: CollectionSection): Set<String> {
        val displayed = LinkedHashSet<String>()
        val pending = ArrayDeque<String>().apply { anchorsOf(section).forEach(::addLast) }
        while (pending.isNotEmpty()) {
            val id = pending.removeLast()
            if (displayed.add(id)) below(id).forEach(pending::addLast)
        }
        return displayed
    }

    /** The projects of [section], each with the projects above it up to the first one that matches. */
    private fun anchorsOf(section: CollectionSection): Set<String> {
        val anchors = LinkedHashSet<String>()
        section.rows.forEach { member ->
            anchors += member.id
            var above = tree.parentOf(member.id)
            while (above != null && above !in matched) {
                anchors += above
                above = tree.parentOf(above)
            }
        }
        return anchors
    }

    /** The displayed projects whose parent is not displayed, by status and then in the order of the database. */
    private fun topLevelOf(displayed: Set<String>): List<String> = displayed
        .filter { id -> tree.parentOf(id)?.let { it in displayed } != true }
        .sortedWith(
            compareBy(
                { id -> itemOf(id)?.toRow(database)?.group?.key?.let(statusRank::get) ?: statusRank.size },
                { id -> databaseOrder[id] ?: Int.MAX_VALUE },
            ),
        )
}

/**
 * The projects [projectId] may go under, in tree order, with the names above each: the ones the domain would not
 * refuse ([moveTargetsOf]), so neither itself, nor anything below it, nor a system project, nor a project so deep that
 * the move would pass the depth limit. [search] keeps those whose path (the names joined by " > ") holds it, ignoring
 * case; blank keeps all.
 */
internal fun moveCandidates(context: ProjectContext, projectId: String, search: String): List<MoveCandidate> {
    val tree = context.tree
    return tree.moveTargetsOf(projectId)
        .map { id ->
            val node = tree.node(id)
            MoveCandidate(
                id,
                node?.title.orEmpty(),
                tree.pathOf(id),
                node?.tenant?.spaceId,
                node?.shared == true,
            )
        }
        .filter { it.path.pathMatches(search) }
}
