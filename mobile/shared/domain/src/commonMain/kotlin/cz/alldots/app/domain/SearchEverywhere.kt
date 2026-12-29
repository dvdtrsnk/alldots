package cz.alldots.app.domain

import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.core.SearchSubtitleKind
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

/** The search of one shared space the person is an active member of. */
class SpaceSearch(val space: Space, val search: SearchEverything)

/** The searches of the spaces the person is an active member of; none for a screen that is not the personal one. */
fun interface SpaceSearches {
    suspend fun active(): List<SpaceSearch>

    /** What each of [active] finds, side by side. */
    suspend fun search(
        query: String,
        scope: SearchGroupType?,
    ): List<Pair<Space, RepositoryResult<List<SearchGroup>>>> = coroutineScope {
        active().map { space -> async { space.space to space.search(query, scope) } }.awaitAll()
    }

    /** The original of each item of a space that is a copy of one of the person's own. */
    suspend fun originals(): Map<String, String> = emptyMap()

    companion object {
        val None = SpaceSearches { emptyList() }
    }
}

/** What a search of every tenant found: the merged [groups], and the spaces that could not answer. */
data class SearchAnswer(val groups: List<SearchGroup>, val unavailableSpaces: List<Space> = emptyList())

/**
 * Searches [personal] and each of the [spaces] for the same text and merges what they find. The server orders by a rank
 * it does not answer, so the matches of a kind are interleaved: the first of each tenant, the personal one first, then
 * the second of each, cut to the kind's limit again; its total is the sum. A match found twice counts once, and a copy
 * whose original matched too is left out, its project going to the original where that names none. A mail of a space is left out when the person's own mail matched the same
 * message or the thread they added it from, and is then not counted; it is found in two spaces as two. A match of a
 * space names its shared project, else the space, and only the match that is the project itself says it is shared. A
 * failed personal search
 * fails the answer; a space that fails is left out and listed in [SearchAnswer.unavailableSpaces].
 */
class SearchEverywhere(
    private val personal: SearchEverything,
    private val spaces: SpaceSearches = SpaceSearches.None,
) {
    suspend operator fun invoke(query: String, scope: SearchGroupType?): RepositoryResult<SearchAnswer> =
        coroutineScope {
            val own = async { personal(query, scope) }
            val reads = spaces.search(query, scope)
            when (val found = own.await()) {
                is RepositoryResult.Failure -> found
                is RepositoryResult.Content -> {
                    val matched = reads.any { (_, read) ->
                        (read as? RepositoryResult.Content)?.value.orEmpty().isNotEmpty()
                    }
                    val originals = if (matched) spaces.originals() else emptyMap()
                    RepositoryResult.Content(merged(found.value, reads, originals, scope))
                }
            }
        }

    @Suppress("CyclomaticComplexMethod") // One branch per case.
    private fun merged(
        own: List<SearchGroup>,
        reads: List<Pair<Space, RepositoryResult<List<SearchGroup>>>>,
        originals: Map<String, String>,
        scope: SearchGroupType?,
    ): SearchAnswer {
        val unavailable = reads.filter { it.second is RepositoryResult.Failure }.map { it.first }
        val found = reads.mapNotNull { (space, read) -> (read as? RepositoryResult.Content)?.let { space to it.value } }
        val types = (own.map { it.type } + found.flatMap { (_, groups) -> groups.map { it.type } }).distinct()
        val ownIds = own.flatMap { it.results }.mapNotNull { it.itemId }.toSet()
        val groups = types.map { type ->
            val ownGroup = own.firstOrNull { it.type == type }
            val ownMessages = ownGroup?.results.orEmpty().mapNotNull { it.messageId }.toSet()
            val ownThreads = ownGroup?.results.orEmpty().mapNotNull { it.threadId }.toSet()
            var dropped = 0
            val ofSpaces = found.mapNotNull { (space, groups) ->
                groups.firstOrNull { it.type == type }?.let { group ->
                    val listed = group.results.filterNot {
                        type == SearchGroupType.MAIL && (it.messageId in ownMessages || it.mine in ownThreads)
                    }
                    dropped += group.results.size - listed.size
                    space to listed.map { it.of(space) }
                }
            }
            val projects = projectsOfCopies(ofSpaces.flatMap { it.second }, originals)
            val own = ownGroup?.results.orEmpty().map { it.withProjectOf(projects) }
            val lists = listOf(own) + ofSpaces.map { it.second }
            val results = mutableListOf<SearchResult>()
            val seen = mutableSetOf<String>()
            for (place in 0 until (lists.maxOfOrNull { it.size } ?: 0)) {
                for (list in lists) {
                    val result = list.getOrNull(place) ?: continue
                    val id = result.itemId ?: result.threadId
                    val copy = result.itemId?.let(originals::get)?.let { it in ownIds } == true
                    if (copy || (id != null && !seen.add(id))) dropped++ else results += result
                }
            }
            val total = (ownGroup?.total ?: 0) +
                found.sumOf { (_, groups) -> groups.firstOrNull { it.type == type }?.total ?: 0 }
            SearchGroup(type, total - dropped, results.take(searchLimit(scope)))
        }
        return SearchAnswer(groups.filter { it.results.isNotEmpty() }, unavailable)
    }

    /** The project each original's matched copy names, by the original's id. */
    private fun projectsOfCopies(
        matches: List<SearchResult>,
        originals: Map<String, String>,
    ): Map<String, SearchSubtitlePart> = matches.mapNotNull { match ->
        val original = match.itemId?.let(originals::get) ?: return@mapNotNull null
        match.subtitle.firstOrNull { it.kind == SearchSubtitleKind.PROJECT }?.let { original to it }
    }.toMap()

    private fun SearchResult.withProjectOf(copies: Map<String, SearchSubtitlePart>): SearchResult {
        val project = itemId?.let(copies::get)
        if (project == null || subtitle.any { it.kind == SearchSubtitleKind.PROJECT }) return this
        return copy(subtitle = subtitle + project)
    }

    private fun SearchResult.of(space: Space): SearchResult = copy(
        tenant = Tenant.Space(space.id),
        spaceName = space.project.name,
        shared = itemId == space.project.id,
    )
}
