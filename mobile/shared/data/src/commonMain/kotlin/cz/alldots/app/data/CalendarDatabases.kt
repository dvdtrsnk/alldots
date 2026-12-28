package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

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
     * Reads the items of the database `key`, following the pages of the query up to [MAX_ITEMS] items. [query] is the
     * body of the query, for example the relations to expand. The first page is asked for with [query] as it is, so
     * the answer a device kept for it is the one the offline layer finds; the next pages ask for [PAGE_SIZE] items.
     */
    suspend fun items(key: String, query: String = "{}"): RepositoryResult<List<CalendarStoredItem>> =
        when (val database = id(key)) {
            is RepositoryResult.Failure -> database
            is RepositoryResult.Content -> {
                val base = ApiJson.parseToJsonElement(query).jsonObject
                val items = mutableListOf<CalendarStoredItem>()
                var body = query
                do {
                    val response = api.send(HttpMethod.Post, "/api/databases/${database.value}/query", body = body)
                    val list = when (val decoded = response.decode<CalendarItemList>()) {
                        is RepositoryResult.Failure -> return decoded
                        is RepositoryResult.Content -> decoded.value
                    }
                    items += list.items
                    val cursor = list.nextCursor
                    if (cursor != null) {
                        body = JsonObject(
                            base + ("limit" to JsonPrimitive(PAGE_SIZE)) + ("cursor" to JsonPrimitive(cursor)),
                        ).toString()
                    }
                } while (cursor != null && items.size < MAX_ITEMS)
                RepositoryResult.Content(items.take(MAX_ITEMS))
            }
        }

    private companion object {
        const val PAGE_SIZE = 200
        const val MAX_ITEMS = 1_000
    }
}
