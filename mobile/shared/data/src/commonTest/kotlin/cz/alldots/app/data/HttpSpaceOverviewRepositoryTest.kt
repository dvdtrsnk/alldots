package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.Overview
import cz.alldots.app.domain.OverviewProject
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val SPACE_PROJECTS_ID = "aaaaaaaa-0000-4000-8000-000000000002"
private const val SPACE_EVENTS_ID = "aaaaaaaa-0000-4000-8000-000000000003"
private const val SPACE_ARCHIVED_ID = "aaaaaaaa-0000-4000-8000-000000000004"

private const val SPACE_DATABASE_LIST = """{"databases":[
    {"id":"$SPACE_PROJECTS_ID","key":"projects","name":"Projects"},
    {"id":"$SPACE_EVENTS_ID","key":"events","name":"Events","icon":"calendar","color":"#FF3B30","overviewOrder":2},
    {"id":"$SPACE_ARCHIVED_ID","key":"old","name":"Old","archivedAt":"2026-12-01T10:00:00.000Z"}]}"""

private const val SPACE_PROJECT_ITEMS = """{"items":[
    {"id":"p1","databaseId":"$SPACE_PROJECTS_ID","properties":{"name":"Roof","pinned":true,"pinnedOrder":1,
    "status":"inProgress","color":"#007AFF"}}]}"""

class HttpSpaceOverviewRepositoryTest {
    private val requests = mutableListOf<Pair<String, String>>()

    private fun repository(): HttpSpaceOverviewRepository {
        val engine = MockEngine { request ->
            requests += request.url.encodedPath to request.body.toByteArray().decodeToString()
            val body = when (request.url.encodedPath) {
                "/api/spaces/$SPACE_A/api/databases" -> SPACE_DATABASE_LIST
                "/api/spaces/$SPACE_A/api/databases/$SPACE_PROJECTS_ID/query" -> SPACE_PROJECT_ITEMS
                else -> null
            }
            if (body == null) {
                respond("{}", HttpStatusCode.NotFound, headersOf(HttpHeaders.ContentType, "application/json"))
            } else {
                respond(body, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))
            }
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val api = AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}).inSpace(SPACE_A)
        return HttpSpaceOverviewRepository(api)
    }

    @Test
    fun theOverviewOfASpaceIsItsDatabasesAndThePinnedProjectsReadThroughTheSpaceAndNeverTheOverviewRoute() = runTest {
        val overview = assertIs<RepositoryResult.Content<Overview>>(repository().load()).value

        assertEquals(
            listOf(OverviewProject("p1", "Roof", "#007AFF", "inProgress", pinned = true, pinnedOrder = 1.0)),
            overview.projects,
        )
        assertEquals(setOf(SPACE_PROJECTS_ID, SPACE_EVENTS_ID), overview.collections.map { it.databaseId }.toSet())
        assertEquals("Events", overview.collections.single { it.databaseId == SPACE_EVENTS_ID }.name)
        assertEquals(0, overview.summary.inboxPending)
        assertEquals(0, overview.summary.mailUnread)
        assertEquals(0, overview.summary.problemCount)
        assertEquals(
            setOf("/api/spaces/$SPACE_A/api/databases", "/api/spaces/$SPACE_A/api/databases/$SPACE_PROJECTS_ID/query"),
            requests.map { it.first }.toSet(),
        )
        assertTrue(requests.none { it.first.endsWith("/api/overview") })
        assertTrue(requests.single { it.first.endsWith("/query") }.second.contains("pinned"))
    }
}
