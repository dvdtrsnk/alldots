package cz.alldots.app.domain

/** The most items [QueryAllItems] collects, as the server's pages of 200 add up to. */
const val QUERY_ALL_LIMIT = 1_000

private const val QUERY_ALL_PAGE_SIZE = 200

/**
 * Every item a query selects, page after page, for a screen that needs the whole answer (the project tree). The first
 * page that fails fails the read; a list longer than [QUERY_ALL_LIMIT] is cut there. A page without items ends the read
 * even when it names a next cursor, so a server that keeps answering with one cannot hold the read forever.
 */
class QueryAllItems(private val reads: CollectionReads) {
    suspend operator fun invoke(
        database: CollectionDatabase,
        query: CollectionQuery,
    ): RepositoryResult<List<CollectionItem>> = whole(database, query).map { it.items }

    /** The same items, with the names of the shared projects any page could not read. */
    suspend fun whole(database: CollectionDatabase, query: CollectionQuery): RepositoryResult<CollectionPage> {
        val items = mutableListOf<CollectionItem>()
        val unavailable = LinkedHashSet<String>()
        var cursor: String? = null
        do {
            val paged = query.copy(cursor = cursor, limit = QUERY_ALL_PAGE_SIZE)
            val page = when (val read = reads.query(database, paged)) {
                is RepositoryResult.Failure -> return read
                is RepositoryResult.Content -> read.value
            }
            items += page.items
            unavailable += page.unavailableProjects
            cursor = page.nextCursor.takeIf { page.items.isNotEmpty() }
        } while (cursor != null && items.size < QUERY_ALL_LIMIT)
        return RepositoryResult.Content(CollectionPage(items.take(QUERY_ALL_LIMIT), null, unavailable.toList()))
    }
}
