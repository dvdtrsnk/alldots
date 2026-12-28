package cz.alldots.app.data

import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SearchGroup
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceSearch
import cz.alldots.app.domain.SpaceSearches
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.listedGroups
import cz.alldots.app.domain.searchLimit
import cz.alldots.app.domain.searchText
import io.ktor.http.HttpMethod

/**
 * The searches of the spaces of [active], all asked in one read, so many shared projects cost one request. The copies
 * of the person's own items are named, for a match of one whose original matched too to be left out.
 */
class BatchedSpaceSearches(
    private val shared: SharedContent,
    private val activeSpaces: suspend () -> List<SpaceSearch>,
) : SpaceSearches {
    override suspend fun active(): List<SpaceSearch> = activeSpaces()

    override suspend fun search(
        query: String,
        scope: SearchGroupType?,
    ): List<Pair<Space, RepositoryResult<List<SearchGroup>>>> {
        val spaces = active()
        val text = searchText(query)
        if (text.isEmpty()) return spaces.map { it.space to RepositoryResult.Content(emptyList()) }
        val parameters = searchParameters(text, scope, searchLimit(scope))
        val answers = shared.reads.send(
            spaces.map { TenantRequest(Tenant.Space(it.space.id), HttpMethod.Get, "/api/search", parameters) },
        )
        return spaces.zip(answers).map { (space, answer) ->
            val read = when (val decoded = answer.decode<SearchResponseDto>()) {
                is RepositoryResult.Failure -> decoded
                is RepositoryResult.Content -> RepositoryResult.Content(
                    listedGroups(decoded.value.groups.mapNotNull { it.toDomain() }),
                )
            }
            space.space to read
        }
    }

    override suspend fun originals(): Map<String, String> {
        if (shared.projects().isEmpty()) return emptyMap()
        return shared.copies.copies(anew = true).copies.associate { it.copyId to it.originalId }
    }
}
