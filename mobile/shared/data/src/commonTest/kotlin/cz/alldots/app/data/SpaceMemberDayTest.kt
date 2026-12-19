package cz.alldots.app.data

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TimelineVisibility
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val TASKS_ID = "db-tasks"
private const val TASK = "t1"
private const val WIRE_SPACE = "/api/spaces/$SPACE_A"

private fun property(id: String, key: String, type: String, personal: Boolean) =
    """{"id":"$id","key":"$key","type":"$type","name":"$key","owner":"user","filterable":false,""" +
        """"personal":$personal,"config":{}}"""

private val SCHEMA = """{
  "tenant":{"timezone":"UTC","today":"2026-12-19"},
  "databases":[
    {"databaseId":"$TASKS_ID","key":"tasks","name":"Tasks","properties":[
      ${property("a1", "name", "title", false)},
      ${property("a2", "assignees", "people", false)},
      ${property("a3", "timelineVisibility", "select", true)}
    ]}
  ]
}"""

private fun taskJson(visibility: String?) =
    """{"id":"$TASK","databaseId":"$TASKS_ID","version":"3","properties":{"name":"Water","assignees":["u1"]""" +
        (visibility?.let { ""","timelineVisibility":"$it"""" } ?: "") + "}}"

private fun obj(text: String): JsonObject = ApiJson.parseToJsonElement(text).jsonObject

private fun jsonObject(vararg pairs: Pair<String, JsonElement>) = JsonObject(mapOf(*pairs))

/** A member's day in a space: the query that lists it, the value that reads it and the switch that writes it. */
class SpaceMemberDayTest {
    private fun recorder(visibility: String? = null) = Recorder { request ->
        val path = request.url.encodedPath
        when {
            path.endsWith("/api/schema") -> json(SCHEMA)
            path.endsWith("/api/databases") ->
                json("""{"databases":[{"id":"$TASKS_ID","key":"tasks"}],"nextCursor":null}""")
            path.endsWith("/query") -> json("""{"items":[${taskJson(visibility)}],"nextCursor":null}""")
            path.contains("/api/items/$TASK") -> json(taskJson(visibility))
            else -> respond("", HttpStatusCode.NotFound)
        }
    }

    private fun task() = WorkItem(ItemKind.TASK, TASK, "v1", "Water", Schedule("2026-12-19", null, null))

    @Test fun `the member's day query is the Today filter of a shown task or an assigned one with no value`() =
        runTest {
            val recorder = recorder()
            val api = recorder.api.inSpace(SPACE_A)

            val answer = HttpTaskRepository(ItemsApi(api), ItemWrites(api)).todayOfMember("u1")

            assertIs<RepositoryResult.Content<List<WorkItem>>>(answer)
            val query = recorder.requests.indexOfFirst { it.url.encodedPath.endsWith("/query") }
            assertEquals("$WIRE_SPACE/api/databases/$TASKS_ID/query", recorder.requests[query].url.encodedPath)
            val filter = recorder.bodyJson(query).getValue("filter").jsonObject
            assertEquals("and", filter.getValue("type").jsonPrimitive.content)
            val nodes = filter.getValue("nodes").jsonArray
            assertEquals(2, nodes.size)
            assertEquals(TaskFilters.forScope(TaskScope.TODAY), nodes[0])
            assertEquals(
                obj(
                    """{"type":"or","nodes":[
                      {"type":"equals","property":"timelineVisibility","value":"shown"},
                      {"type":"and","nodes":[
                        {"type":"is_empty","property":"timelineVisibility"},
                        {"type":"in","property":"assignees","value":["u1"]}
                      ]}
                    ]}""",
                ),
                nodes[1],
            )
        }

    @Test fun `a task reads the member's own value of its place in the day`() = runTest {
        val cases = mapOf(
            "shown" to TimelineVisibility.SHOWN,
            "hidden" to TimelineVisibility.HIDDEN,
            "other" to null,
            null to null,
        )
        cases.forEach { (wire, expected) ->
            val recorder = recorder(wire)
            val api = recorder.api.inSpace(SPACE_A)

            val loaded = HttpItemRepository(ItemsApi(api), ItemWrites(api)) { "2026-12-19" }.load(ItemKind.TASK, TASK)

            val item = assertIs<RepositoryResult.Content<WorkItem>>(loaded).value
            assertEquals(expected, item.timelineVisibility, "$wire")
        }
    }

    @Test fun `the switch writes the member's own value to the personal route of the space`() = runTest {
        val cases = listOf(true to "shown", false to "hidden")
        cases.forEach { (shown, wire) ->
            val recorder = recorder()
            val api = recorder.api.inSpace(SPACE_A)

            val answer = HttpItemRepository(ItemsApi(api), ItemWrites(api)) { "2026-12-19" }
                .update(task(), ItemChange.InMyDay(shown))

            assertIs<RepositoryResult.Content<*>>(answer, wire)
            val writes = recorder.requests.indices.filter { recorder.requests[it].method != HttpMethod.Get }
            assertEquals(1, writes.size, wire)
            assertEquals("PUT", recorder.requests[writes.single()].method.value, wire)
            val sent = recorder.requests[writes.single()]
            assertEquals("$WIRE_SPACE/api/items/$TASK/personal", sent.url.encodedPath, wire)
            assertEquals(
                jsonObject("values" to jsonObject("timelineVisibility" to JsonPrimitive(wire))),
                recorder.bodyJson(writes.single()),
                wire,
            )
            assertTrue(recorder.requests.none { it.method == HttpMethod.Patch }, wire)
        }
    }
}
