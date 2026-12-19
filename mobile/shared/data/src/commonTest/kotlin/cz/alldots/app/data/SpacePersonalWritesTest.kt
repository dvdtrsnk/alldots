package cz.alldots.app.data

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val TASKS_ID = "db-task"
private const val TASK = "t1"
private const val WIRE_SPACE = "/api/spaces/$SPACE_A"

private fun property(id: String, key: String, type: String, personal: Boolean) =
    """{"id":"$id","key":"$key","type":"$type","name":"$key","owner":"user","filterable":false,""" +
        """"personal":$personal,"config":{}}"""

/** The schema of a space (and of a personal tenant, which marks the same properties): the seed's personal ones. */
private val SCHEMA = """{
  "tenant":{"timezone":"UTC","today":"2026-12-19"},
  "databases":[
    {"databaseId":"$TASKS_ID","key":"tasks","name":"Tasks","properties":[
      ${property("a1", "name", "title", false)},
      ${property("a2", "date", "date", false)},
      ${property("a3", "timeFrom", "time", false)},
      ${property("a4", "timeTo", "time", false)},
      ${property("a5", "manualOrder", "number", true)},
      ${property("a6", "notifications", "checkbox", true)},
      ${property("a7", "alarm", "checkbox", true)},
      ${property("a8", "privateNote", "text", true)}
    ]},
    {"databaseId":"$PROJECTS_ID","key":"projects","name":"Projects","properties":[
      ${property("b1", "name", "title", false)},
      ${property("b2", "pinned", "checkbox", true)},
      ${property("b3", "pinnedOrder", "number", true)},
      ${property("b4", "privateNote", "text", true)}
    ]}
  ]
}"""

private const val TASK_JSON =
    """{"id":"$TASK","databaseId":"$TASKS_ID","version":"3","properties":{"name":"Water","status":"notDone"}}"""

private fun json(vararg pairs: Pair<String, JsonElement>) = JsonObject(mapOf(*pairs))

private fun number(value: Double) = JsonPrimitive(value)

/** One write a screen made, as the server saw it: its method, its path under the scope and its body. */
private data class Write(val method: String, val path: String, val body: JsonObject)

class SpacePersonalWritesTest {
    private class Scope(val space: String?, val path: String) {
        val prefix get() = space?.let { "/api/spaces/$it" }.orEmpty()
    }

    private val personalTenant = Scope(null, "")
    private val inSpace = Scope(SPACE_A, WIRE_SPACE)

    private fun recorder() = Recorder { request ->
        val path = request.url.encodedPath
        when {
            path.endsWith("/api/schema") -> json(SCHEMA)
            path.contains("/api/items/") && path.endsWith("/$PROJECT_ITEM") -> json(PROJECT_JSON)
            path.contains("/api/items/") || path.endsWith("/personal") -> json(TASK_JSON)
            else -> respond("", HttpStatusCode.NotFound)
        }
    }

    private fun Recorder.apiOf(scope: Scope): AuthenticatedApi = scope.space?.let(api::inSpace) ?: api

    private fun Recorder.writes(scope: Scope): List<Write> = requests.indices
        .filter { requests[it].method != HttpMethod.Get }
        .map { Write(requests[it].method.value, requests[it].url.encodedPath.removePrefix(scope.prefix), bodyJson(it)) }

    private fun Recorder.schemaReads() = requests.count { it.url.encodedPath.endsWith("/api/schema") }

    private fun repository(recorder: Recorder, scope: Scope): HttpItemRepository {
        val api = recorder.apiOf(scope)
        return HttpItemRepository(ItemsApi(api), ItemWrites(api)) { "2026-12-19" }
    }

    private fun task(order: Double? = null) =
        WorkItem(ItemKind.TASK, TASK, "v1", "Water", Schedule("2026-12-19", null, null), manualOrder = order)

    private fun patchOf(vararg properties: Pair<String, JsonElement>) =
        Write("PATCH", "/api/items/$TASK", json("properties" to json(*properties), "ifVersion" to JsonPrimitive("v1")))

    private fun personalOf(vararg values: Pair<String, JsonElement>) =
        Write("PUT", "/api/items/$TASK/personal", json("values" to json(*values)))

    private val moved = Schedule("2026-12-24", null, null)
    private val movedProperties = arrayOf(
        "date" to JsonPrimitive("2026-12-24"),
        "timeFrom" to JsonNull,
        "timeTo" to JsonNull,
    )

    @Test fun `the schema reads the personal flag of a property and a property without it is not personal`() {
        val schema = ApiJson.decodeFromString(SchemaDto.serializer(), SCHEMA).toDomain()
        val tasks = checkNotNull(schema.database("tasks"))
        assertEquals(
            mapOf(
                "name" to false, "date" to false, "timeFrom" to false, "timeTo" to false, "manualOrder" to true,
                "notifications" to true, "alarm" to true, "privateNote" to true,
            ),
            tasks.properties.associate { it.key to it.personal },
        )
        val bare = ApiJson.decodeFromString(
            SchemaPropertyDto.serializer(),
            """{"id":"x","key":"k","type":"text"}""",
        )
        assertEquals(false, bare.toDomain().personal)
    }

    @Test fun `in a space a task's reminder and alarm and order go to the personal route and no item write names them`() =
        runTest {
            val cases = listOf(
                ItemChange.Reminder(TaskReminder.ALARM) to
                    listOf(personalOf("notifications" to JsonPrimitive(true), "alarm" to JsonPrimitive(true))),
                ItemChange.Reminder(TaskReminder.OFF) to
                    listOf(personalOf("notifications" to JsonPrimitive(false), "alarm" to JsonPrimitive(false))),
                ItemChange.Arrange(2.0, null) to listOf(personalOf("manualOrder" to number(2.0))),
                ItemChange.Arrange(3.0, moved) to
                    listOf(patchOf(*movedProperties), personalOf("manualOrder" to number(3.0))),
                ItemChange.Reschedule(moved) to listOf(patchOf(*movedProperties)),
                ItemChange.Title("Renamed") to listOf(patchOf("name" to JsonPrimitive("Renamed"))),
            )
            cases.forEach { (change, expected) ->
                val recorder = recorder()
                assertIs<RepositoryResult.Content<*>>(repository(recorder, inSpace).update(task(), change), "$change")
                assertEquals(expected, recorder.writes(inSpace), "$change")
                assertTrue(recorder.requests.all { it.url.encodedPath.startsWith("$WIRE_SPACE/api/") }, "$change")
            }
        }

    @Test fun `in a personal tenant the same changes send the one item write they always sent and read no schema`() =
        runTest {
            val allKeys = arrayOf(
                "manualOrder" to number(3.0),
                *movedProperties,
            )
            val cases = listOf(
                ItemChange.Reminder(TaskReminder.ALARM) to
                    patchOf("notifications" to JsonPrimitive(true), "alarm" to JsonPrimitive(true)),
                ItemChange.Arrange(2.0, null) to patchOf("manualOrder" to number(2.0)),
                ItemChange.Arrange(3.0, moved) to patchOf(*allKeys),
            )
            cases.forEach { (change, expected) ->
                val recorder = recorder()
                assertIs<RepositoryResult.Content<*>>(repository(recorder, personalTenant).update(task(), change))
                assertEquals(listOf(expected), recorder.writes(personalTenant), "$change")
                assertEquals(0, recorder.schemaReads(), "$change")
            }
        }

    @Test fun `a change of a space that names no personal property reads no more than the schema`() = runTest {
        val recorder = recorder()
        repository(recorder, inSpace).update(task(), ItemChange.Flagged(true))

        assertEquals(listOf(patchOf("flagged" to JsonPrimitive(true))), recorder.writes(inSpace))
    }

    @Test fun `in a space a project's pin and a private note go to the personal route and the rest to the item write`() =
        runTest {
            val cases = listOf(
                mapOf("pinned" to FieldValue.Flag(true), "pinnedOrder" to FieldValue.Number(2.0)) to
                    listOf(
                        Write(
                            "PUT",
                            "/api/items/$PROJECT_ITEM/personal",
                            json("values" to json("pinned" to JsonPrimitive(true), "pinnedOrder" to number(2.0))),
                        ),
                    ),
                mapOf("privateNote" to FieldValue.Text("mine")) to
                    listOf(
                        Write(
                            "PUT",
                            "/api/items/$PROJECT_ITEM/personal",
                            json("values" to json("privateNote" to JsonPrimitive("mine"))),
                        ),
                    ),
                mapOf("name" to FieldValue.Text("New"), "pinned" to FieldValue.Flag(false)) to
                    listOf(
                        Write(
                            "PATCH",
                            "/api/items/$PROJECT_ITEM",
                            json(
                                "properties" to json("name" to JsonPrimitive("New")),
                                "ifVersion" to JsonPrimitive("v1"),
                            ),
                        ),
                        Write(
                            "PUT",
                            "/api/items/$PROJECT_ITEM/personal",
                            json("values" to json("pinned" to JsonPrimitive(false))),
                        ),
                    ),
                mapOf("name" to FieldValue.Text("New")) to
                    listOf(
                        Write(
                            "PATCH",
                            "/api/items/$PROJECT_ITEM",
                            json(
                                "properties" to json("name" to JsonPrimitive("New")),
                                "ifVersion" to JsonPrimitive("v1"),
                            ),
                        ),
                    ),
            )
            cases.forEach { (changes, expected) ->
                val recorder = recorder()
                val api = recorder.apiOf(inSpace)
                val reads = HttpCollectionReads(api)
                val projects = checkNotNull((reads.schema() as RepositoryResult.Content).value.database("projects"))

                val answer = HttpCollectionWrites(api, reads).update(projects, PROJECT_ITEM, "v1", changes)

                assertIs<RepositoryResult.Content<*>>(answer, "$changes")
                assertEquals(expected, recorder.writes(inSpace), "$changes")
            }
        }

    @Test fun `in a personal tenant a project's pin and name go in the one item write`() = runTest {
        val recorder = recorder()
        val api = recorder.apiOf(personalTenant)
        val reads = HttpCollectionReads(api)
        val projects = checkNotNull((reads.schema() as RepositoryResult.Content).value.database("projects"))
        val changes = mapOf("name" to FieldValue.Text("New"), "pinned" to FieldValue.Flag(true))

        val written = HttpCollectionWrites(api, reads).update(projects, PROJECT_ITEM, "v1", changes)
        assertIs<RepositoryResult.Content<*>>(written)

        assertEquals(
            listOf(
                Write(
                    "PATCH",
                    "/api/items/$PROJECT_ITEM",
                    buildJsonObject {
                        put("ifVersion", "v1")
                        put(
                            "properties",
                            json("name" to JsonPrimitive("New"), "pinned" to JsonPrimitive(true)),
                        )
                    },
                ),
            ),
            recorder.writes(personalTenant),
        )
    }
}
