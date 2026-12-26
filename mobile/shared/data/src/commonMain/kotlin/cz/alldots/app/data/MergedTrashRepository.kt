package cz.alldots.app.data

import cz.alldots.app.core.AccountRestoreStatus
import cz.alldots.app.domain.AccountRestoreResult
import cz.alldots.app.domain.AccountTrashDatabase
import cz.alldots.app.domain.AccountTrashItem
import cz.alldots.app.domain.AccountTrashPage
import cz.alldots.app.domain.AccountTrashRepository
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val PAGE_SIZE = 50
/** How many unfinished listings are kept: several screens can page the trash at once. */
private const val KEPT_LISTINGS = 8
private const val FORBIDDEN_STATUS = 403
private const val CURSOR_PREFIX = "merged-"

private val newestItemFirst = compareByDescending<AccountTrashItem> { it.deletedAt }.thenBy { it.id }

/**
 * The trash of the person's own tenant ([personal]) and of every shared project, newest deletion first. A shared
 * project that cannot be read is left out and named; a failed personal read fails. A restore goes to the tenant that
 * holds the id.
 */
// Listing, restoring and counting share the tenants of the ids read; splitting them would share that state.
@Suppress("TooManyFunctions")
class MergedTrashRepository(
    private val personal: AccountTrashRepository,
    private val shared: SharedContent,
) : AccountTrashRepository {
    /** What was read of one tenant and not listed yet, and the server's cursor of its next page. */
    private data class Rest(val held: List<AccountTrashItem>, val next: String?)

    private data class Paging(
        val cursor: String,
        val projects: Map<Tenant, String>,
        val rests: Map<Tenant, Rest>,
        val listed: Set<String>,
        val total: Int,
        val unavailable: Set<Tenant>,
    )

    /** Where each unfinished listing stands, by the cursor it gave, the oldest first. */
    private val listings = mutableMapOf<String, Paging>()
    private var pages = 0

    /** The tenant of each deleted item and database read; what is not here is the person's own. */
    private var owners: Map<String, Tenant> = emptyMap()

    private var unnamed: List<String> = emptyList()

    override val unavailableProjects: List<String>
        get() = unnamed

    override suspend fun items(cursor: String?): RepositoryResult<AccountTrashPage> {
        val kept = cursor?.let(listings::get)
        val projects = if (kept == null) projects() else kept.projects
        return when {
            kept != null -> page(kept)
            projects.isEmpty() -> {
                owners = emptyMap()
                unnamed = emptyList()
                personal.items(cursor?.takeUnless { it.startsWith(CURSOR_PREFIX) })
            }
            else -> firstPage(projects)
        }
    }

    override suspend fun databases(): RepositoryResult<List<AccountTrashDatabase>> {
        val projects = projects()
        if (projects.isEmpty()) {
            unnamed = emptyList()
            return personal.databases()
        }
        return coroutineScope {
            val own = async { personal.databases() }
            val answers = shared.reads.send(
                projects.keys.map { TenantRequest(it, HttpMethod.Get, "/api/trash/databases") },
            )
            when (val mine = own.await()) {
                is RepositoryResult.Failure -> mine
                is RepositoryResult.Content -> RepositoryResult.Content(mine.value.join(projects, answers))
            }
        }
    }

    private fun List<AccountTrashDatabase>.join(
        projects: Map<Tenant, String>,
        answers: List<ApiResponse>,
    ): List<AccountTrashDatabase> {
        val others = mutableListOf<AccountTrashDatabase>()
        val failed = mutableListOf<String>()
        projects.entries.zip(answers).forEach { (project, answer) ->
            when (val read = answer.decode<AccountTrashDatabasesDto>()) {
                is RepositoryResult.Content -> others += read.value.databases.map {
                    AccountTrashDatabase(
                        it.id, it.name.orEmpty(), it.liveItemCount, it.archivedAt, it.daysLeft, project.key,
                        project.value,
                    )
                }
                is RepositoryResult.Failure -> if (!answer.isMissing()) failed += project.value
            }
        }
        unnamed = failed
        val all = (others + this).distinctBy { it.id }
        owners = owners + all.associate { it.id to it.tenant }
        return all.sortedWith(compareByDescending<AccountTrashDatabase> { it.archivedAt }.thenBy { it.id })
    }

    override suspend fun sharedCount(): Int {
        val projects = projects()
        if (projects.isEmpty()) return 0
        val answers = shared.reads.send(
            projects.keys.map { TenantRequest(it, HttpMethod.Get, "/api/trash/items", listOf("limit" to "1")) },
        )
        return answers.sumOf {
            (it.decode<AccountTrashItemsDto>() as? RepositoryResult.Content)?.value?.totalCount ?: 0
        }
    }

    override suspend fun restore(
        itemIds: List<String>,
        databaseIds: List<String>,
    ): RepositoryResult<List<AccountRestoreResult>> {
        val tenants = (itemIds + databaseIds).groupBy { owners[it] ?: Tenant.Personal }.keys
        if (tenants.all { it == Tenant.Personal }) return personal.restore(itemIds, databaseIds)
        fun of(tenant: Tenant, ids: List<String>) = ids.filter { (owners[it] ?: Tenant.Personal) == tenant }
        val others = tenants.filter { it != Tenant.Personal }
        return coroutineScope {
            val own = if (Tenant.Personal in tenants) {
                async { personal.restore(of(Tenant.Personal, itemIds), of(Tenant.Personal, databaseIds)) }
            } else {
                null
            }
            val answers = shared.reads.send(
                others.map {
                    TenantRequest(
                        it,
                        HttpMethod.Post,
                        "/api/trash/restore",
                        body = restoreBody(of(it, itemIds), of(it, databaseIds)),
                    )
                },
            )
            val theirs = restoredIn(others, answers) { of(it, itemIds + databaseIds) }
            val mine = own?.await()
            // A request that restored nothing anywhere is a failure, unless every tenant only refused the member.
            val failure = mine as? RepositoryResult.Failure ?: theirs.broken
            if (failure != null && !theirs.restored && mine !is RepositoryResult.Content) {
                failure
            } else {
                val personalResults = when (mine) {
                    null -> emptyList()
                    is RepositoryResult.Content -> mine.value
                    is RepositoryResult.Failure -> notRestored(of(Tenant.Personal, itemIds + databaseIds))
                }
                RepositoryResult.Content(personalResults + theirs.results)
            }
        }
    }

    /** What the shared tenants answered to a restore; [broken] is a request that failed without being refused. */
    private class Restored(
        val results: List<AccountRestoreResult>,
        val restored: Boolean,
        val broken: RepositoryResult.Failure?,
    )

    private fun restoredIn(
        tenants: List<Tenant>,
        answers: List<ApiResponse>,
        idsOf: (Tenant) -> List<String>,
    ): Restored {
        val results = mutableListOf<AccountRestoreResult>()
        var restored = false
        var broken: RepositoryResult.Failure? = null
        tenants.zip(answers).forEach { (tenant, answer) ->
            when (val read = answer.decode<AccountRestoreDto>()) {
                is RepositoryResult.Content -> {
                    restored = true
                    results += read.value.results.map { AccountRestoreResult(it.id, it.status.toRestoreStatus()) }
                }
                is RepositoryResult.Failure -> {
                    if (!answer.isRefusal()) broken = read
                    results += notRestored(idsOf(tenant))
                }
            }
        }
        return Restored(results, restored, broken)
    }

    private fun ApiResponse.isRefusal(): Boolean = (this as? ApiResponse.Failure)?.status == FORBIDDEN_STATUS

    private fun notRestored(ids: List<String>) =
        ids.map { AccountRestoreResult(it, AccountRestoreStatus.NOT_FOUND) }

    private fun restoreBody(itemIds: List<String>, databaseIds: List<String>): String = buildJsonObject {
        if (itemIds.isNotEmpty()) put("itemIds", JsonArray(itemIds.map(::JsonPrimitive)))
        if (databaseIds.isNotEmpty()) put("databaseIds", JsonArray(databaseIds.map(::JsonPrimitive)))
    }.toString()

    private suspend fun projects(): Map<Tenant, String> =
        (shared.sharedProjects.sharedProjects() as? RepositoryResult.Content)?.value.orEmpty()
            .associate { project: SharedProject -> Tenant.Space(project.space.id) to project.name }

    private fun ApiResponse.isMissing(): Boolean =
        (this as? ApiResponse.Failure)?.status == AuthenticatedApi.NOT_FOUND_STATUS

    private suspend fun firstPage(projects: Map<Tenant, String>): RepositoryResult<AccountTrashPage> =
        coroutineScope {
            val own = async { personal.items(null) }
            val theirs = readPages(projects, projects.keys.associateWith { null })
            when (val mine = own.await()) {
                is RepositoryResult.Failure -> mine
                is RepositoryResult.Content -> {
                    val rests = mapOf<Tenant, Rest>(
                        Tenant.Personal to Rest(mine.value.items, mine.value.nextCursor),
                    ) + theirs.rests
                    val sharedIds = theirs.rests.values.flatMap { rest -> rest.held.map { it.id } }.toSet()
                    val doubled = mine.value.items.count { it.id in sharedIds }
                    page(
                        Paging(
                            cursor = "",
                            projects = projects,
                            rests = rests,
                            listed = emptySet(),
                            total = mine.value.totalCount + theirs.total - doubled,
                            unavailable = theirs.failed,
                        ),
                    )
                }
            }
        }

    private class Pages(val rests: Map<Tenant, Rest>, val total: Int, val failed: Set<Tenant>)

    /** The pages of the shared tenants after [cursors]; a tenant that fails is in [Pages.failed]. */
    private suspend fun readPages(projects: Map<Tenant, String>, cursors: Map<Tenant, String?>): Pages {
        val asked = cursors.keys.toList()
        val answers = shared.reads.send(
            asked.map { tenant ->
                val query = listOfNotNull("limit" to "$PAGE_SIZE", cursors[tenant]?.let { "cursor" to it })
                TenantRequest(tenant, HttpMethod.Get, "/api/trash/items", query)
            },
        )
        val rows = mutableMapOf<Tenant, AccountTrashItemsDto>()
        val failed = mutableSetOf<Tenant>()
        asked.zip(answers).forEach { (tenant, answer) ->
            when (val read = answer.decode<AccountTrashItemsDto>()) {
                is RepositoryResult.Content -> rows[tenant] = read.value
                is RepositoryResult.Failure -> if (!answer.isMissing()) failed += tenant
            }
        }
        val schemas = schemasOf(rows.filterValues { it.items.isNotEmpty() }.keys.toList())
        // Rows cannot be named without their schema: such a tenant counts as one that cannot be read.
        val unnamedRows = rows.filter { it.value.items.isNotEmpty() && it.key !in schemas }.keys.toList()
        unnamedRows.forEach { rows -= it }
        failed += unnamedRows
        val rests = rows.mapValues { (tenant, dto) ->
            val schema = schemas[tenant]
            val items = dto.items.map {
                it.toItem(schema).copy(tenant = tenant, projectName = projects[tenant])
            }
            Rest(items, dto.nextCursor)
        }
        return Pages(rests, rows.values.sumOf { it.totalCount }, failed)
    }

    /** The schema of each tenant, whose title properties name its items. */
    private suspend fun schemasOf(tenants: List<Tenant>): Map<Tenant, CollectionSchema> {
        val answers = shared.reads.send(tenants.map { TenantRequest(it, HttpMethod.Get, "/api/schema") })
        return tenants.zip(answers).mapNotNull { (tenant, answer) ->
            (answer.decode<SchemaDto>() as? RepositoryResult.Content)?.value?.let { tenant to it.toDomain() }
        }.toMap()
    }

    /** The next page of [from]: each tenant's next page is read before the list goes past its last item. */
    private suspend fun page(from: Paging): RepositoryResult<AccountTrashPage> {
        val rests = from.rests.toMutableMap()
        val listed = from.listed.toMutableSet()
        val unavailable = from.unavailable.toMutableSet()
        val items = mutableListOf<AccountTrashItem>()
        while (items.size < PAGE_SIZE) {
            val dry = rests.filterValues { it.held.isEmpty() && it.next != null }
            if (dry.isNotEmpty()) {
                val failure = refill(from.projects, dry, rests, unavailable)
                if (failure != null) return failure
            } else {
                val (tenant, item) = rests.takeNewest() ?: break
                if (!rests.holdsAsShared(tenant, item.id) && listed.add(item.id)) items += item
            }
        }
        val more = rests.values.any { it.held.isNotEmpty() || it.next != null }
        val next = if (more) "$CURSOR_PREFIX${++pages}" else null
        owners = owners + items.associate { it.id to it.tenant }
        listings.remove(from.cursor)
        if (next != null) {
            listings[next] = from.copy(cursor = next, rests = rests, listed = listed, unavailable = unavailable)
            while (listings.size > KEPT_LISTINGS) listings.remove(listings.keys.first())
        }
        unnamed = from.projects.filterKeys { it in unavailable }.values.toList()
        return RepositoryResult.Content(AccountTrashPage(items, from.total, next, unnamed))
    }

    /** Reads the next page of each tenant of [dry] into [rests]; answers the failure of a personal read. */
    private suspend fun refill(
        projects: Map<Tenant, String>,
        dry: Map<Tenant, Rest>,
        rests: MutableMap<Tenant, Rest>,
        unavailable: MutableSet<Tenant>,
    ): RepositoryResult.Failure? {
        dry[Tenant.Personal]?.let { own ->
            when (val read = personal.items(own.next)) {
                is RepositoryResult.Failure -> return read
                is RepositoryResult.Content -> rests[Tenant.Personal] = Rest(read.value.items, read.value.nextCursor)
            }
        }
        val others = dry.filterKeys { it != Tenant.Personal }
        if (others.isNotEmpty()) {
            val read = readPages(projects, others.mapValues { it.value.next })
            others.keys.forEach { rests[it] = read.rests[it] ?: Rest(emptyList(), null) }
            unavailable += read.failed
        }
        return null
    }

    /** Whether the personal copy of [id] is passed over, as a shared tenant holds it and the item counts as theirs. */
    private fun Map<Tenant, Rest>.holdsAsShared(tenant: Tenant, id: String): Boolean =
        tenant == Tenant.Personal &&
            any { (other, rest) -> other != Tenant.Personal && rest.held.any { it.id == id } }

    /** Takes the newest item the tenants hold, with its tenant. */
    private fun MutableMap<Tenant, Rest>.takeNewest(): Pair<Tenant, AccountTrashItem>? {
        val (tenant, rest) = entries.filter { it.value.held.isNotEmpty() }
            .minWithOrNull { a, b -> newestItemFirst.compare(a.value.held.first(), b.value.held.first()) }
            ?: return null
        put(tenant, rest.copy(held = rest.held.drop(1)))
        return tenant to rest.held.first()
    }
}
