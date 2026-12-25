package cz.alldots.app.data

import cz.alldots.app.domain.PersonalLink
import cz.alldots.app.domain.PersonalLinks
import cz.alldots.app.domain.PersonalLinksRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.Serializable

/** `GET /api/projects/:projectId/personal-links`. */
@Serializable
private data class PersonalLinksDto(val links: List<LinkGroupDto>)

@Serializable
private data class LinkGroupDto(
    val databaseId: String,
    val databaseKey: String?,
    val databaseName: String?,
    val count: Int,
    val items: List<LinkedItemDto>,
)

@Serializable
private data class LinkedItemDto(val id: String, val title: String)

/** The person's own links to a shared project, read in their own tenant over [api]. */
class HttpPersonalLinksRepository(private val api: AuthenticatedApi) : PersonalLinksRepository {
    override suspend fun links(
        projectId: String,
        includeSubprojects: Boolean,
    ): RepositoryResult<List<PersonalLinks>> {
        val path = "/api/projects/${projectId.encodeURLPathPart()}/personal-links"
        val query = listOf("subprojects" to includeSubprojects.toString())
        return api.send(HttpMethod.Get, path, query).decodeEveryField<PersonalLinksDto>().map { read ->
            read.links.map { group ->
                PersonalLinks(
                    group.databaseId,
                    group.databaseKey,
                    group.databaseName,
                    group.count,
                    group.items.map { PersonalLink(it.id, it.title) },
                )
            }
        }
    }
}
