package cz.alldots.app.data

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.FacetResult
import cz.alldots.app.domain.FacetValue
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.Tenant

/** The counts of the facets of a list of several tenants. */
internal class MergedFacets(private val selections: TenantSelections, private val pages: MergedPages) {
    /**
     * What the facets of [source] are asked with, and for which properties. A tenant without any of one relation choice
     * still counts the facet of that choice, as a facet ignores its own; `null` where it has nothing to count.
     */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    fun asked(
        database: CollectionDatabase,
        source: Source,
        propertyKeys: List<String>,
    ): Pair<Source, List<String>>? {
        selections.narrowed(database, source)?.let { return it to propertyKeys }
        val lacking = source.query.selections.filter { selection ->
            val alone = source.query.copy(selections = listOf(selection))
            selections.narrowed(database, source.asking(alone)) == null
        }
        val alone = lacking.singleOrNull()?.takeIf { it.propertyKey in propertyKeys } ?: return null
        val rest = source.query.copy(selections = source.query.selections - alone)
        val without = selections.narrowed(database, source.asking(rest))
        return without?.let { it to listOf(alone.propertyKey) }
    }

    /**
     * The counts of the items of [sources] by their values: one read with every selection, and one more for each facet
     * that has one, without it, as a facet ignores its own.
     */
    @Suppress("ReturnCount") // Each early return is a personal read that failed.
    suspend fun counted(
        database: CollectionDatabase,
        query: CollectionQuery,
        routes: Pair<Source, List<Source>>,
        copies: CopyList,
        propertyKeys: List<String>,
    ): Map<Tenant, List<FacetResult>> {
        val (personal, sources) = routes
        val selected = query.selections.map { it.propertyKey }.filter { it in propertyKeys }.toSet()
        // A tenant whose items cannot be read has no count, which is not a count of none.
        val failed = mutableSetOf<Tenant>()
        suspend fun itemsWithout(key: String?): Map<Tenant, Counted>? {
            val kept = query.selections.filter { it.propertyKey != key }
            val variant = sources.mapNotNull { source ->
                val query = source.query.copy(selections = kept)
                selections.narrowed(database, source.asking(query))
            }
            // A narrowed list shows a copy whose original it lacks, so the counts hold it too.
            val judged = !copies.isEmpty && database.key in COPIED_DATABASES &&
                (query.scope != CollectionScope.Everything || query.copy(selections = kept).narrows())
            val originals = if (judged) {
                val asked = personal.query.copy(selections = kept, cursor = null)
                val mine = Source(personal.tenant, null, personal.databaseId, asked)
                pages.personalIds(database, listOfNotNull(selections.narrowed(database, mine))) ?: return null
            } else {
                null
            }
            val shown = Shown(copies, originals, selections.tagSelection(database, query.copy(selections = kept)))
            // The parent stays expanded where the list asked for it, so that no tree is read again for it.
            val contexts = database.contextRelations().map { it.key }
            val paged = variant.map {
                val expand = it.query.expand.filter { key -> key == PROJECT_PARENT_KEY } + contexts
                it.asking(it.query.copy(cursor = null, expand = expand))
            }
            val read = pages.readAll(paged, database)
            read.failed.forEach { failed += it.tenant }
            return read.items.mapValues { (tenant, items) ->
                Counted(
                    items.filter { shown.holds(it, tenant, emptySet()) },
                    items.filter { shown.leavesOutAsCopy(it, tenant) },
                )
            }
        }
        // A personal read that fails leaves nothing counted here, so the server's own counts stay.
        val full = itemsWithout(null) ?: return emptyMap()
        val without = selected.associateWith { itemsWithout(it) ?: return emptyMap() }
        // A tenant a selection leaves out altogether still counts in the facet that ignores it.
        val counted = full.keys + without.values.flatMap { it.keys } - failed
        return counted.associateWith { tenant ->
            propertyKeys.map { key ->
                FacetResult(key, countsOf(database, key, (without[key] ?: full)[tenant]?.of(key).orEmpty()))
            }
        }
    }

    /** The items of one tenant a facet counts, and the copies the list leaves out. */
    private class Counted(private val shown: List<CollectionItem>, private val copies: List<CollectionItem>) {
        /** A copy's projects are shown on its original, which the personal tenant no longer counts them for. */
        fun of(key: String): List<CollectionItem> = if (key != ITEM_PROJECTS_KEY) shown else shown + copies.filter {
            (it.values[key] as? FieldValue.Targets)?.targets.orEmpty().isNotEmpty()
        }
    }

    private fun countsOf(database: CollectionDatabase, key: String, items: List<CollectionItem>): List<FacetValue> {
        val property = database.property(key)
        val values = items.flatMap { item ->
            when (val value = item.values[key]) {
                is FieldValue.Choices -> value.keys.map { choice ->
                    val option = property?.options?.firstOrNull { it.key == choice }
                    FacetValue(choice, option?.label, option?.color, 1)
                }
                is FieldValue.Targets -> value.targets.map { FacetValue(it.id, it.title, it.color, 1) }
                is FieldValue.Flag -> listOf(FacetValue(value.on.toString(), null, null, 1))
                is FieldValue.Text,
                is FieldValue.Number,
                is FieldValue.File,
                is FieldValue.Members,
                null,
                -> listOf(FacetValue(null, null, null, 1))
            }.ifEmpty { listOf(FacetValue(null, null, null, 1)) }
        }
        return values.groupBy { it.value }.map { (_, same) -> same.first().copy(count = same.size) }
    }

    /**
     * The counts of every tenant added, a relation choice by its name and any other by its key; the values keep the
     * order of the answer of [first], the tenant the list is read in, and new ones follow by name.
     */
    fun added(
        database: CollectionDatabase,
        propertyKeys: List<String>,
        results: Map<Tenant, List<FacetResult>>,
        first: Tenant,
    ): List<FacetResult> = propertyKeys.map { key ->
        val relation = database.property(key)?.kind == PropertyKind.RELATION
        val merged = LinkedHashMap<String?, FacetValue>()
        val ids = LinkedHashMap<String?, MutableMap<Tenant, MutableSet<String>>>()
        val (own, spaces) = results.entries
            .flatMap { (tenant, facets) ->
                facets.firstOrNull { it.propertyKey == key }?.values.orEmpty().map { tenant to it }
            }
            .partition { it.first == first }
        // What only the other tenants have follows the first one's values, all of it in one order of names.
        val named = spaces.sortedWith { a, b -> compareNames(a.second.label.orEmpty(), b.second.label.orEmpty()) }
        (own + named).forEach { (tenant, value) ->
            val group = if (relation && value.value != null) value.label ?: value.value else value.value
            val current = merged[group]
            merged[group] = current?.copy(count = current.count + value.count) ?: value
            value.value?.let { id -> ids.getOrPut(group) { mutableMapOf() }.getOrPut(tenant, ::mutableSetOf) += id }
        }
        if (relation) {
            merged.forEach { (group, value) ->
                val shownId = value.value ?: return@forEach
                selections.remember(database, key, shownId, ids[group].orEmpty())
            }
        }
        FacetResult(key, merged.values.toList())
    }
}
