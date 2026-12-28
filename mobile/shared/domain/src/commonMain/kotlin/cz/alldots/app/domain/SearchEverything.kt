package cz.alldots.app.domain

import cz.alldots.app.core.SearchGroupType

/** The longest search text the server takes. */
const val MAX_SEARCH_LENGTH = 200

private const val ALL_SCOPES_PER_GROUP = 4
private const val ONE_SCOPE_PER_GROUP = 50

/** [query] as it is searched for: trimmed and cut to the length the server takes; blank matches nothing. */
fun searchText(query: String): String = query.trim().take(MAX_SEARCH_LENGTH).trim()

/** How many matches of each kind are listed: a few of each when all kinds are searched, up to fifty of one. */
fun searchLimit(scope: SearchGroupType?): Int = if (scope == null) ALL_SCOPES_PER_GROUP else ONE_SCOPE_PER_GROUP

/** The groups of an answer that are listed: those with a match. */
fun listedGroups(groups: List<SearchGroup>): List<SearchGroup> = groups.filter { it.results.isNotEmpty() }

/**
 * Searches for [query]: the text is trimmed and cut to the length the server takes, and a blank one matches nothing
 * without asking. Searching all kinds lists a few of each; searching one kind lists up to fifty of it.
 */
class SearchEverything(private val repository: SearchRepository) {
    suspend operator fun invoke(query: String, scope: SearchGroupType?): RepositoryResult<List<SearchGroup>> {
        val text = searchText(query)
        if (text.isEmpty()) return RepositoryResult.Content(emptyList())
        return when (val answer = repository.search(text, scope, searchLimit(scope))) {
            is RepositoryResult.Failure -> answer
            is RepositoryResult.Content -> RepositoryResult.Content(listedGroups(answer.value))
        }
    }
}
