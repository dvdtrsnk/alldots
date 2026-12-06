package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod

/** The canonical keys of the databases the calendar reads and writes. */
internal object CalendarDatabaseKeys {
    const val CALENDARS = "calendars"
    const val EVENTS = "events"
    const val TASKS = "tasks"
    const val INVITATIONS = "invitations"
}

/**
 * Finds a database of the tenant by its canonical key through `GET /api/schema`, once per session, and keeps the
 * answer: the ids belong to the tenant of the session they were read in, and another person, or another server, reads
 * them again. A tenant that lacks the database is [FailureKind.NOT_FOUND].
 */
internal class CalendarDatabases(private val api: AuthenticatedApi) {
    private var byKey: Pair<StoredSession, Map<String, String>>? = null

    suspend fun id(key: String): RepositoryResult<String> {
        val kept = byKey?.takeIf { it.first == api.session() }?.second
        val known = when (val loaded = kept?.let { RepositoryResult.Content(it) } ?: loadSchema()) {
            is RepositoryResult.Failure -> return loaded
            is RepositoryResult.Content -> loaded.value
        }
        val found = known[key]
        return if (found == null) RepositoryResult.Failure(FailureKind.NOT_FOUND) else RepositoryResult.Content(found)
    }

    private suspend fun loadSchema(): RepositoryResult<Map<String, String>> {
        val session = api.session()
        val response = api.send(HttpMethod.Get, "/api/schema")
        return when (val schema = response.decode<CalendarSchemaResponse>()) {
            is RepositoryResult.Failure -> schema
            is RepositoryResult.Content -> {
                val ids = schema.value.databases
                    .mapNotNull { database -> database.key?.let { it to database.databaseId } }
                    .toMap()
                if (session != null) byKey = session to ids
                RepositoryResult.Content(ids)
            }
        }
    }

    /**
     * Reads every item of the database `key` (one query; the databases read here are small). [query] is the body of
     * the query, for example the relations to expand.
     */
    suspend fun items(key: String, query: String = "{}"): RepositoryResult<List<CalendarStoredItem>> =
        when (val database = id(key)) {
            is RepositoryResult.Failure -> database
            is RepositoryResult.Content -> {
                val response = api.send(HttpMethod.Post, "/api/databases/${database.value}/query", body = query)
                when (val list = response.decode<CalendarItemList>()) {
                    is RepositoryResult.Failure -> list
                    is RepositoryResult.Content -> RepositoryResult.Content(list.value.items)
                }
            }
        }
}
