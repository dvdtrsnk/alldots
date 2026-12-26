package cz.alldots.app.data

import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable

internal const val HEALTH_RECORD_KIND = "healthRecord"

/** `GET /api/shared-projects/copies`: which items of a shared project are copies of the person's own. */
@Serializable
private data class CopiesDto(val copies: List<CopyDto>)

@Serializable
internal data class CopyDto(val spaceId: String, val originalId: String, val copyId: String, val kind: String? = null)

/** The copies the person's own people, companies, files and health records have in shared projects. */
internal class CopyList(val copies: List<CopyDto> = emptyList()) {
    val isEmpty: Boolean get() = copies.isEmpty()

    private val ids: Set<String> = copies.map { it.copyId }.toSet()
    private val originals: Map<String, String> = copies.associate { it.copyId to it.originalId }

    fun isCopy(itemId: String): Boolean = itemId in ids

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
 * list's reads. A read that fails leaves nothing out: a list rather shows an item twice than misses it.
 */
internal class SharedCopies(private val api: AuthenticatedApi) {
    private var last: CopyList? = null

    suspend fun copies(anew: Boolean): CopyList {
        if (!anew) last?.let { return it }
        val read = api.send(HttpMethod.Get, "/api/shared-projects/copies").decodeEveryField<CopiesDto>()
        val list = CopyList((read as? RepositoryResult.Content)?.value?.copies.orEmpty())
        last = list
        return list
    }

    /** Adds a copy just made to the list kept, so that the next read of it need not ask again. */
    fun made(copy: CopyDto) {
        last?.let { last = CopyList(it.copies + copy) }
    }
}
