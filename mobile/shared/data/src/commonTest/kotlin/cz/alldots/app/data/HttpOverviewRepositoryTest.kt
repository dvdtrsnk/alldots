package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.Overview
import cz.alldots.app.domain.OverviewProject
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

private const val OVERVIEW_PROJECTS_ID = "aaaaaaaa-0000-4000-8000-000000000002"
private const val EVENTS_ID = "aaaaaaaa-0000-4000-8000-000000000003"
private const val GONE_ID = "aaaaaaaa-0000-4000-8000-000000000004"

private const val OVERVIEW = """{"inboxPending":9,"mailUnread":5,"problemCount":2,
    "collections":[{"databaseId":"$EVENTS_ID","ownerModuleId":"events"},
    {"databaseId":"$GONE_ID","ownerModuleId":"people"}]}"""

/** The answer of a server from before the overview stopped counting tasks, projects and items. */
private const val COUNTED_OVERVIEW = """{"inboxPending":9,"mailUnread":5,"tasksToday":4,"problemCount":2,
    "journalTodayItemId":"j1",
    "collections":[{"databaseId":"$EVENTS_ID","ownerModuleId":"events","itemCount":214}]}"""

private const val DATABASES = """{"databases":[
    {"id":"$OVERVIEW_PROJECTS_ID","key":"projects","name":"Projects"},
    {"id":"$EVENTS_ID","key":"events","name":"Events","icon":"calendar","color":"#FF3B30","overviewOrder":2,
    "clientVisible":true,"overviewHidden":false}]}"""

private const val PROJECTS = """{"items":[
    {"id":"p1","databaseId":"$OVERVIEW_PROJECTS_ID","properties":{"name":"Alldots iOS","pinned":true,"pinnedOrder":1,
    "status":"inProgress","color":"#007AFF"}}]}"""

class HttpOverviewRepositoryTest {
    /** The path and the body of each request. The reads go out at once on several threads, which a list would drop. */
    private val sent = MutableStateFlow(emptyList<Pair<String, String>>())

    private fun repository(
        overview: String = OVERVIEW,
        handler: (HttpRequestData) -> String? = { null },
    ): HttpOverviewRepository {
        val engine = MockEngine { request ->
            val body = request.body.toByteArray().decodeToString()
            sent.update { it + (request.url.encodedPath to body) }
            handler(request)?.let { return@MockEngine json(it, HttpStatusCode.ServiceUnavailable) }
            when (request.url.encodedPath) {
                "/api/overview" -> json(overview)
                "/api/databases" -> json(DATABASES)
                "/api/databases/$OVERVIEW_PROJECTS_ID/query" -> json(PROJECTS)
                else -> json("{}", HttpStatusCode.NotFound)
            }
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        return HttpOverviewRepository(AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}))
    }

    private fun MockRequestHandleScope.json(
        body: String,
        status: HttpStatusCode = HttpStatusCode.OK,
    ): HttpResponseData =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test
    fun theOverviewJoinsTheCountsTheDatabasesAndThePinnedProjects() = runTest {
        val result = repository().load()

        val overview = assertIs<RepositoryResult.Content<Overview>>(result).value
        assertEquals(9, overview.summary.inboxPending)
        assertEquals(5, overview.summary.mailUnread)
        assertEquals(2, overview.summary.problemCount)
        assertEquals(
            listOf(OverviewProject("p1", "Alldots iOS", "#007AFF", "inProgress", pinned = true, pinnedOrder = 1.0)),
            overview.projects,
        )
        assertEquals(
            setOf("/api/overview", "/api/databases", "/api/databases/$OVERVIEW_PROJECTS_ID/query"),
            sent.value.map { it.first }.toSet(),
        )
        val collection = overview.collections.single()
        assertEquals("Events", collection.name)
        assertEquals("events", collection.ownerModuleId)
        assertEquals(2, collection.order)
        assertEquals("calendar", collection.icon)
    }

    @Test
    fun theHabitCountsOfTheSummaryAreRead() = runTest {
        val withHabits = OVERVIEW.replace(
            """"problemCount":2,""",
            """"problemCount":2,"habits":{"total":3,"scheduledToday":2,"doneToday":1},""",
        )

        val summary = assertIs<RepositoryResult.Content<Overview>>(repository(withHabits).load()).value.summary

        assertEquals(Triple(3, 2, 1), Triple(summary.habitCount, summary.habitsScheduledToday, summary.habitsDoneToday))
    }

    @Test
    fun aSummaryWithoutHabitsHasNone() = runTest {
        val summary = assertIs<RepositoryResult.Content<Overview>>(repository().load()).value.summary

        assertEquals(0, summary.habitCount)
    }

    @Test
    fun theAnswerOfAServerThatStillCountsReadsAsWell() = runTest {
        val overview = assertIs<RepositoryResult.Content<Overview>>(repository(COUNTED_OVERVIEW).load()).value

        assertEquals(9, overview.summary.inboxPending)
        assertEquals(listOf("events"), overview.collections.map { it.ownerModuleId })
    }

    @Test
    fun theReadsGoOutTogether() = runTest {
        val projectsAsked = CompletableDeferred<Unit>()
        val engine = MockEngine { request ->
            when (request.url.encodedPath) {
                // The overview answers only once the last read went out: read one after another, it never would.
                "/api/overview" -> withTimeoutOrNull(5.seconds) { projectsAsked.await() }
                    ?.let { json(OVERVIEW) } ?: json("{}", HttpStatusCode.ServiceUnavailable)
                "/api/databases" -> json(DATABASES)
                "/api/databases/$OVERVIEW_PROJECTS_ID/query" -> {
                    projectsAsked.complete(Unit)
                    json(PROJECTS)
                }
                else -> json("{}", HttpStatusCode.NotFound)
            }
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val repo = HttpOverviewRepository(AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}))

        assertIs<RepositoryResult.Content<Overview>>(repo.load())
    }

    @Test
    fun aCollectionWithoutADatabaseEntryIsLeftOut() = runTest {
        val overview = assertIs<RepositoryResult.Content<Overview>>(repository().load()).value

        assertTrue(overview.collections.none { it.databaseId == GONE_ID })
    }

    @Test
    fun theProjectsAreQueriedForPinnedOnesWithoutRelations() = runTest {
        repository().load()

        val body = sent.value.single { it.first == "/api/databases/$OVERVIEW_PROJECTS_ID/query" }.second
        val query = Json.parseToJsonElement(body).jsonObject
        val filter = query.getValue("filter").jsonObject
        assertEquals("equals", filter.getValue("type").jsonPrimitive.content)
        assertEquals("pinned", filter.getValue("property").jsonPrimitive.content)
        assertNull(query["include"])
    }

    @Test
    fun aFailureOfTheOverviewIsThatFailure() = runTest {
        val repo = repository { request -> "{}".takeIf { request.url.encodedPath == "/api/overview" } }

        assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(repo.load()).kind)
    }

    @Test
    fun anUnreadableOverviewIsInvalidData() = runTest {
        val repo = repository(overview = """{"inboxPending":"many"}""")

        assertEquals(FailureKind.INVALID_DATA, assertIs<RepositoryResult.Failure>(repo.load()).kind)
    }

    @Test
    fun aFailureOfTheProjectsIsThatFailure() = runTest {
        val repo =
            repository { request -> "{}".takeIf { request.url.encodedPath.endsWith("$OVERVIEW_PROJECTS_ID/query") } }

        assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(repo.load()).kind)
    }

    @Test
    fun aFailureOfTheDatabasesIsThatFailure() = runTest {
        val repo = repository { request -> "{}".takeIf { request.url.encodedPath == "/api/databases" } }

        assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(repo.load()).kind)
    }
}
