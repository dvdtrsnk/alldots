package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionPage
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.QUERY_ALL_LIMIT
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

private const val QUERY_ALL_PAGE = 200
private const val PERSONAL_TENANT = "personal"

/** The session a merged read started in, for what its pages tell [ItemTenants]. */
private class StartedIn(val session: StoredSession?) : AbstractCoroutineContextElement(StartedIn) {
    companion object Key : CoroutineContext.Key<StartedIn>
}

/** Runs [read], a read of several requests, as one of the session it starts in. */
internal suspend fun <T> ItemTenants.startingHere(read: suspend CoroutineScope.() -> T): T =
    withContext(StartedIn(asking()), read)

/**
 * What one read knows of the projects above the items it answers: the parent of each project inside the spaces, and the
 * projects the shared roots stand below, both by id.
 */
internal class Parents(
    val inside: Map<String, String?> = emptyMap(),
    val targets: Map<String, RelationTarget> = emptyMap(),
    /** The shared projects that did not answer for a parent. */
    val unavailable: List<String> = emptyList(),
    /** The failed personal read of a parent, which fails the read it is part of. */
    val failure: RepositoryResult.Failure? = null,
)

/**
 * One tenant a list reads: the request it asks, in its own database. The read of a [required] one fails the list, which
 * is the one of the tenant the list is read in; its choices go by its own ids.
 */
internal class Source(
    val tenant: Tenant,
    val project: SharedProject?,
    val databaseId: String,
    val query: CollectionQuery,
    val required: Boolean = tenant == Tenant.Personal,
) {
    /** This source asked for [query] instead. */
    fun asking(query: CollectionQuery) = Source(tenant, project, databaseId, query, required)
}

/** Where a tenant's next items are: the server's [cursor] of the page taken from last, and how many of it are taken. */
@Serializable
private data class Position(val cursor: String? = null, val skip: Int = 0)

private val POSITIONS = MapSerializer(String.serializer(), Position.serializer())

/** Whether [cursor] is one of a merged list: it is JSON, which a server's cursor, being base64url, never is. */
internal fun isMergedCursor(cursor: String): Boolean = cursor.startsWith("{")

private fun Tenant.key(): String = spaceId ?: PERSONAL_TENANT

/**
 * The pages of a list of several tenants: each is asked the same, and their items are put in one order, a page of the
 * list at a time. [seen] makes the items of a shared project the ones the person knows, with what [around] read for
 * all of them at once.
 */
internal class MergedPages(
    private val shared: SharedContent,
    private val selections: TenantSelections,
    private val around: suspend (
        CollectionDatabase,
        Map<SharedProject, List<CollectionItem>>,
        List<CollectionItem>,
    ) -> Parents,
    private val seen: suspend (
        CollectionDatabase,
        List<CollectionItem>,
        SharedProject?,
        Parents,
    ) -> List<CollectionItem>,
) {
    /** One page out of several tenants, each asked the same from where it is. */
    suspend fun merge(
        database: CollectionDatabase,
        query: CollectionQuery,
        sources: List<Source>,
        copies: CopyList,
    ): RepositoryResult<CollectionPage> {
        val asked = sources.mapNotNull { selections.narrowed(database, it) }
        val positions: Map<String, Position> = query.cursor?.let { ApiJson.decodeFromString(POSITIONS, it) }
            ?: asked.associate { it.tenant.key() to Position() }
        val narrowed = query.scope != CollectionScope.Everything || query.narrows()
        val originals = if (!copies.isEmpty && narrowed && database.key in COPIED_DATABASES) {
            personalIds(database, asked) ?: return RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        } else {
            null
        }
        val merging = Merging(
            database,
            query,
            Shown(copies, originals, selections.tagSelection(database, query)),
        )
        return merging.from(asked, positions)
    }

    /** The page being put together, round after round of the tenants' pages. */
    private inner class Merging(
        private val database: CollectionDatabase,
        private val query: CollectionQuery,
        private val shown: Shown,
    ) {
        private val found = mutableListOf<CollectionItem>()
        private val unavailable = LinkedHashSet<String>()
        private val failed = mutableSetOf<String>()

        suspend fun from(asked: List<Source>, start: Map<String, Position>): RepositoryResult<CollectionPage> {
            // A tenant the list no longer reads has nothing to go on with.
            val read = asked.map { it.tenant.key() }.toSet()
            var positions = start.filterKeys(read::contains)
            do {
                // A tenant that failed keeps its place for the next page, which asks it again.
                val active = asked.filter { it.tenant.key() in positions && it.tenant.key() !in failed }
                val pages = when (val read = readPages(database, active, positions)) {
                    is RepositoryResult.Failure -> return read
                    is RepositoryResult.Content -> read.value
                }
                val cut = take(active, pages, positions)
                val moved = cut != positions
                positions = cut
            } while (found.isEmpty() && positions.keys.any { it !in failed } && moved)
            // An empty page with nobody left but the failed ends the list, which would else be asked for ever.
            val next = positions.takeIf { left -> found.isNotEmpty() || left.keys.any { it !in failed } }
                ?.takeIf { it.isNotEmpty() }?.let { ApiJson.encodeToString(POSITIONS, it) }
            return RepositoryResult.Content(CollectionPage(found, next, unavailable.toList()))
        }

        /** Takes what the page still has room for out of [pages] and answers where each tenant goes on from. */
        private fun take(
            active: List<Source>,
            pages: Pages,
            positions: Map<String, Position>,
        ): Map<String, Position> {
            unavailable += pages.unnamed
            pages.failed.forEach { source ->
                failed += source.tenant.key()
                source.project?.let { unavailable += it.name }
            }
            val read = active.filter { it !in pages.failed }
            val queues = read.associate { source ->
                val skip = positions.getValue(source.tenant.key()).skip
                source.tenant to ArrayDeque(pages.items.getValue(source.tenant).drop(skip))
            }
            val sharedIds = queues.filterKeys { it != Tenant.Personal }.values.flatten().map { it.id }.toSet()
            val taken = read.associate { it.tenant to positions.getValue(it.tenant.key()).skip }.toMutableMap()
            // With the options this page brought, so that a value only a space has orders as one of them.
            val order = itemOrder(database.withSpaceOptions(shared.states.options()), query)
            var next = nextOf(queues, pages, order)
            while (found.size < query.limit && next != null) {
                val item = queues.getValue(next).removeFirst()
                taken[next] = taken.getValue(next) + 1
                if (shown.holds(item, next, sharedIds)) found += item
                next = nextOf(queues, pages, order)
            }
            val cut = positions.toMutableMap()
            queues.forEach { (tenant, left) ->
                val key = tenant.key()
                val following = pages.next[tenant]
                when {
                    left.isNotEmpty() -> cut[key] = Position(positions.getValue(key).cursor, taken.getValue(tenant))
                    following != null -> cut[key] = Position(following)
                    else -> cut.remove(key)
                }
            }
            return cut
        }

        /** The tenant whose first item comes next; `null` when one with a further page has nothing left in hand. */
        private fun nextOf(
            queues: Map<Tenant, ArrayDeque<CollectionItem>>,
            pages: Pages,
            order: Comparator<CollectionItem>,
        ): Tenant? {
            if (queues.any { (tenant, left) -> left.isEmpty() && pages.next[tenant] != null }) return null
            return queues.filterValues { it.isNotEmpty() }
                .minWithOrNull { a, b -> order.compare(a.value.first(), b.value.first()) }
                ?.key
        }
    }

    /** Every id of the personal answer to the list, read to its end, so a copy is judged by its original. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    suspend fun personalIds(
        database: CollectionDatabase,
        sources: List<Source>,
    ): Set<String>? {
        val personal = sources.firstOrNull { it.tenant == Tenant.Personal } ?: return emptySet()
        val ids = mutableSetOf<String>()
        var position: Position? = Position()
        while (position != null) {
            val query = personal.query.copy(limit = QUERY_ALL_PAGE, expand = emptyList())
            val asked = Source(Tenant.Personal, null, personal.databaseId, query)
            val read = readPages(database, listOf(asked), mapOf(Tenant.Personal.key() to position), asRead = true)
            val page = (read as? RepositoryResult.Content)?.value?.takeIf { it.failed.isEmpty() } ?: return null
            val found = page.items.getValue(Tenant.Personal)
            ids += found.map { it.id }
            position = page.next[Tenant.Personal]?.takeIf { found.isNotEmpty() }?.let(::Position)
        }
        return ids
    }

    class Pages(
        val items: Map<Tenant, List<CollectionItem>>,
        val next: Map<Tenant, String>,
        val failed: Set<Source>,
        /** The shared projects that answered their page and not a read for the parents of its items. */
        val unnamed: List<String> = emptyList(),
        /** Why [readAll] could not read on, where a required page failed. */
        val failure: RepositoryResult.Failure? = null,
    )

    /** A page of each of [sources] from its position; a failed required page fails the whole. */
    private suspend fun readPages(
        database: CollectionDatabase,
        sources: List<Source>,
        positions: Map<String, Position>,
        asRead: Boolean = false,
    ): RepositoryResult<Pages> {
        val readable = sources.filter { it.databaseId.isNotEmpty() }
        val started = currentCoroutineContext()[StartedIn]
        val asked = if (started != null) started.session else shared.tenants.asking()
        val answers = shared.reads.send(
            readable.map { source ->
                val cursor = positions[source.tenant.key()]?.cursor
                queryRequest(database, source, source.query.copy(cursor = cursor))
            },
        )
        val items = mutableMapOf<Tenant, List<CollectionItem>>()
        val next = mutableMapOf<Tenant, String>()
        val failed = (sources - readable.toSet()).toMutableSet()
        readable.zip(answers).forEach { (source, answer) ->
            when (val page = answer.decode<CollectionItemPageDto>()) {
                is RepositoryResult.Failure -> {
                    if (source.required) return page
                    failed += source
                }
                is RepositoryResult.Content -> {
                    val read = page.value.items.map {
                        it.toDomain(database).copy(databaseId = database.id, tenant = source.tenant)
                    }
                    shared.tenants.learn(read.map { it.id }, source.tenant, asked)
                    items[source.tenant] = read
                    page.value.nextCursor?.let { next[source.tenant] = it }
                }
            }
        }
        val parents = if (asRead) null else makeKnown(database, readable, items)
        return parents?.failure ?: RepositoryResult.Content(Pages(items, next, failed, parents?.unavailable.orEmpty()))
    }

    private suspend fun makeKnown(
        database: CollectionDatabase,
        sources: List<Source>,
        items: MutableMap<Tenant, List<CollectionItem>>,
    ): Parents {
        val answered = sources.mapNotNull { source ->
            val project = source.project ?: return@mapNotNull null
            items[source.tenant]?.let { project to it }
        }.toMap()
        val parents = around(database, answered, items.values.flatten())
        sources.forEach { source ->
            items[source.tenant]?.let { items[source.tenant] = seen(database, it, source.project, parents) }
        }
        return parents
    }

    /**
     * Every item of each of [sources], a page of every tenant that has one in each round; a tenant that fails is told.
     * With [asRead] the items are as the servers answer them, for a read that is part of making them known.
     */
    suspend fun readAll(
        sources: List<Source>,
        database: CollectionDatabase,
        asRead: Boolean = false,
    ): Pages {
        val items = sources.associate { it.tenant to mutableListOf<CollectionItem>() }
        val failed = mutableSetOf<Source>()
        var positions = sources.associate { it.tenant.key() to Position() }
        while (positions.isNotEmpty()) {
            val active = sources.filter { it.tenant.key() in positions }
            val paged = active.map {
                Source(it.tenant, it.project, it.databaseId, it.query.copy(limit = QUERY_ALL_PAGE), it.required)
            }
            val read = when (val page = readPages(database, paged, positions, asRead)) {
                is RepositoryResult.Failure -> return Pages(items, emptyMap(), sources.toSet(), failure = page)
                is RepositoryResult.Content -> page.value
            }
            failed += active.filter { source -> read.failed.any { it.tenant == source.tenant } }
            val next = mutableMapOf<String, Position>()
            active.forEach { source ->
                val found = read.items[source.tenant] ?: return@forEach
                items.getValue(source.tenant) += found
                val cursor = read.next[source.tenant]
                if (cursor != null && found.isNotEmpty() && items.getValue(source.tenant).size < QUERY_ALL_LIMIT) {
                    next[source.tenant.key()] = Position(cursor)
                }
            }
            positions = next
        }
        return Pages(items, emptyMap(), failed)
    }

    private fun queryRequest(database: CollectionDatabase, source: Source, query: CollectionQuery) = TenantRequest(
        source.tenant,
        HttpMethod.Post,
        "/api/databases/${source.databaseId.encodeURLPathPart()}/query",
        body = CollectionFilters.queryBody(database, query).toString(),
    )
}
