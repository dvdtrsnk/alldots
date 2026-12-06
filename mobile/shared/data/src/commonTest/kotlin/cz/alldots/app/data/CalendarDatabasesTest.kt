package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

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
}
