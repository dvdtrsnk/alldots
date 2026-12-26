package cz.alldots.app.data

import cz.alldots.app.core.AccountRestoreStatus
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AccountRestoreResult
import cz.alldots.app.domain.AccountTrashDatabase
import cz.alldots.app.domain.AccountTrashItem
import cz.alldots.app.domain.AccountTrashPage
import cz.alldots.app.domain.AccountTrashRepository
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val PAGE_SIZE = 50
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
    /** What was read of one tenant from the page at [at] and not listed yet, and the cursor of its next page. */
    private data class Rest(val at: String?, val held: List<AccountTrashItem>, val next: String?)

    private class Read(val rests: Map<Tenant, Rest>, val total: Int, val failed: Set<Tenant>)

    /** The tenant of each deleted item and database read; what is not here is the person's own. */
    private var owners: Map<String, Tenant> = emptyMap()

    private var unnamed: List<String> = emptyList()

    override fun forScreen(): AccountTrashRepository = MergedTrashRepository(personal, shared)

    override val unavailableProjects: List<String>
        get() = unnamed

    override suspend fun items(cursor: String?): RepositoryResult<AccountTrashPage> {
        if (cursor != null && cursor.startsWith(CURSOR_PREFIX)) return nextPage(cursor)
        val projects = projects()
        return when {
            projects.isEmpty() -> {
                unnamed = emptyList()
                personal.items(cursor)
            }
            // Only a merged cursor says where the listing of several tenants stands.
            cursor != null -> RepositoryResult.Failure(FailureKind.INVALID_DATA)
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
            val failure = mine as? RepositoryResult.Failure ?: theirs.broken
            val answered = theirs.answered || mine is RepositoryResult.Content
            // With no answer at all a failed request is the failure of the restore, not a result of each id.
            if (failure != null && !answered) {
                failure
            } else {
                val personalResults = when (mine) {
                    null -> emptyList()
                    is RepositoryResult.Content -> mine.value
                    is RepositoryResult.Failure -> failed(of(Tenant.Personal, itemIds + databaseIds), mine.kind)
                }
                RepositoryResult.Content(personalResults + theirs.results)
            }
        }
    }

    /** What the shared tenants answered to a restore; [broken] is a request that failed without being refused. */
    private class Restored(
        val results: List<AccountRestoreResult>,
        val answered: Boolean,
        val broken: RepositoryResult.Failure?,
    )

    private fun restoredIn(
        tenants: List<Tenant>,
        answers: List<ApiResponse>,
        idsOf: (Tenant) -> List<String>,
    ): Restored {
        val results = mutableListOf<AccountRestoreResult>()
        var answered = false
        var broken: RepositoryResult.Failure? = null
        tenants.zip(answers).forEach { (tenant, answer) ->
            when (val read = answer.decode<AccountRestoreDto>()) {
                is RepositoryResult.Content -> {
                    answered = true
                    results += read.value.results.map { AccountRestoreResult(it.id, it.status.toRestoreStatus()) }
                }
                is RepositoryResult.Failure -> if (answer.isRefusal()) {
                    answered = true
                    results += idsOf(tenant).map { AccountRestoreResult(it, AccountRestoreStatus.NOT_FOUND) }
                } else {
                    broken = read
                    results += failed(idsOf(tenant), read.kind)
                }
            }
        }
        return Restored(results, answered, broken)
    }

    private fun failed(ids: List<String>, kind: FailureKind) =
        ids.map { AccountRestoreResult(it, AccountRestoreStatus.FAILED, kind) }

    private fun ApiResponse.isRefusal(): Boolean = (this as? ApiResponse.Failure)?.status == FORBIDDEN_STATUS

    private fun restoreBody(itemIds: List<String>, databaseIds: List<String>): String = buildJsonObject {
        if (itemIds.isNotEmpty()) put("itemIds", JsonArray(itemIds.map(::JsonPrimitive)))
        if (databaseIds.isNotEmpty()) put("databaseIds", JsonArray(databaseIds.map(::JsonPrimitive)))
    }.toString()

    private suspend fun projects(): Map<Tenant, String> =
        (shared.sharedProjects.sharedProjects() as? RepositoryResult.Content)?.value.orEmpty().byTenant()

    private fun List<SharedProject>.byTenant(): Map<Tenant, String> =
        associate { Tenant.Space(it.space.id) to it.name }

    private fun ApiResponse.isMissing(): Boolean =
        (this as? ApiResponse.Failure)?.status == AuthenticatedApi.NOT_FOUND_STATUS

    private suspend fun firstPage(projects: Map<Tenant, String>): RepositoryResult<AccountTrashPage> {
        val start = (listOf(Tenant.Personal) + projects.keys).associateWith<Tenant, String?> { null }
        return when (val read = read(projects, start)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> {
                val (own, others) = read.value.rests.entries.partition { it.key == Tenant.Personal }
                val sharedIds = others.flatMap { rest -> rest.value.held.map { it.id } }.toSet()
                val doubled = own.sumOf { rest -> rest.value.held.count { it.id in sharedIds } }
                page(projects, read.value.rests, null, read.value.total - doubled, read.value.failed)
            }
        }
    }

    /** The page [cursor] stands at; the pages it was in the middle of are read again. */
    private suspend fun nextPage(cursor: String): RepositoryResult<AccountTrashPage> {
        val from = TrashCursor.decode(cursor.removePrefix(CURSOR_PREFIX))
            ?: return RepositoryResult.Failure(FailureKind.INVALID_DATA)
        return shared.sharedProjects.sharedProjects().then { readOn(from, it.byTenant()) }
    }

    private suspend fun readOn(from: TrashCursor, projects: Map<Tenant, String>): RepositoryResult<AccountTrashPage> {
        val at = from.positions.associate { it.tenant to it.cursor }
            .filterKeys { it == Tenant.Personal || it in projects }
        return when (val read = read(projects, at)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> {
                val unavailable = read.value.failed + from.unavailable.map { Tenant.Space(it) }
                page(projects, read.value.rests, from.last, from.total, unavailable)
            }
        }
    }

    /** The page of each tenant of [at] at its cursor; a shared tenant that fails is in [Read.failed]. */
    private suspend fun read(projects: Map<Tenant, String>, at: Map<Tenant, String?>): RepositoryResult<Read> =
        coroutineScope {
            val own = if (Tenant.Personal in at) async { personal.items(at[Tenant.Personal]) } else null
            val theirs = readShared(projects, at.filterKeys { it != Tenant.Personal })
            when (val mine = own?.await()) {
                null -> RepositoryResult.Content(theirs)
                is RepositoryResult.Failure -> mine
                is RepositoryResult.Content -> {
                    val rest = Rest(at[Tenant.Personal], mine.value.items, mine.value.nextCursor)
                    RepositoryResult.Content(
                        Read(
                            mapOf<Tenant, Rest>(Tenant.Personal to rest) + theirs.rests,
                            mine.value.totalCount + theirs.total,
                            theirs.failed,
                        ),
                    )
                }
            }
        }

    private suspend fun readShared(projects: Map<Tenant, String>, at: Map<Tenant, String?>): Read {
        val asked = at.keys.toList()
        val answers = shared.reads.send(
            asked.map { tenant ->
                val query = listOfNotNull("limit" to "$PAGE_SIZE", at[tenant]?.let { "cursor" to it })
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
            Rest(at[tenant], items, dto.nextCursor)
        }
        return Read(rests, rows.values.sumOf { it.totalCount }, failed)
    }

    /** The schema of each tenant, whose title properties name its items. */
    private suspend fun schemasOf(tenants: List<Tenant>): Map<Tenant, CollectionSchema> {
        val answers = shared.reads.send(tenants.map { TenantRequest(it, HttpMethod.Get, "/api/schema") })
        return tenants.zip(answers).mapNotNull { (tenant, answer) ->
            (answer.decode<SchemaDto>() as? RepositoryResult.Content)?.value?.let { tenant to it.toDomain() }
        }.toMap()
    }

    /**
     * The page after [last]: each tenant's next page is read before the list goes past its last item. What the pages
     * [from] hold up to [last] is listed already.
     */
    private suspend fun page(
        projects: Map<Tenant, String>,
        from: Map<Tenant, Rest>,
        last: TrashMark?,
        total: Int,
        failed: Set<Tenant>,
    ): RepositoryResult<AccountTrashPage> {
        val rests = from.mapValues { it.value.after(last) }.toMutableMap()
        val unavailable = failed.toMutableSet()
        val listed = mutableSetOf<String>()
        val items = mutableListOf<AccountTrashItem>()
        while (items.size < PAGE_SIZE) {
            val dry = rests.filterValues { it.held.isEmpty() && it.next != null }
            if (dry.isNotEmpty()) {
                when (val read = read(projects, dry.mapValues { it.value.next })) {
                    is RepositoryResult.Failure -> return read
                    is RepositoryResult.Content -> {
                        rests -= dry.keys
                        rests += read.value.rests.mapValues { it.value.after(last) }
                        unavailable += read.value.failed
                    }
                }
            } else {
                val (tenant, item) = rests.takeNewest() ?: break
                if (!rests.holdsAsShared(tenant, item.id) && listed.add(item.id)) items += item
            }
        }
        owners = owners + items.associate { it.id to it.tenant }
        unnamed = projects.filterKeys { it in unavailable }.values.toList()
        val next = items.lastOrNull()?.let { newest -> cursorAfter(newest, rests, total, unavailable) }
        return RepositoryResult.Content(AccountTrashPage(items, total, next, unnamed))
    }

    private fun Rest.after(last: TrashMark?): Rest =
        if (last == null) this else copy(held = held.filter { last.isBefore(it) })

    /** Where the listing stands after [newest], or `null` when no tenant holds more. */
    private fun cursorAfter(
        newest: AccountTrashItem,
        rests: Map<Tenant, Rest>,
        total: Int,
        unavailable: Set<Tenant>,
    ): String? {
        val positions = rests.mapNotNull { (tenant, rest) ->
            when {
                rest.held.isNotEmpty() -> TrashPosition.of(tenant, rest.at)
                rest.next != null -> TrashPosition.of(tenant, rest.next)
                else -> null
            }
        }
        if (positions.isEmpty()) return null
        val cursor = TrashCursor(
            positions,
            TrashMark(newest.deletedAt, newest.id),
            total,
            unavailable.filterIsInstance<Tenant.Space>().map { it.id },
        )
        return CURSOR_PREFIX + cursor.encode()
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
