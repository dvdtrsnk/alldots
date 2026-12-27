package cz.alldots.app.data

import cz.alldots.app.core.ReturnedPage
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ReturnedPagesRepository
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.Serializable

/** `GET /api/items/:id/returned-pages`. */
@Serializable
private data class ReturnedPagesDto(val pages: List<ReturnedPageDto>)

@Serializable
private data class ReturnedPageDto(val id: String, val title: String, val createdAt: String)

/** The returned pages, read in the person's own tenant over [api] and kept for offline reading ([OfflineRoutes]). */
class HttpReturnedPagesRepository(private val api: AuthenticatedApi) : ReturnedPagesRepository {
    override suspend fun returnedPages(itemId: String): RepositoryResult<List<ReturnedPage>> =
        api.send(HttpMethod.Get, "/api/items/${itemId.encodeURLPathPart()}/returned-pages")
            .decodeEveryField<ReturnedPagesDto>()
            .map { read -> read.pages.map { ReturnedPage(it.id, it.title, it.createdAt) } }
}
