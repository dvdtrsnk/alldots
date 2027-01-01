package cz.alldots.app.data

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.FacetSelection
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.Tenant
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/** Which items of the tenants a merged list shows. */
internal class Shown(
    private val copies: CopyList,
    private val originals: Set<String>?,
    private val tags: Set<String>?,
) {
    fun holds(item: CollectionItem, tenant: Tenant, sharedIds: Set<String>): Boolean {
        if (tenant == Tenant.Personal) return item.id !in sharedIds
        return !isCopy(item) && chosen(item)
    }

    /** Whether [item] of [tenant] is left out as the copy of an original the list shows. */
    fun leavesOutAsCopy(item: CollectionItem, tenant: Tenant): Boolean =
        tenant != Tenant.Personal && isCopy(item) && chosen(item)

    private fun isCopy(item: CollectionItem): Boolean {
        val original = copies.originalOf(item.id)
        return original != null && (originals == null || original in originals)
    }

    private fun chosen(item: CollectionItem): Boolean {
        val areas = (item.values[WorkKeys.TAGS] as? FieldValue.Choices)?.keys.orEmpty()
        return tags == null || areas.any { it in tags }
    }
}

/** Whether a list is narrowed, so that a copy may stand in it without its original. */
internal fun CollectionQuery.narrows(): Boolean = quickFilter != null || !search.isNullOrBlank() ||
    selections.any { it !is FacetSelection.OneOf || it.values.isNotEmpty() }

/** What the person narrowed a merged list by, as each tenant is asked it. */
@OptIn(ExperimentalAtomicApi::class)
internal class TenantSelections(private val states: TenantStates) {
    /** The choice [shownId] of [propertyKey] stands for [ids] too, besides what it was known to stand for. */
    fun remember(database: CollectionDatabase, propertyKey: String, shownId: String, ids: Map<Tenant, Set<String>>) {
        ids.forEach { (tenant, found) ->
            val choice = choiceKey(database, propertyKey)
            states.of(tenant).relationIds.change { known ->
                val shown = known[choice].orEmpty()
                known + (choice to shown + (shownId to shown[shownId].orEmpty() + found))
            }
        }
    }

    fun tagSelection(database: CollectionDatabase, query: CollectionQuery): Set<String>? =
        query.selections.filterIsInstance<FacetSelection.OneOf>()
            .firstOrNull { database.key == PROJECTS_DATABASE_KEY && it.propertyKey == WorkKeys.TAGS }
            ?.values?.toSet()?.takeIf { it.isNotEmpty() }

    /**
     * [source] with the selections of its own tenant: areas are judged on the device, and a relation choice is sent as
     * the ids it stands for there. `null` for a tenant that has nothing of a choice.
     */
    fun narrowed(database: CollectionDatabase, source: Source): Source? {
        val tenant = source.tenant
        val selections = mutableListOf<FacetSelection>()
        var nothing = false
        for (selection in source.query.selections) {
            val asked = if (selection is FacetSelection.OneOf && selection.values.isNotEmpty()) {
                asked(database, selection, source)
            } else {
                listOf(selection)
            }
            if (asked == null) nothing = true else selections += asked
        }
        if (nothing) return null
        val query = source.query.copy(selections = selections)
        return source.asking(query)
    }

    /** What [source] is asked for [selection], nothing where the device judges it; `null` when it has none of it. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private fun asked(
        database: CollectionDatabase,
        selection: FacetSelection.OneOf,
        source: Source,
    ): List<FacetSelection>? {
        val tenant = source.tenant
        val project = source.project
        if (database.key == PROJECTS_DATABASE_KEY && selection.propertyKey == WorkKeys.TAGS && project != null) {
            val places = project.places.values.flatMap { it.areas.orEmpty() }
            return emptyList<FacetSelection>().takeIf { selection.values.any { it in places } }
        }
        if (database.property(selection.propertyKey)?.kind != PropertyKind.RELATION) return listOf(selection)
        val choice = choiceKey(database, selection.propertyKey)
        val ids = selection.values.flatMap { id ->
            when {
                states.all().any { it.relationIds.load()[choice]?.containsKey(id) == true } ->
                    states.of(tenant).relationIds.load()[choice]?.get(id).orEmpty()
                source.required -> listOf(id)
                else -> emptyList()
            }
        }
        return listOf(selection.copy(values = ids)).takeIf { ids.isNotEmpty() }
    }

    private fun choiceKey(database: CollectionDatabase, propertyKey: String) = "${database.key}/$propertyKey"
}
