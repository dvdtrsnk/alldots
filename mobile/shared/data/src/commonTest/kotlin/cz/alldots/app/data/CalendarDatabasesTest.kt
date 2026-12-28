package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

class CalendarDatabasesTest {

    @Test
    fun theIdsAreReadOncePerSession() = runTest {
        var schemaReads = 0
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "first")) }
        val engine = MockEngine { request ->
            schemaReads++
            val id = if (request.headers[HttpHeaders.Authorization] == "Bearer first") "db-first" else "db-second"
            respond(
                """{"databases":[{"databaseId":"$id","key":"events"}]}""",
                HttpStatusCode.OK,
                headersOf(HttpHeaders.ContentType, "application/json"),
            )
        }
        val databases = CalendarDatabases(AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}))

        assertEquals("db-first", assertIs<RepositoryResult.Content<String>>(databases.id("events")).value)
        assertEquals("db-first", assertIs<RepositoryResult.Content<String>>(databases.id("events")).value)
        assertEquals(1, schemaReads)

        // Signed out and in as someone else without a restart: their tenant has databases of its own.
        storage.save(StoredSession("https://s.example", "second"))

        assertEquals("db-second", assertIs<RepositoryResult.Content<String>>(databases.id("events")).value)
        assertEquals(2, schemaReads)
    }

    private fun databasesOver(
        queries: MutableList<JsonObject>,
        bodies: MutableList<String> = mutableListOf(),
        answer: (JsonObject) -> String,
    ): CalendarDatabases {
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val engine = MockEngine { request ->
            val body = if (request.url.encodedPath == "/api/schema") {
                """{"databases":[{"databaseId":"db-1","key":"invitations"}]}"""
            } else {
                val sent = request.body.toByteArray().decodeToString()
                val query = Json.parseToJsonElement(sent).jsonObject
                bodies += sent
                queries += query
                answer(query)
            }
            respond(body, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))
        }
        return CalendarDatabases(AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}))
    }

    private fun item(id: String) = """{"id":"$id","properties":{},"version":"1"}"""

    @Test
    fun theItemsOfEveryPageAreRead() = runTest {
        val queries = mutableListOf<JsonObject>()
        val bodies = mutableListOf<String>()
        val databases = databasesOver(queries, bodies) { query ->
            if (query["cursor"] == null) {
                """{"items":[${item("a")},${item("b")}],"nextCursor":"next"}"""
            } else {
                """{"items":[${item("c")}],"nextCursor":null}"""
            }
        }

        val items = assertIs<RepositoryResult.Content<List<CalendarStoredItem>>>(
            databases.items("invitations", """{"include":{"relations":{"account":["address"]}}}"""),
        )

        assertEquals(listOf("a", "b", "c"), items.value.map { it.id })
        assertEquals(2, queries.size)
        assertEquals("""{"include":{"relations":{"account":["address"]}}}""", bodies[0])
        assertEquals("next", queries[1]["cursor"]?.jsonPrimitive?.content)
        assertEquals(200, queries[1]["limit"]?.jsonPrimitive?.int)
        assertTrue(queries.all { "include" in it })
    }

    @Test
    fun theReadStopsAtTheBoundOfItemsEvenWhenTheServerHasMore() = runTest {
        val queries = mutableListOf<JsonObject>()
        val databases = databasesOver(queries) { query ->
            val page = (query["cursor"]?.jsonPrimitive?.content?.toInt() ?: 0)
            val items = (0 until 200).joinToString(",") { item("p$page-$it") }
            """{"items":[$items],"nextCursor":"${page + 1}"}"""
        }

        val items = assertIs<RepositoryResult.Content<List<CalendarStoredItem>>>(databases.items("invitations"))

        assertEquals(1_000, items.value.size)
        assertEquals(5, queries.size)
    }
}
