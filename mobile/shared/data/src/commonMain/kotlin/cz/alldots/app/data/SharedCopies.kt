package cz.alldots.app.data

import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlin.concurrent.atomics.ExperimentalAtomicApi

internal const val HEALTH_RECORD_KIND = "healthRecord"

/** The relation to Projects of a person, company, file and health record. */
internal const val ITEM_PROJECTS_KEY = "projects"

/** `GET /api/shared-projects/copies`: which items of a shared project are copies of the person's own. */
@Serializable
private data class CopiesDto(val copies: List<CopyDto>)

@Serializable
internal data class CopyDto(
    val spaceId: String,
    val originalId: String,
    val copyId: String,
    val kind: String? = null,
    /** The projects of the space the copy is linked to; an answer kept from before names none. */
    val projects: List<CopyProjectDto> = emptyList(),
)

@Serializable
internal data class CopyProjectDto(val id: String, val name: String, val color: String? = null)

/** The copies the person's own people, companies, files and health records have in shared projects. */
internal class CopyList(val copies: List<CopyDto> = emptyList()) {
    val isEmpty: Boolean get() = copies.isEmpty()

    private val originals: Map<String, String> = copies.associate { it.copyId to it.originalId }

    fun originalOf(copyId: String): String? = originals[copyId]

    /** The original of the copy [copyId] of a health record. */
    fun recordOriginalOf(copyId: String): String? =
        copies.firstOrNull { it.copyId == copyId && it.kind == HEALTH_RECORD_KIND }?.originalId

    /** The copies of [originalId], by the space each is in. */
    fun of(originalId: String): Map<String, String> =
        copies.filter { it.originalId == originalId }.associate { it.spaceId to it.copyId }

    /** The projects the copies of [originalId] are linked to, each once, as targets of a relation. */
    fun projectsOf(originalId: String): List<RelationTarget> = copies.filter { it.originalId == originalId }
        .flatMap { copy ->
            copy.projects.map {
                RelationTarget(it.id, PROJECTS_DATABASE_KEY, it.name, it.color, tenant = Tenant.Space(copy.spaceId))
            }
        }
        .distinctBy { it.id }

    /** The copies of [originalId] linked to the project [projectId]. */
    fun linkedTo(originalId: String, projectId: String): List<CopyDto> =
        copies.filter { copy -> copy.originalId == originalId && copy.projects.any { it.id == projectId } }
}

/**
 * The answer on copies asked at the moment [asked] of its tenant; no [list] while none was read and after a change of
 * the copies made here at that moment.
 */
internal class KeptCopies(val list: CopyList? = null, val asked: Int = 0)

/**
 * Reads the copies over the personal [api] when a list asks for them anew, and keeps what was read for the rest of the
 * list's reads. An answer is kept only where it was asked after the one kept and after the last change of the copies
 * made here, which drops the list, so the next read asks the server. A read that fails answers the list kept, and
 * nothing where there is none: a list rather shows an item twice than misses it.
 */
internal class SharedCopies(private val api: AuthenticatedApi, private val states: TenantStates) {
    @OptIn(ExperimentalAtomicApi::class)
    suspend fun copies(anew: Boolean): CopyList {
        val state = states.of(Tenant.Personal)
        val seen = state.copies.load()
        return seen.list?.takeIf { !anew } ?: state.reading.withLock {
            // A list kept while this waited answers it, so the reads of one page share a request.
            val kept = state.copies.load()
            kept.list?.takeIf { kept !== seen } ?: read(state).let { state.copies.load().list ?: it ?: CopyList() }
        }
    }

    /** The copies last read, without asking for them. */
    @OptIn(ExperimentalAtomicApi::class)
    fun kept(): CopyList = states.of(Tenant.Personal).copies.load().list ?: CopyList()

    /** The copies the server names now; `null` when it cannot be asked. */
    suspend fun current(): CopyList? = read(states.of(Tenant.Personal), serverOnly = true)

    @OptIn(ExperimentalAtomicApi::class)
    private suspend fun read(state: TenantState, serverOnly: Boolean = false): CopyList? {
        val asked = state.moment()
        val response = if (serverOnly) api.readFromServer("/api/shared-projects/copies")
        else api.send(HttpMethod.Get, "/api/shared-projects/copies")
        val read = response.decodeEveryField<CopiesDto>()
        val list = (read as? RepositoryResult.Content)?.let { CopyList(it.value.copies) } ?: return null
        state.copies.change { if (it.asked < asked) KeptCopies(list, asked) else it }
        return list
    }

    /** Drops the list kept: a copy was made or unlinked here, which no answer asked before knows of. */
    @OptIn(ExperimentalAtomicApi::class)
    fun changed() {
        val state = states.of(Tenant.Personal)
        val at = state.moment()
        state.copies.change { KeptCopies(asked = at) }
    }
}
