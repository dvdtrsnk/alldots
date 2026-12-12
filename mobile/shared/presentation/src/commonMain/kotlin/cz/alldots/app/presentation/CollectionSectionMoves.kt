package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.ValueKind
import kotlinx.coroutines.Job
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
    val statusRank = status?.options.orEmpty().withIndex().associate { (index, option) -> option.key to index }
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

/**
 * Moving items between the sections of the section property: a move is shown at once and its new value written. A
 * move of an item whose earlier move is still being written is ignored, because it would write over that move's
 * version. A refused write puts the item back, unless a newer read replaced it meanwhile, and a system property or a
 * derived value is refused without a write.
 */
internal class CollectionSectionMoves(
    private val host: FlowHost<CollectionState, CollectionEffect>,
    private val writes: CollectionWrites,
    private val loaded: () -> CollectionLoaded?,
    private val show: (CollectionLoaded) -> Unit,
) {
    private val jobs = mutableMapOf<String, Job>()

    fun move(action: CollectionAction.MoveToSection) {
        val current = loaded() ?: return
        val property = current.opened.database.sectionProperty()
        val item = current.items.firstOrNull { it.id == action.itemId }
        if (property == null || item == null) return
        when {
            action.from == action.to || jobs[item.id]?.isActive == true -> Unit
            !host.state.sectionsMovable || item.origins[property.key]?.kind == ValueKind.DERIVED ->
                host.update { it.copy(writeFailure = Failed(FailureKind.REJECTED)) }
            else -> write(current.opened.database, property, item, action)
        }
    }

    fun cancel() {
        jobs.values.forEach { it.cancel() }
        jobs.clear()
    }

    private fun write(
        database: CollectionDatabase,
        property: CollectionProperty,
        item: CollectionItem,
        action: CollectionAction.MoveToSection,
    ) {
        val held = (item.values[property.key] as? FieldValue.Choices)?.keys.orEmpty()
        val value = movedChoices(property, held, action.from, action.to)
        val values = if (value == null) item.values - property.key else item.values + (property.key to value)
        val moved = item.copy(values = values)
        replace(item.id) { moved }
        jobs[item.id] = host.scope.launch {
            val saved = answer { writes.update(database, item.id, item.version, mapOf(property.key to value)) }
            ensureActive()
            when (saved) {
                is Answer.Done -> replace(item.id) { saved.value }
                is Answer.Rejected -> {
                    replace(item.id) { shown -> if (shown == moved) item else shown }
                    host.update { it.copy(writeFailure = Failed(saved.kind)) }
                }
            }
        }
    }

    /** Shows the loaded item [id] as [next] makes it; an item no longer loaded is left alone. */
    private fun replace(id: String, next: (CollectionItem) -> CollectionItem) {
        val current = loaded() ?: return
        if (current.items.none { it.id == id }) return
        show(
            CollectionLoaded(
                current.opened,
                current.items.map { if (it.id == id) next(it) else it },
                current.nextCursor,
            ),
        )
    }
}
