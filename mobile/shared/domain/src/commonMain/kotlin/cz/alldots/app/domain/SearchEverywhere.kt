package cz.alldots.app.domain

import cz.alldots.app.core.SearchGroupType
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

/** The search of one shared space the person is an active member of. */
class SpaceSearch(val space: Space, val search: SearchEverything)

/** The searches of the spaces the person is an active member of; none for a screen that is not the personal one. */
fun interface SpaceSearches {
    suspend fun active(): List<SpaceSearch>

    companion object {
        val None = SpaceSearches { emptyList() }
    }
}

/** What a search of every tenant found: the merged [groups], and the names of the spaces that could not answer. */
data class SearchAnswer(val groups: List<SearchGroup>, val unavailableSpaces: List<String> = emptyList())

/**
 * Searches [personal] and each of the [spaces] for the same text and merges what they find: a kind's matches are the
 * personal ones followed by those of each space in the order the spaces list gives, each tagged with its space, and its
 * total is their sum. A failed personal search fails the answer; a space that fails is left out and named in
 * [SearchAnswer.unavailableSpaces].
 */
class SearchEverywhere(
    private val personal: SearchEverything,
    private val spaces: SpaceSearches = SpaceSearches.None,
) {
    suspend operator fun invoke(query: String, scope: SearchGroupType?): RepositoryResult<SearchAnswer> =
        coroutineScope {
            val own = async { personal(query, scope) }
            val reads = spaces.active().map { space -> async { space.space to space.search(query, scope) } }.awaitAll()
            when (val found = own.await()) {
                is RepositoryResult.Failure -> found
                is RepositoryResult.Content -> RepositoryResult.Content(merged(found.value, reads))
            }
        }

    private fun merged(
        own: List<SearchGroup>,
        reads: List<Pair<Space, RepositoryResult<List<SearchGroup>>>>,
    ): SearchAnswer {
        val unavailable = reads.filter { it.second is RepositoryResult.Failure }.map { it.first.name }
        val found = reads.mapNotNull { (space, read) -> (read as? RepositoryResult.Content)?.let { space to it.value } }
        val types = (own.map { it.type } + found.flatMap { (_, groups) -> groups.map { it.type } }).distinct()
        val groups = types.map { type ->
            val ownGroup = own.firstOrNull { it.type == type }
            val ofSpaces = found.mapNotNull { (space, groups) ->
                groups.firstOrNull { it.type == type }?.let { space to it }
            }
            SearchGroup(
                type,
                (ownGroup?.total ?: 0) + ofSpaces.sumOf { (_, group) -> group.total },
                ownGroup?.results.orEmpty() + ofSpaces.flatMap { (space, group) ->
                    group.results.map { it.copy(tenant = Tenant.Space(space.id), spaceName = space.name) }
                },
            )
        }
        return SearchAnswer(groups, unavailable)
    }
}
