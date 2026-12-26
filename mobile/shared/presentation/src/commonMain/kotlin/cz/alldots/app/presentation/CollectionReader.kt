package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionPage
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.LoadProjectContext
import cz.alldots.app.domain.ProjectContext
import cz.alldots.app.domain.QueryAllItems
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.map
import cz.alldots.app.domain.nestsProjects
import cz.alldots.app.domain.then
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

/** What one read of the collection answered: the page of its items and, for the project tree, every project. */
internal class CollectionRead(val page: CollectionPage, val projects: ProjectContext?)

/**
 * Reads the collection of [config] for what the person chose: a page of it, or for the whole Projects database (a
 * tree needs every project to know where each one belongs) the whole matching list and every project besides, with no
 * next page. A failing half fails the read as a whole.
 */
internal class CollectionReader(private val reads: CollectionReads, private val config: CollectionConfig) {
    private val loadProjects = LoadProjectContext(reads)
    private val queryAll = QueryAllItems(reads)

    /** The first page, or the page after [cursor], of [database] under [inputs]. */
    suspend fun read(inputs: Inputs, database: CollectionDatabase, cursor: String?): Answer<CollectionRead> {
        val query = inputs.queryOf(config, database, cursor)
        return if (database.nestsProjects && config.scope == CollectionScope.Everything) {
            answer { readTree(database, query, inputs.sortOf(database)) }
        } else {
            answer { reads.query(database, query).map { CollectionRead(it, null) } }
        }
    }

    private suspend fun readTree(
        database: CollectionDatabase,
        query: CollectionQuery,
        sort: List<SortSpec>,
    ): RepositoryResult<CollectionRead> = coroutineScope {
        val matching = async { queryAll.whole(database, query) }
        val projects = async { loadProjects(database, sort) }
        matching.await().then { read ->
            projects.await().map { context ->
                val unavailable = (read.unavailableProjects + context.unavailableProjects).distinct()
                CollectionRead(CollectionPage(read.items, null, unavailable), context)
            }
        }
    }
}
