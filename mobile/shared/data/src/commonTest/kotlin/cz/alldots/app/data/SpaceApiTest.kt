package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private data class SentRequest(val method: String, val path: String, val query: String, val body: String)

private val SESSION = StoredSession("https://s.example", "tok")

/** The routes the space form serves that [SpaceApiTest] sends, and the ones of a family that stays personal. */
private val SPACE_ROUTES = listOf(
    Triple(HttpMethod.Get, "/api/schema", null),
    Triple(HttpMethod.Get, "/api/items/i1", null),
    Triple(HttpMethod.Post, "/api/databases/d1/query", """{"limit":5}"""),
    Triple(HttpMethod.Patch, "/api/items/i1", """{"properties":{"name":"A"}}"""),
    Triple(HttpMethod.Put, "/api/items/i1/page.md", "# Page"),
    Triple(HttpMethod.Post, "/api/items/i1/page/subpages", """{"fromBlockIds":["b1"]}"""),
    Triple(HttpMethod.Delete, "/api/items/i1", null),
    Triple(HttpMethod.Get, "/api/calendar/reminders", null),
    Triple(HttpMethod.Get, "/api/calendar/timeline", null),
    Triple(HttpMethod.Get, "/api/calendar/agenda", null),
    Triple(HttpMethod.Get, "/api/calendar/feed-link", null),
    Triple(HttpMethod.Post, "/api/calendar/feed-link", null),
    Triple(HttpMethod.Delete, "/api/calendar/feed-link", null),
    Triple(HttpMethod.Get, "/api/calendar/calendars/c1/cancellation-impact", null),
    Triple(HttpMethod.Post, "/api/calendar/items/i1/duplicate", """{"date":"2026-12-21"}"""),
    Triple(HttpMethod.Put, "/api/tasks/t1/recurrence", """{"preset":"daily"}"""),
    Triple(HttpMethod.Delete, "/api/tasks/t1/recurrence", null),
    Triple(HttpMethod.Post, "/api/tasks/t1/recurrence/skip", null),
    Triple(HttpMethod.Post, "/api/tasks/series/s1/occurrences/2026-12-21", null),
    Triple(HttpMethod.Put, "/api/tasks/t1/host-events/e1", null),
    Triple(HttpMethod.Delete, "/api/tasks/t1/host-events/e1", null),
    Triple(HttpMethod.Delete, "/api/tasks/t1/host-events", """{"date":"2026-12-21"}"""),
    Triple(HttpMethod.Put, "/api/tasks/t1/completed-in-event/e1", null),
    Triple(HttpMethod.Put, "/api/tasks/t1/day-time/2026-12-21", """{"timeFrom":"09:00"}"""),
    Triple(HttpMethod.Post, "/api/events/series/s1/occurrences/2026-12-21", null),
    Triple(HttpMethod.Post, "/api/events/series/s1/end", """{"from":"2026-12-21"}"""),
    Triple(HttpMethod.Post, "/api/events/series/s1/split", """{"from":"2026-12-21"}"""),
    Triple(HttpMethod.Post, "/api/events/pages/s1@2026-12-21", null),
    Triple(HttpMethod.Get, "/api/events/e1/tasks", null),
    Triple(HttpMethod.Get, "/api/events/e1/transcript-action-items", null),
    Triple(HttpMethod.Get, "/api/events/e1/bindings", null),
    Triple(HttpMethod.Get, "/api/calendar/write-through", null),
    Triple(HttpMethod.Put, "/api/calendar/write-through", """{"writeThrough":true}"""),
)

private val PERSONAL_ONLY = listOf(
    HttpMethod.Get to "/api/overview",
    HttpMethod.Put to "/api/tasks/series/s1/habit",
    HttpMethod.Delete to "/api/tasks/series/s1/habit",
    HttpMethod.Get to "/api/calendar/events/e1/attendance",
    HttpMethod.Post to "/api/calendar/events/e1/attendance/respond",
    HttpMethod.Get to "/api/events/e1/people",
    HttpMethod.Post to "/api/events/e1/invitations",
    HttpMethod.Post to "/api/events/pages",
    HttpMethod.Get to "/api/events",
    HttpMethod.Get to "/api/calendar/calendars/c1",
    HttpMethod.Get to "/api/calendar/timeline/day",
    HttpMethod.Get to "/api/calendar/feed-link/more",
    HttpMethod.Get to "/api/calendar/write-through/more",
    HttpMethod.Get to "/api/events/e1/bindings/more",
    HttpMethod.Get to "/api/calendar/feeds/token",
    HttpMethod.Get to "/api/calendar/calendars/c1/cancellation-impact/more",
    HttpMethod.Get to "/api/mail/threads",
    HttpMethod.Get to "/api/inbox/cards",
    HttpMethod.Get to "/api/inbox-types",
    HttpMethod.Get to "/api/semp-status/summary",
    HttpMethod.Get to "/api/journal/periods/day/2026-12-19",
    HttpMethod.Get to "/api/sleep/nights",
    HttpMethod.Get to "/api/habits",
)

@OptIn(ExperimentalCoroutinesApi::class)
class SpaceApiTest {
    private val directory = newTestDirectory()
    private val sent = mutableListOf<SentRequest>()
    private var listed = listOf(SPACE_A, SPACE_B)
    private var gone = emptySet<String>()

    private fun TestScope.api(offline: Boolean = false): AuthenticatedApi {
        val engine = MockEngine { request ->
            val path = request.url.encodedPath
            val body = request.body.toByteArray().decodeToString()
            sent += SentRequest(request.method.value, path, request.url.encodedQuery, body)
            val space = SPACES_FORM.matchEntire(path)?.groupValues?.get(1)
            when {
                path == "/api/spaces" -> respond(spacesBody(), HttpStatusCode.OK, JSON)
                space != null && space in gone -> respond("{}", HttpStatusCode.NotFound, JSON)
                path.endsWith("/api/items/missing") -> respond("{}", HttpStatusCode.NotFound, JSON)
                else -> respond("""{"id":"i1","properties":{"name":"x"}}""", HttpStatusCode.OK, JSON)
            }
        }
        val storage = InMemorySessionStorage().apply { save(SESSION) }
        val layer = OfflineLayer(OfflineStore(directory, StandardTestDispatcher(testScheduler)), backgroundScope)
            .takeIf { offline }
        return AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}
    }

    private fun spacesBody() = """{"spaces":[${
        listed.joinToString(",") { """{"id":"$it","role":"editor","timezone":"UTC","name":"S","locale":"en"}""" }
    }]}"""

    private suspend fun AuthenticatedApi.sendRoute(route: Triple<HttpMethod, String, String?>) =
        send(route.first, route.second, listOf("x" to "1"), route.third)

    @Test fun `a request of a space reaches its space form with the method and query and body of its personal form`() =
        runTest {
            val api = api()
            val inSpace = api.inSpace(SPACE_A)
            SPACE_ROUTES.forEach { route ->
                api.sendRoute(route)
                inSpace.sendRoute(route)
            }
            val personal = sent.filterIndexed { index, _ -> index % 2 == 0 }
            val space = sent.filterIndexed { index, _ -> index % 2 == 1 }
            assertEquals(SPACE_ROUTES.size, space.size)
            assertEquals(SPACE_ROUTES.map { it.second }, personal.map { it.path })
            assertEquals(personal.map { it.copy(path = "/api/spaces/$SPACE_A${it.path}") }, space)
            assertTrue(personal.all { it.query == "x=1" })
        }

    @Test fun `an upload and a download of a space go to its space form`() = runTest {
        val api = api().inSpace(SPACE_B)
        api.upload("/api/files", RawBody("text/plain", "hello".encodeToByteArray()), emptyList())
        api.download("/api/blobs/b1")
        assertEquals(
            listOf("/api/spaces/$SPACE_B/api/files", "/api/spaces/$SPACE_B/api/blobs/b1"),
            sent.map { it.path },
        )
    }

    @Test fun `a request of a family that stays personal is not sent from a space but is from the personal tenant`() =
        runTest {
            val api = api()
            val inSpace = api.inSpace(SPACE_A)
            PERSONAL_ONLY.forEach { (method, path) ->
                val refused = inSpace.send(method, path)
                assertEquals(ApiResponse.Failure(FailureKind.NOT_FOUND, 404), refused, path)
            }
            assertTrue(sent.isEmpty())

            PERSONAL_ONLY.forEach { (method, path) -> api.send(method, path) }
            assertEquals(PERSONAL_ONLY.map { it.second }, sent.map { it.path })
        }

    @Test fun `a request that the server answers not found for a space that is still listed deletes nothing`() =
        runTest {
            val api = api(offline = true)
            val inSpace = api.inSpace(SPACE_A)
            inSpace.send(HttpMethod.Get, "/api/items/i1")
            val lost = lostSpaces(api)

            val missing = inSpace.send(HttpMethod.Get, "/api/items/missing")

            assertIs<ApiResponse.Failure>(missing)
            assertEquals(listOf("GET /api/spaces"), sent.drop(2).map { "${it.method} ${it.path}" })
            assertTrue(lost.isEmpty())
            assertNotNull(keptItem(api, SPACE_A))
        }

    @Test fun `a request that answers not found for a space that is gone from the list deletes it and emits its id`() =
        runTest {
            val api = api(offline = true)
            SCOPES_OF_API.forEach { space -> (space?.let(api::inSpace) ?: api).send(HttpMethod.Get, "/api/items/i1") }
            val lost = lostSpaces(api)
            listed = listOf(SPACE_B)
            gone = setOf(SPACE_A)

            val answer = api.inSpace(SPACE_A).send(HttpMethod.Post, "/api/databases/d1/query", body = "{}")

            assertIs<ApiResponse.Failure>(answer)
            assertEquals(listOf(SPACE_A), lost)
            assertNull(keptItem(api, SPACE_A))
            assertNotNull(keptItem(api, null))
            assertNotNull(keptItem(api, SPACE_B))
        }

    @Test fun `the list read again names the spaces the device kept something of and finds them gone`() = runTest {
        val api = api(offline = true)
        api.inSpace(SPACE_A).send(HttpMethod.Get, "/api/items/i1")
        api.inSpace(SPACE_B).send(HttpMethod.Get, "/api/items/i1")
        val lost = lostSpaces(api)
        listed = listOf(SPACE_B)

        // A process that never read the list before knows of the spaces from what it kept.
        val restarted = api(offline = true)
        val restartedLost = lostSpaces(restarted)
        assertEquals(setOf(SPACE_B), restarted.spaces.refresh())

        assertEquals(listOf(SPACE_A), restartedLost)
        assertTrue(lost.isEmpty())
        assertNull(keptItem(restarted, SPACE_A))
        assertNotNull(keptItem(restarted, SPACE_B))
    }

    @Test fun `a list that cannot be read changes nothing`() = runTest {
        val api = api(offline = true)
        api.inSpace(SPACE_A).send(HttpMethod.Get, "/api/items/i1")
        val lost = lostSpaces(api)
        listed = emptyList()
        val unreadable = api.spaces

        assertEquals(emptySet(), unreadable.refresh())
        assertEquals(listOf(SPACE_A), lost)

        val offlineApi = AuthenticatedApi(
            ApiClient(MockEngine { respond("", HttpStatusCode.ServiceUnavailable) }),
            InMemorySessionStorage().apply { save(SESSION) },
        ) {}
        assertNull(offlineApi.spaces.refresh())
    }

    private fun TestScope.lostSpaces(api: AuthenticatedApi): MutableList<String> {
        val lost = mutableListOf<String>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), start = CoroutineStart.UNDISPATCHED) {
            api.lostSpaces.collect { lost += it }
        }
        return lost
    }

    private suspend fun keptItem(api: AuthenticatedApi, space: String?) =
        checkNotNull(api.offline).store.answers.answer(
            accountKey(SESSION),
            ApiRequest(HttpMethod.Get, "/api/items/i1", space = space).key(),
        )

    private companion object {
        val SCOPES_OF_API = listOf(null, SPACE_A, SPACE_B)
        val SPACES_FORM = Regex("^/api/spaces/([^/]+)/api/.*$")
        val JSON = headersOf(HttpHeaders.ContentType, "application/json")
    }
}
