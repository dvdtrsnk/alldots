package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.ValueKind
import cz.alldots.app.domain.takesFromViewer
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The select or multi-select property the list and gallery are sectioned by, declared by the database's schema
 * (`facetBarProperty`), or `null` when it declares none or names a property of another kind.
 */
internal fun CollectionDatabase.sectionProperty(): CollectionProperty? =
    facetBarProperty?.let(::property)?.takeIf { it.kind in SECTION_KINDS }

private val SECTION_KINDS = setOf(PropertyKind.SELECT, PropertyKind.MULTI_SELECT)

/**
 * Groups the ordered [rows] of [items] (the same order, one row per item) by their values of [property]: a section
 * per value items hold, in the order of the property's options and then of first appearance, and last the
 * [SectionKind.UNSORTED] section of the items holding none, present even while empty so that an item can be moved
 * there. An item holding several values is in each of their sections. Within a section the rows follow the order of
 * the options of [status] (a project's long-term, in-progress, done, archived), the rows without a known status last,
 * and otherwise keep the server's order.
 */
internal fun sectionsByValue(
    items: List<CollectionItem>,
    rows: List<CollectionRow>,
    property: CollectionProperty,
    status: CollectionProperty?,
): List<CollectionSection> {
    val statusRank = statusRanks(status)
    fun List<CollectionRow>.byStatus() = sortedBy { row -> row.group?.key?.let(statusRank::get) ?: statusRank.size }
    val byKey = linkedMapOf<String, Pair<OptionView, MutableList<CollectionRow>>>()
    property.optionViews().forEach { byKey[it.key] = it to mutableListOf() }
    val unsorted = mutableListOf<CollectionRow>()
    items.zip(rows).forEach { (item, row) ->
        val held = (contentOf(property, item.values[property.key]) as? FieldContent.Choices)?.options.orEmpty()
        if (held.isEmpty()) unsorted += row
        held.forEach { option -> byKey.getOrPut(option.key) { option to mutableListOf() }.second += row }
    }
    val held = byKey.values.filter { it.second.isNotEmpty() }.map { (option, sectionRows) ->
        CollectionSection(
            SectionKind.OPTION,
            option.key,
            option.label,
            option.color,
            sectionRows.byStatus(),
            option.icon,
        )
    }
    return held + CollectionSection(SectionKind.UNSORTED, "", "", null, unsorted.byStatus())
}

/** The place of each option of [status] in the order of its options (a project's long-term, in-progress, done...). */
internal fun statusRanks(status: CollectionProperty?): Map<String, Int> =
    status?.options.orEmpty().withIndex().associate { (index, option) -> option.key to index }

/**
 * The value of [property] an item holding [held] has after it is moved from the section keyed [from] to the section
 * keyed [to] (`""` is the unsorted section): `null` clears the property, and a single select holds only [to].
 */
internal fun movedChoices(property: CollectionProperty, held: List<String>, from: String, to: String): FieldValue? =
    when {
        to.isEmpty() -> null
        property.kind == PropertyKind.SELECT -> FieldValue.Choices(listOf(to))
        else -> FieldValue.Choices((held - from).let { if (to in it) it else it + to })
    }

/** Whether the value of [property] of [item] is worked out, so a move does not write it. */
private fun isDerived(item: CollectionItem, property: CollectionProperty) =
    item.origins[property.key]?.kind == ValueKind.DERIVED

/** Whether [item] lies under another project in what is loaded. */
private fun CollectionLoaded.leaves(item: CollectionItem): Boolean = projects?.tree?.parentOf(item.id) != null

/**
 * Whether the role of the person lets [item] be moved to another section of [property], on a screen that is
 * [screenReadOnly]: there only a project they only read is placed. Such a project is moved by its own values alone,
 * and one that lies under a parent only when its parent is theirs too.
 */
private fun CollectionLoaded.mayPlace(
    item: CollectionItem,
    property: CollectionProperty,
    screenReadOnly: Boolean,
): Boolean {
    val database = opened.database
    if (!item.readOnly) return !screenReadOnly
    return item.takesFromViewer(database, property.key) &&
        (!leaves(item) || item.takesFromViewer(database, PROJECT_PARENT_KEY))
}

/**
 * Whether a move of the row [id] to another section writes something, in a list whose sections can be moved between and
 * on a screen that is [screenReadOnly].
 */
internal fun CollectionLoaded.takesSection(id: String, screenReadOnly: Boolean): Boolean {
    val property = opened.database.sectionProperty()
    val item = items.firstOrNull { it.id == id }
    if (property == null || item == null) return false
    return mayPlace(item, property, screenReadOnly) && !isDerived(item, property)
}

/**
 * Moving items between the sections of the section property: a move is shown at once and its new value written. A
 * move of an item whose earlier write is still running is ignored, because it would write over that write's version.
 * A refused write puts the item back, unless a newer read replaced it meanwhile, and a system property or a derived
 * value is refused without a write.
 *
 * A project that lies under another project (the all-projects list nests) leaves its parent when it is moved to a
 * section, in the order that keeps a refusal harmless: the parent is cleared first, and the section's value is
 * written only once the server has that. Both halves are shown at once. A clearing that is refused or fails is undone,
 * is shown as the failure of a move under a project is, and writes nothing else, so the project keeps its tags. A
 * clearing that went through is never written back: when the tag write fails after it, the project stays at the top
 * level with the tags it had, that failure is shown, and the list is read again. Without a connection both writes wait
 * in the ordered queue, the clearing before the value, and the queue drops each of them on its own when the server
 * refuses it later, so a clearing refused only then does not keep the value from being written. A project that has no
 * parent is moved as every other item is, and a drop on the section it came from changes nothing. A project that lies
 * under another one and is dropped on the section it came from only leaves its parent and writes no tags, even when
 * it is shown in that section only because its parent is, and holds none of the section's value: it then stays where
 * its own tags put it, which may be another section. The same holds for a drop whose value the project holds already.
 */
internal class CollectionSectionMoves(
    private val host: FlowHost<CollectionState, CollectionEffect>,
    private val writes: CollectionWrites,
    private val loaded: () -> CollectionLoaded?,
    private val show: (CollectionLoaded) -> Unit,
    private val tree: CollectionTreeFlow,
    private val writing: WritingItems,
    private val undo: CollectionUndo? = null,
) {
    fun move(action: CollectionAction.MoveToSection) {
        val current = loaded() ?: return
        val property = current.opened.database.sectionProperty()
        val item = current.items.firstOrNull { it.id == action.itemId }
        if (property == null || item == null) return
        val leaves = current.leaves(item)
        when {
            !current.mayPlace(item, property, host.state.readOnly) -> Unit
            writing.isWriting(item.id) -> Unit
            action.from == action.to && !leaves -> Unit
            !host.state.sectionsMovable || isDerived(item, property) ->
                host.update { it.copy(writeFailure = Failed(FailureKind.REJECTED)) }
            else -> write(current.opened.database, property, item, action, leaves)
        }
    }

    fun cancel() {
        writing.cancel()
    }

    private fun write(
        database: CollectionDatabase,
        property: CollectionProperty,
        item: CollectionItem,
        action: CollectionAction.MoveToSection,
        leaves: Boolean,
    ) {
        val held = (item.values[property.key] as? FieldValue.Choices)?.keys.orEmpty()
        val value = movedChoices(property, held, action.from, action.to)
        val values = if (value == null) item.values - property.key else item.values + (property.key to value)
        val moved = item.copy(values = values)
        // A project that lies under a parent shown in the section it is dropped on is shown there whatever its own tags
        // are, so a drop on the very section it came from only takes it out of its parent, and so does a drop that
        // would leave it holding what it holds already. Only another section's drop has a value to write.
        val keepsValue = leaves &&
            (action.from == action.to || held.toSet() == (value as? FieldValue.Choices)?.keys.orEmpty().toSet())
        if (!keepsValue) replace(item.id) { moved }
        val afterwards: suspend () -> Unit = {
            if (!keepsValue) writeValue(database, property, item, moved, value)
        }
        val left = leaves && tree.leaveParent(item.id, afterwards) { putBack(item, moved) }
        if (!left) writing.started(item.id, host.scope.launch { afterwards() })
    }

    /** Writes the new [value] of [property] of [item], shown as [moved]; a refusal puts [item] back. */
    private suspend fun writeValue(
        database: CollectionDatabase,
        property: CollectionProperty,
        item: CollectionItem,
        moved: CollectionItem,
        value: FieldValue?,
    ) {
        val shown = mapOf(property.key to item.values[property.key]).takeIf { writing.showsAnswer(item) }
        val saved = answer { writes.update(database, item.id, item.version, mapOf(property.key to value), shown) }
        currentCoroutineContext().ensureActive()
        when (saved) {
            is Answer.Done -> {
                undo?.edited(
                    database,
                    item.id,
                    mapOf(property.key to item.values[property.key]),
                    mapOf(property.key to value),
                )
                // The answer of a write that waits in the queue may hold the change alone.
                val next = saved.value.copy(values = moved.values + saved.value.values)
                writing.answered(next)
                replace(item.id) { next }
            }
            is Answer.Rejected -> {
                putBack(item, moved)
                host.update { it.copy(writeFailure = Failed(saved.kind)) }
            }
        }
    }

    /** Shows [item] again in place of [moved], unless a newer read replaced [moved] meanwhile. */
    private fun putBack(item: CollectionItem, moved: CollectionItem) {
        replace(item.id) { shown -> if (shown == moved) item else shown }
    }

    /** Shows the loaded item [id] as [next] makes it; an item no longer loaded is left alone. */
    private fun replace(id: String, next: (CollectionItem) -> CollectionItem) {
        val current = loaded() ?: return
        if (current.items.none { it.id == id }) return
        show(current.withItems(current.items.map { if (it.id == id) next(it) else it }))
    }
}
