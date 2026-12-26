package cz.alldots.app.domain

import cz.alldots.app.core.ReturnedPage

/** The pages ended sharings left at a person or company of the person's own, newest first. */
interface ReturnedPagesRepository {
    suspend fun returnedPages(itemId: String): RepositoryResult<List<ReturnedPage>>
}
