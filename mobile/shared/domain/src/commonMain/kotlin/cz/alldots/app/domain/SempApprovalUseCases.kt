package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

/** How the reads of one page of requests are sent. */
interface SempApprovalReads {
    suspend fun <T> together(reads: suspend () -> T): T = reads()
}

/**
 * The tenants whose approval requests the person decides: their own ([personal]) and every active space they own, which
 * [listSpaces] names and [inSpace] reads. [refreshSpace] makes [listSpaces] answer what the server has of one space.
 * The server gives the requests of a space to its owner only, so a space where the person is an editor or a viewer is
 * never asked.
 */
class SempApprovalTenants(
    internal val personal: SempApprovalRepository,
    private val listSpaces: suspend () -> RepositoryResult<List<Space>>,
    private val refreshSpace: suspend (String) -> Unit,
    private val inSpace: (String) -> SempApprovalRepository,
    internal val reads: SempApprovalReads = object : SempApprovalReads {},
) {
    internal suspend fun ownedSpaces(): RepositoryResult<List<Space>> =
        listSpaces().map { spaces -> spaces.filter { it.role == SpaceRole.OWNER } }

    /** The space [spaceId] when the person owns it, `null` otherwise; a list that does not say so is read again. */
    internal suspend fun ownedSpace(spaceId: String): RepositoryResult<Space?> =
        ownedSpaces().map { it.named(spaceId) }.then { known ->
            if (known != null) return@then RepositoryResult.Content(known)
            refreshSpace(spaceId)
            ownedSpaces().map { it.named(spaceId) }
        }

    private fun List<Space>.named(spaceId: String) = firstOrNull { it.id == spaceId }

    /** The requests of the space [spaceId], or the personal ones for `null`. */
    internal fun of(spaceId: String?): SempApprovalRepository = spaceId?.let(inSpace) ?: personal
}

/**
 * Where a merged list of requests continues. Each tenant has its own place: the requests read from it that are not
 * listed yet and the cursor of its next page.
 */
class SempApprovalsCursor internal constructor(internal val tenants: Map<String?, SempApprovalsRest>)

/** What is left of one tenant: [held] requests already read, and the cursor [next] of the page after them. */
internal data class SempApprovalsRest(val held: List<SempApproval>, val next: String?) {
    /** Whether the tenant's next request is not known: it has another page, and nothing read is left. */
    val isDry: Boolean get() = held.isEmpty() && next != null
}

/**
 * A page of the requests of every tenant, newest first. [next] continues it, `null` when nothing is left.
 * [unavailableSpaces] are the spaces whose requests could not be read; they are not in the list. [readSpaces] are the
 * ones whose requests were, `null` when it could not be read which spaces the person owns.
 */
data class SempApprovalList(
    val rows: List<SempApproval>,
    val next: SempApprovalsCursor?,
    val unavailableSpaces: List<SempApprovalSpace> = emptyList(),
    val readSpaces: Set<String>? = emptySet(),
) {
    /** Whether the requests of the space [spaceId] could not be read, so what was read of them before still holds. */
    fun isUnread(spaceId: String?): Boolean =
        spaceId != null && (readSpaces == null || unavailableSpaces.any { it.id == spaceId })

    /** Whether the list has the requests of [spaceId]: the personal ones and those of every space the person owns. */
    fun covers(spaceId: String?): Boolean =
        spaceId == null || spaceId in readSpaces.orEmpty() || isUnread(spaceId)
}

/**
 * The requests that wait for the person's decision, or those that were decided, of all their [tenants] in one list,
 * newest first: by the time of the request, the decided ones by the time of the decision.
 *
 * Each tenant is paged with its own cursor. A page ends where the next request of some tenant is not read yet: it may
 * be newer than what is left of the others, which waits for the page after it, so a later page never brings a request
 * that belongs above one already listed. A space that cannot be read is left out, named, and not asked again by the
 * pages that follow; the personal tenant failing fails the page. So does a failed list of the spaces when a list that
 * holds some of a space is continued, because the spaces it holds cannot be told from the ones the person lost; on the
 * first page it leaves the personal tenant alone.
 */
class ListSempApprovals(private val tenants: SempApprovalTenants) {

    suspend operator fun invoke(pending: Boolean, after: SempApprovalsCursor?): RepositoryResult<SempApprovalList> =
        coroutineScope {
            val asked = after == null || after.tenants.keys.any { it != null }
            val listed = if (asked) tenants.ownedSpaces() else RepositoryResult.Content(emptyList())
            if (after != null && listed is RepositoryResult.Failure) return@coroutineScope listed
            val owned = (listed as? RepositoryResult.Content)?.value.orEmpty()
                .filter { after == null || it.id in after.tenants }
            // Only the first page of several tenants goes out as one request.
            val (personal, spaces) = if (after == null && owned.isNotEmpty()) {
                tenants.reads.together { readAll(owned, pending, after) }
            } else {
                readAll(owned, pending, after)
            }
            personal.map { own ->
                val rests = buildMap {
                    put(null, own)
                    spaces.forEach { (space, read) ->
                        (read as? RepositoryResult.Content)?.let { put(space.id, it.value) }
                    }
                }
                val unavailable = spaces.filter { it.second is RepositoryResult.Failure }
                    .map { SempApprovalSpace(it.first.id, it.first.project.name) }
                val spacesRead = if (listed is RepositoryResult.Content) rests.keys.filterNotNull().toSet() else null
                merged(rests).copy(unavailableSpaces = unavailable, readSpaces = spacesRead)
            }
        }

    /** What is known of the personal tenant and of each of [owned], read side by side. */
    private suspend fun readAll(
        owned: List<Space>,
        pending: Boolean,
        after: SempApprovalsCursor?,
    ): Pair<RepositoryResult<SempApprovalsRest>, List<Pair<Space, RepositoryResult<SempApprovalsRest>>>> =
        coroutineScope {
            val personal = async {
                if (after == null || null in after.tenants) read(null, pending, after) else done
            }
            val spaces = owned.map { space -> async { space to read(space, pending, after) } }
            personal.await() to spaces.awaitAll()
        }

    /** What is known of the tenant [space]: what [after] holds of it, or its next page that has a request. */
    private suspend fun read(
        space: Space?,
        pending: Boolean,
        after: SempApprovalsCursor?,
    ): RepositoryResult<SempApprovalsRest> {
        var rest = after?.tenants?.get(space?.id)
        while (rest == null || rest.isDry) {
            when (val page = tenants.of(space?.id).list(pending, rest?.next)) {
                is RepositoryResult.Failure -> return page
                is RepositoryResult.Content ->
                    rest = SempApprovalsRest(page.value.rows.map { it.of(space) }, page.value.nextCursor)
            }
        }
        return RepositoryResult.Content(rest)
    }

    private fun merged(read: Map<String?, SempApprovalsRest>): SempApprovalList {
        val rests = read.toMutableMap()
        val rows = mutableListOf<SempApproval>()
        while (rests.values.none { it.isDry }) {
            val (tenant, rest) = rests.entries.filter { it.value.held.isNotEmpty() }
                .maxByOrNull { it.value.held.first().listedAt } ?: break
            rows += rest.held.first()
            rests[tenant] = rest.copy(held = rest.held.drop(1))
        }
        val left = rests.filterValues { it.held.isNotEmpty() || it.next != null }
        return SempApprovalList(rows, left.takeIf { it.isNotEmpty() }?.let(::SempApprovalsCursor))
    }

    private companion object {
        val done = RepositoryResult.Content(SempApprovalsRest(emptyList(), null))
    }
}

/** When the request took its place in the list; the server writes every time as a UTC instant of one format. */
val SempApproval.listedAt: String get() = decidedAt ?: requestedAt

private fun SempApproval.of(space: Space?): SempApproval =
    if (space == null) this else copy(space = SempApprovalSpace(space.id, space.project.name))

/**
 * How many requests of all the [tenants] wait for the person's decision. A space whose count cannot be read adds
 * nothing; the personal one failing fails the count.
 */
class CountSempApprovals(private val tenants: SempApprovalTenants) {
    suspend operator fun invoke(): RepositoryResult<Int> = coroutineScope {
        val personal = async { tenants.personal.pendingCount() }
        val owned = (tenants.ownedSpaces() as? RepositoryResult.Content)?.value.orEmpty()
        val inSpaces = owned.map { space -> async { tenants.of(space.id).pendingCount() } }.awaitAll()
        personal.await().map { own -> own + inSpaces.sumOf { (it as? RepositoryResult.Content)?.value ?: 0 } }
    }
}

/**
 * One request of the space [invoke] names, or of the personal tenant, with the name of its space. A space the person
 * does not own has none for them, so it is not asked and the request is not found; the list of the spaces is read from
 * the server before that is said, because a notification can come from a space the person has just become the owner of.
 */
class FindSempApproval(private val tenants: SempApprovalTenants) {
    suspend operator fun invoke(approvalId: String, spaceId: String?): RepositoryResult<SempApproval> =
        if (spaceId == null) {
            tenants.personal.get(approvalId)
        } else {
            tenants.ownedSpace(spaceId).then { space ->
                when (space) {
                    null -> RepositoryResult.Failure(FailureKind.NOT_FOUND)
                    else -> tenants.of(spaceId).get(approvalId).map { it.of(space) }
                }
            }
        }
}

/** One request, read in the tenant it belongs to; the answer does not name its space. */
class GetSempApproval(private val tenants: SempApprovalTenants) {
    suspend operator fun invoke(approvalId: String, spaceId: String?): RepositoryResult<SempApproval> =
        tenants.of(spaceId).get(approvalId)

    /** The request as the server has it at the moment, for one that is being carried out. */
    suspend fun current(approvalId: String, spaceId: String?): RepositoryResult<SempApproval> =
        tenants.of(spaceId).current(approvalId)
}

/** Decides a request in the tenant it belongs to; the answer does not name its space. */
class DecideSempApproval(private val tenants: SempApprovalTenants) {
    suspend operator fun invoke(
        approvalId: String,
        approve: Boolean,
        spaceId: String?,
    ): RepositoryResult<SempApproval> = tenants.of(spaceId).decide(approvalId, approve)
}
