package cz.alldots.app.data

import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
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

    /** This list with the copy [copyId] no longer linked to the project [projectId]. */
    fun without(copyId: String, projectId: String): CopyList = CopyList(
        copies.map { copy ->
            if (copy.copyId != copyId) copy
            else copy.copy(projects = copy.projects.filterNot { it.id == projectId })
        },
    )
}

/**
 * The list of copies kept, `null` while none was read. Every change puts another instance, so that a read notices one
 * made while it was asked, even where there is no list yet.
 */
internal class KeptCopies(val list: CopyList?)

/**
 * Reads the copies over the personal [api] when a list asks for them anew, and keeps what was read for the rest of the
 * list's reads. A read that fails answers what an earlier one read, and nothing where there is none: a list rather
 * shows an item twice than misses it. What a read answers is not kept where the list changed while it was asked, so
 * one asked before a removal does not bring the removed link back.
 */
internal class SharedCopies(private val api: AuthenticatedApi, private val states: TenantStates) {
    @OptIn(ExperimentalAtomicApi::class)
    suspend fun copies(anew: Boolean): CopyList {
        val state = states.of(Tenant.Personal)
        val kept = state.copies.load()
        if (!anew && kept.list != null) return kept.list
        val read = read()
        if (read != null) state.copies.compareAndSet(kept, KeptCopies(read))
        return state.copies.load().list ?: read ?: CopyList()
    }

    /** The copies the server names now; `null` when it cannot be asked. */
    @OptIn(ExperimentalAtomicApi::class)
    suspend fun current(): CopyList? {
        val state = states.of(Tenant.Personal)
        val kept = state.copies.load()
        return read(serverOnly = true)?.also { state.copies.compareAndSet(kept, KeptCopies(it)) }
    }

    private suspend fun read(serverOnly: Boolean = false): CopyList? {
        val response = if (serverOnly) api.readFromServer("/api/shared-projects/copies")
        else api.send(HttpMethod.Get, "/api/shared-projects/copies")
        val read = response.decodeEveryField<CopiesDto>()
        return (read as? RepositoryResult.Content)?.let { CopyList(it.value.copies) }
    }

    /** Takes a link just removed out of the list kept, so that the page read next does not show it. */
    @OptIn(ExperimentalAtomicApi::class)
    fun forgetProject(copyId: String, projectId: String) {
        states.of(Tenant.Personal).copies.change { KeptCopies(it.list?.without(copyId, projectId)) }
    }

    /** Adds a copy just made to the list kept, so that the next read of it need not ask again. */
    @OptIn(ExperimentalAtomicApi::class)
    fun rememberMade(): (CopyDto) -> Unit {
        val cache = states.of(Tenant.Personal).copies
        return { copy ->
            cache.change { current -> KeptCopies(current.list?.let { CopyList(it.copies + copy) }) }
        }
    }
}
