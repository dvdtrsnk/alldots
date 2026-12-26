package cz.alldots.app.data

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.FacetSelection
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant

/** Which items of the tenants a merged list shows. */
internal class Shown(
    private val copies: CopyList,
    private val originals: Set<String>?,
    private val tags: Set<String>?,
) {
    fun holds(item: CollectionItem, tenant: Tenant, sharedIds: Set<String>): Boolean {
        if (tenant == Tenant.Personal) return item.id !in sharedIds
        val original = copies.originalOf(item.id)
        val copy = original != null && (originals == null || original in originals)
        val chosen = (item.values[WorkKeys.TAGS] as? FieldValue.Choices)?.keys.orEmpty()
        return !copy && (tags == null || chosen.any { it in tags })
    }
}

/** What the person narrowed a merged list by, as each tenant is asked it. */
internal class TenantSelections {
    /** The ids a relation choice of the filter sheet stands for, by property, shown id and tenant. */
    private val relationIds = mutableMapOf<String, MutableMap<String, MutableMap<Tenant, MutableSet<String>>>>()

    /** The choice [shownId] of [propertyKey] stands for [ids] too, besides what it was known to stand for. */
    fun remember(database: CollectionDatabase, propertyKey: String, shownId: String, ids: Map<Tenant, Set<String>>) {
        val known = relationIds.getOrPut(choiceKey(database, propertyKey), ::mutableMapOf)
            .getOrPut(shownId, ::mutableMapOf)
        ids.forEach { (tenant, found) -> known.getOrPut(tenant, ::mutableSetOf) += found }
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
        val project = source.project
        val selections = mutableListOf<FacetSelection>()
        var nothing = false
        for (selection in source.query.selections) {
            val asked = if (selection is FacetSelection.OneOf && selection.values.isNotEmpty()) {
                asked(database, selection, tenant, project)
            } else {
                listOf(selection)
            }
            if (asked == null) nothing = true else selections += asked
        }
        if (nothing) return null
        return Source(tenant, project, source.databaseId, source.query.copy(selections = selections))
    }

    /** What [tenant] is asked for [selection], nothing where the device judges it; `null` when it has none of it. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private fun asked(
        database: CollectionDatabase,
        selection: FacetSelection.OneOf,
        tenant: Tenant,
        project: SharedProject?,
    ): List<FacetSelection>? {
        if (database.key == PROJECTS_DATABASE_KEY && selection.propertyKey == WorkKeys.TAGS && project != null) {
            val places = project.places.values.flatMap { it.areas.orEmpty() }
            return emptyList<FacetSelection>().takeIf { selection.values.any { it in places } }
        }
        if (database.property(selection.propertyKey)?.kind != PropertyKind.RELATION) return listOf(selection)
        val ids = selection.values.flatMap { id ->
            val byTenant = relationIds[choiceKey(database, selection.propertyKey)]?.get(id)
            when {
                byTenant == null -> if (tenant == Tenant.Personal) listOf(id) else emptyList()
                else -> byTenant[tenant].orEmpty().toList()
            }
        }
        return listOf(selection.copy(values = ids)).takeIf { ids.isNotEmpty() }
    }

    private fun choiceKey(database: CollectionDatabase, propertyKey: String) = "${database.key}/$propertyKey"
}
