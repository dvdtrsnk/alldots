package cz.alldots.app.data

import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlin.concurrent.atomics.ExperimentalAtomicApi

internal const val HEALTH_RECORD_KIND = "healthRecord"

/** `GET /api/shared-projects/copies`: which items of a shared project are copies of the person's own. */
@Serializable
private data class CopiesDto(val copies: List<CopyDto>)

@Serializable
internal data class CopyDto(val spaceId: String, val originalId: String, val copyId: String, val kind: String? = null)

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
}

/**
 * Reads the copies over the personal [api] when a list asks for them anew, and keeps what was read for the rest of the
 * list's reads. A read that fails answers what an earlier one read, and nothing where there is none: a list rather
 * shows an item twice than misses it.
 */
internal class SharedCopies(private val api: AuthenticatedApi, private val states: TenantStates) {
    @OptIn(ExperimentalAtomicApi::class)
    suspend fun copies(anew: Boolean): CopyList {
        val state = states.of(Tenant.Personal)
        val kept = state.copies.load()
        return kept?.takeUnless { anew } ?: read()?.also(state.copies::store) ?: kept ?: CopyList()
    }

    /** The copies the server names now; `null` when it cannot be asked. */
    @OptIn(ExperimentalAtomicApi::class)
    suspend fun current(): CopyList? {
        val state = states.of(Tenant.Personal)
        return read(serverOnly = true)?.also(state.copies::store)
    }

    private suspend fun read(serverOnly: Boolean = false): CopyList? {
        val response = if (serverOnly) api.readFromServer("/api/shared-projects/copies")
        else api.send(HttpMethod.Get, "/api/shared-projects/copies")
        val read = response.decodeEveryField<CopiesDto>()
        return (read as? RepositoryResult.Content)?.let { CopyList(it.value.copies) }
    }

    /** Adds a copy just made to the list kept, so that the next read of it need not ask again. */
    @OptIn(ExperimentalAtomicApi::class)
    fun rememberMade(): (CopyDto) -> Unit {
        val cache = states.of(Tenant.Personal).copies
        return { copy ->
            cache.change { current -> current?.let { CopyList(it.copies + copy) } }
        }
    }
}
