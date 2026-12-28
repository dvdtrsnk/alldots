package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val SERVER = "https://s.example"
private const val TASK = """{"id":"t1","databaseId":"db-tasks","version":"3","properties":{"name":"Water"}}"""

private fun json(text: String): JsonObject = ApiJson.parseToJsonElement(text).jsonObject

/** Assigning members to a task and listing the tasks assigned to one member. */
class MemberAssigneesTest {
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()

    private fun work(): WorkData {
        val engine = MockEngine { request ->
            requests += request
            bodies += request.body.toByteArray().decodeToString()
            val body = when (request.url.encodedPath) {
                "/api/databases" -> """{"databases":[{"id":"db-tasks","key":"tasks"}],"nextCursor":null}"""
                "/api/databases/db-tasks/query" -> """{"items":[$TASK],"nextCursor":null}"""
                else -> TASK
            }
            respond(body, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession(SERVER, "tok")) }
        return WorkData(AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}))
    }

    private fun task() = WorkItem(ItemKind.TASK, "t1", "3", "Water", Schedule(null, null, null))

    private fun patchBody(): JsonObject {
        val patch = requests.indexOfFirst { it.method == HttpMethod.Patch }
        assertEquals("/api/items/t1", requests[patch].url.encodedPath)
        return json(bodies[patch])
    }

    @Test fun `assigning members patches the task with exactly those user ids`() = runTest {
        assertIs<RepositoryResult.Content<WorkItem>>(
            work().details.update(task(), ItemChange.Assignees(listOf("u1", "u3"))),
        )

        assertEquals(
            json("""{"properties":{"assignees":["u1","u3"]},"ifVersion":"3"}"""),
            patchBody(),
        )
    }

    @Test fun `assigning no member clears the property`() = runTest {
        assertIs<RepositoryResult.Content<WorkItem>>(work().details.update(task(), ItemChange.Assignees(emptyList())))

        assertEquals(json("""{"properties":{"assignees":null},"ifVersion":"3"}"""), patchBody())
    }

    @Test fun `a list asked for one member adds the in filter to the filter of the list`() = runTest {
        val scopes = listOf(TaskScope.TODAY, TaskScope.PLANNED, TaskScope.ALL)
        for (scope in scopes) {
            requests.clear()
            bodies.clear()
            assertIs<RepositoryResult.Content<List<WorkItem>>>(work().tasks.tasks(scope, "u1"))

            val filter = json(bodies.last()).getValue("filter").jsonObject
            assertEquals("and", filter.getValue("type").jsonPrimitive.content, "$scope")
            val nodes = filter.getValue("nodes").jsonArray
            assertEquals(2, nodes.size, "$scope")
            assertEquals(TaskFilters.forScope(scope), nodes[0], "$scope")
            assertEquals(json("""{"type":"in","property":"assignees","value":["u1"]}"""), nodes[1], "$scope")
        }
    }

    @Test fun `a list asked for no member keeps the filter of the list`() = runTest {
        for (scope in listOf(TaskScope.TODAY, TaskScope.PLANNED, TaskScope.ALL)) {
            bodies.clear()
            assertIs<RepositoryResult.Content<List<WorkItem>>>(work().tasks.tasks(scope))
            val sent = json(bodies.last()).getValue("filter")
            assertEquals(TaskFilters.forScope(scope), sent, "$scope")
            assertEquals(false, "assignees" in sent.toString(), "$scope")
        }
    }
}
