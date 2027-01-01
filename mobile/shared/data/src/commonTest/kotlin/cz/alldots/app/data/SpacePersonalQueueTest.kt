package cz.alldots.app.data

import cz.alldots.app.core.EventResponse.DECLINED
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TimelineVisibility
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

private val SCOPES = listOf(null, SPACE_A, SPACE_B)
private val ITEM = ApiRequest(HttpMethod.Get, "/api/items/i1")
private val OTHER_ITEM = ApiRequest(HttpMethod.Get, "/api/items/i2")
private val LIST = ApiRequest(HttpMethod.Post, "/api/databases/d1/query", body = "{}")

private const val VALUES = """{"values":{"notifications":true,"alarm":false,"manualOrder":2,"privateNote":null}}"""
private val PERSONAL = ApiRequest(HttpMethod.Put, "/api/items/i1/personal", body = VALUES)

private fun task(id: String) =
    """{"id":"$id","databaseId":"d1","properties":{"name":"Task $id","notifications":false,"manualOrder":9},""" +
        """"version":"v1"}"""

private val TIMELINE =
    ApiRequest(HttpMethod.Get, "/api/calendar/timeline", listOf("from" to "2026-11-01", "to" to "2026-11-30"))
private val AGENDA = ApiRequest(HttpMethod.Get, "/api/calendar/agenda", listOf("from" to "2026-11-23"))

/** The entry of the task i1 with a reminder, one of its trace of an earlier day, and one of another task. */
private const val ENTRIES = """{"items":[
    {"kind":"task","id":"i1","title":"Pills","date":"2026-11-23","alertMinutes":5,"travelMinutes":10,
     "notifications":true,"alarm":true},
    {"kind":"trace","id":"trace-1","taskId":"i1","day":"2026-11-22"},
    {"kind":"task","id":"i2","title":"Walk","date":"2026-11-23","alertMinutes":5,"travelMinutes":10,
     "notifications":true,"alarm":true}],"nextCursor":null}"""

/** The fields of an entry that a member's own values set. */
private val REMINDER_FIELDS = listOf("alertMinutes", "travelMinutes", "notifications", "alarm")

private const val VIEWER_SPACES =
    """{"spaces":[{"id":"$SPACE_A","role":"viewer","timezone":"UTC","name":"S","locale":"en",""" +
        """"project":{"id":"p-$SPACE_A","name":"S"}}]}"""
private const val VIEWER_DATABASES =
    """{"databases":[{"id":"db-event","key":"events","name":"Events"},{"id":"db-task","key":"tasks","name":"Tasks"}]}"""

private fun viewerDatabase(id: String, key: String, personal: List<Pair<String, String>>): String {
    val properties = personal.joinToString(",") { (name, type) ->
        """{"id":"p-$name","key":"$name","type":"$type","name":"$name","owner":"user","filterable":false,""" +
            """"personal":true,"config":{}}"""
    }
    return """{"databaseId":"$id","key":"$key","name":"$key","properties":[$properties]}"""
}

private val VIEWER_SCHEMA = """{"tenant":{"timezone":"UTC","today":"2026-11-23"},"databases":[${
    viewerDatabase(
        "db-event",
        "events",
        listOf(
            "alertMinutes" to "number",
            "travelMinutes" to "number",
            "response" to "select",
            "privateNote" to "longText",
            "timelineVisibility" to "select",
        ),
    )
},${
    viewerDatabase(
        "db-task",
        "tasks",
        listOf("notifications" to "checkbox", "alarm" to "checkbox", "timelineVisibility" to "select"),
    )
}]}"""

private fun own(values: String) = PERSONAL.copy(body = """{"values":$values}""")

private fun properties(response: ApiResponse, id: String): JsonObject {
    val body = Json.parseToJsonElement(assertIs<ApiResponse.Success>(response).body).jsonObject
    val items = body["items"]?.jsonArray?.map { it.jsonObject } ?: listOf(body)
    return items.single { it["id"].toString() == "\"$id\"" }.getValue("properties").jsonObject
}

@OptIn(ExperimentalCoroutinesApi::class)
class SpacePersonalQueueTest : QueueReplayFixture() {
    private suspend fun readEverywhere(layer: OfflineLayer) = SCOPES.forEach { space ->
        layer.read(QUEUE_SESSION, ITEM.copy(space = space)) { success(task("i1")) }
        layer.read(QUEUE_SESSION, OTHER_ITEM.copy(space = space)) { success(task("i2")) }
        layer.read(QUEUE_SESSION, LIST.copy(space = space)) {
            success("""{"items":[${task("i1")},${task("i2")}],"nextCursor":null}""")
        }
    }

    @Test fun `the personal route is a queued route that is shown at once`() {
        val route = assertNotNull(QueuedRoute.of(HttpMethod.Put, "/api/items/i1/personal"))
        assertEquals(QueuedRoute.SET_PERSONAL, route)
        assertTrue(route.shownAtOnce)
        assertEquals("PUT /api/items/:id/personal", route.template)
        assertEquals(QueuedRoute.PATCH_ITEM, QueuedRoute.of(HttpMethod.Patch, "/api/items/i1"))
    }

    @Test fun `a personal write of a space is answered at once with the item as the member now has it`() = runTest {
        val layer = layer()
        readEverywhere(layer)
        offline(layer)

        val answer = layer.write(PERSONAL.copy(space = SPACE_A))

        val shown = properties(answer, "i1")
        assertEquals("true", shown.getValue("notifications").toString())
        assertEquals("2", shown.getValue("manualOrder").toString())
        assertEquals("\"Task i1\"", shown.getValue("name").toString())
        val queued = layer.queued().writes.map { HttpMethod.parse(it.method) to it.space }
        assertEquals(listOf(QueuedRoute.SET_PERSONAL.method to SPACE_A), queued)
    }

    @Test fun `a queued personal write shows in the kept answers of its space for its item only`() = runTest {
        val layer = layer()
        readEverywhere(layer)
        offline(layer)

        layer.write(PERSONAL.copy(space = SPACE_A))

        SCOPES.forEach { space ->
            val item = properties(layer.read(QUEUE_SESSION, ITEM.copy(space = space)) { UNANSWERED }, "i1")
            val listed = properties(layer.read(QUEUE_SESSION, LIST.copy(space = space)) { UNANSWERED }, "i1")
            val untouched = properties(layer.read(QUEUE_SESSION, OTHER_ITEM.copy(space = space)) { UNANSWERED }, "i2")
            val inList = properties(layer.read(QUEUE_SESSION, LIST.copy(space = space)) { UNANSWERED }, "i2")
            val own = if (space == SPACE_A) "2" else "9"
            assertEquals(own, item.getValue("manualOrder").toString(), "item in $space")
            assertEquals(own, listed.getValue("manualOrder").toString(), "list in $space")
            assertEquals("9", untouched.getValue("manualOrder").toString(), "other item in $space")
            assertEquals("9", inList.getValue("manualOrder").toString(), "other item listed in $space")
        }
    }

    /** The entries of the kept timeline and agenda of [space], by id, which are the same in both. */
    private suspend fun entriesOf(layer: OfflineLayer, space: String?): Map<String, JsonObject> {
        val (timeline, agenda) = listOf(TIMELINE, AGENDA).map { read ->
            val answer = layer.read(QUEUE_SESSION, read.copy(space = space)) { UNANSWERED }
            val body = Json.parseToJsonElement(assertIs<ApiResponse.Success>(answer).body).jsonObject
            body.getValue("items").jsonArray.map { it.jsonObject }
        }
        assertEquals(timeline, agenda)
        return timeline.associateBy { it.getValue("id").jsonPrimitive.content }
    }

    private suspend fun offlineWithEntries(layer: OfflineLayer) {
        SCOPES.forEach { space ->
            listOf(TIMELINE, AGENDA).forEach { read ->
                layer.read(QUEUE_SESSION, read.copy(space = space)) { success(ENTRIES) }
            }
            layer.read(QUEUE_SESSION, ITEM.copy(space = space)) { success(task("i1")) }
            layer.read(QUEUE_SESSION, LIST.copy(space = space)) { success("""{"items":[${task("i1")}]}""") }
        }
        offline(layer)
    }

    private fun JsonObject.reminder() = REMINDER_FIELDS.map { getValue(it).toString() }

    @Test fun `the member's own reminder shows on the entry of the item in its space and in no other tenant`() =
        runTest {
            val before = listOf("5", "10", "true", "true")
            val cases = listOf(
                """{"alertMinutes":15,"travelMinutes":30,"notifications":false,"alarm":false}""" to
                    listOf("15", "30", "false", "false"),
                """{"alertMinutes":null,"travelMinutes":null,"notifications":null,"alarm":null}""" to
                    listOf("null", "null", "null", "null"),
                """{"alertMinutes":60}""" to listOf("60", "null", "null", "null"),
            )
            val layer = layer()
            offlineWithEntries(layer)
            cases.forEach { (values, shown) ->
                layer.write(own(values).copy(space = SPACE_A))

                SCOPES.forEach { space ->
                    val entries = entriesOf(layer, space)
                    val expected = if (space == SPACE_A) shown else before
                    assertEquals(expected, entries.getValue("i1").reminder(), "$values in $space")
                    assertEquals(before, entries.getValue("i2").reminder(), "another task after $values in $space")
                }
            }
        }

    @Test fun `an item taken off the member's day leaves the kept calendar and stays in its own read and the lists`() =
        runTest {
            val layer = layer()
            offlineWithEntries(layer)

            layer.write(own("""{"timelineVisibility":"hidden"}""").copy(space = SPACE_A))
            layer.write(own("""{"alertMinutes":15}""").copy(space = SPACE_A))

            assertEquals(setOf("i2"), entriesOf(layer, SPACE_A).keys)
            listOf(null, SPACE_B).forEach { assertEquals(setOf("i1", "trace-1", "i2"), entriesOf(layer, it).keys) }
            listOf(ITEM, LIST).forEach { read ->
                val item = properties(layer.read(QUEUE_SESSION, read.copy(space = SPACE_A)) { UNANSWERED }, "i1")
                assertEquals("\"hidden\"", item.getValue("timelineVisibility").toString(), read.path)
            }
        }

    @Test fun `an item taken off the member's day and put back before the queue is sent stays in the calendar`() =
        runTest {
            val layer = layer()
            offlineWithEntries(layer)

            layer.write(own("""{"timelineVisibility":"hidden"}""").copy(space = SPACE_A))
            layer.write(own("""{"timelineVisibility":"shown","alertMinutes":15}""").copy(space = SPACE_A))

            val entries = entriesOf(layer, SPACE_A)
            assertEquals(setOf("i1", "trace-1", "i2"), entries.keys)
            assertEquals("15", entries.getValue("i1").getValue("alertMinutes").toString())
        }

    @Test fun `a queued personal write is replayed to its space and to no other tenant`() = runTest {
        val layer = layer()
        readEverywhere(layer)
        offline(layer)
        layer.write(PERSONAL.copy(space = SPACE_A))
        layer.write(PERSONAL.copy(space = SPACE_B))

        val sender = FakeSender(account)
        layer.writes.attach(sender)
        runCurrent()

        assertEquals(
            listOf(SPACE_A, SPACE_B),
            sender.sent.map { it.space },
        )
        assertTrue(sender.sent.all { it.method == HttpMethod.Put && it.path == "/api/items/i1/personal" })
        assertTrue(sender.sent.all { it.body == VALUES })
        assertTrue(layer.queued().writes.isEmpty())
    }

    @Test fun `a personal write of the personal tenant is not shown in a space and a space's is not shown there`() =
        runTest {
            val layer = layer()
            readEverywhere(layer)
            offline(layer)

            layer.write(PERSONAL.copy(space = null))

            SCOPES.forEach { space ->
                val item = properties(layer.read(QUEUE_SESSION, ITEM.copy(space = space)) { UNANSWERED }, "i1")
                assertEquals(if (space == null) "2" else "9", item.getValue("manualOrder").toString(), "$space")
            }
        }

    /**
     * The space's server for a viewer of the event series `s1` and the task series `s2`, whose stored occurrence is
     * `row-1`: it keeps the member's own values, and refuses to store an occurrence, a write of the space.
     */
    private class ViewerServer {
        val changes = mutableListOf<String>()
        private val own = mutableMapOf<String, JsonObject>()
        private val shared = mapOf(
            "s1" to """"date":"2026-11-02","recurrence":{"preset":"daily"}""",
            "row-1" to """"date":"2026-11-23","status":"notDone","seriesId":"s2","occurrenceDate":"2026-11-23"""",
        )

        private fun item(id: String): String {
            val values = own[id].orEmpty().entries.joinToString("") { (key, value) -> ""","$key":$value""" }
            val database = if (id == "s1") "db-event" else "db-task"
            return """{"id":"$id","databaseId":"$database","version":"v1","properties":{"name":"Water",""" +
                """${shared.getValue(id)}$values}}"""
        }

        fun answer(method: HttpMethod, path: String, body: String): Pair<HttpStatusCode, String> {
            val inSpace = path.removePrefix("/api/spaces/$SPACE_A")
            val id = inSpace.removePrefix("/api/items/").substringBefore('/')
            if (method != HttpMethod.Get && !path.endsWith("/query")) changes += "${method.value} $inSpace"
            return when {
                path == "/api/spaces" -> HttpStatusCode.OK to VIEWER_SPACES
                inSpace == "/api/schema" -> HttpStatusCode.OK to VIEWER_SCHEMA
                inSpace == "/api/databases" -> HttpStatusCode.OK to VIEWER_DATABASES
                inSpace.endsWith("/query") -> HttpStatusCode.OK to """{"items":[${item("row-1")}],"nextCursor":null}"""
                inSpace.endsWith("/personal") -> {
                    val values = Json.parseToJsonElement(body).jsonObject.getValue("values").jsonObject
                    own[id] = JsonObject(own[id].orEmpty() + values)
                    HttpStatusCode.OK to item(id)
                }
                method == HttpMethod.Get && id in shared -> HttpStatusCode.OK to item(id)
                else -> HttpStatusCode.Forbidden to """{"error":{"code":"space_read_only","message":"Read-only"}}"""
            }
        }
    }

    private fun TestScope.viewerApi(server: ViewerServer, layer: OfflineLayer): AuthenticatedApi {
        val config = MockEngineConfig()
        // The engine answers on the test's own dispatcher, so the replay runs in the test's time.
        config.dispatcher = StandardTestDispatcher(testScheduler)
        config.addHandler { request ->
            val body = request.body.toByteArray().decodeToString()
            val (status, answer) = server.answer(request.method, request.url.encodedPath, body)
            respond(answer, status, headersOf(HttpHeaders.ContentType, "application/json"))
        }
        val storage = InMemorySessionStorage().apply { save(QUEUE_SESSION) }
        return AuthenticatedApi(ApiClient(MockEngine(config)), storage, offline = layer) {}
    }

    @Test fun `a viewer's own values of an occurrence that is not stored reach its series and stay shown`() = runTest {
        val cases = listOf<Triple<ItemKind, ItemChange, (WorkItem) -> Boolean>>(
            Triple(ItemKind.EVENT, ItemChange.Response(DECLINED)) { it.response == DECLINED },
            Triple(ItemKind.EVENT, ItemChange.Alert(5)) { it.alertMinutes == 5 },
            Triple(ItemKind.EVENT, ItemChange.Travel(30)) { it.travelMinutes == 30 },
            Triple(ItemKind.EVENT, ItemChange.PrivateNote("Mine")) { it.privateNote == "Mine" },
            Triple(ItemKind.EVENT, ItemChange.InMyDay(false)) { it.timelineVisibility == TimelineVisibility.HIDDEN },
            Triple(ItemKind.TASK, ItemChange.InMyDay(true)) { it.timelineVisibility == TimelineVisibility.SHOWN },
            Triple(ItemKind.TASK, ItemChange.Reminder(TaskReminder.ALARM)) { it.reminder == TaskReminder.ALARM },
        )
        cases.forEach { (kind, change, holds) ->
            val server = ViewerServer()
            val layer = layer()
            val items = WorkData(viewerApi(server, layer).inSpace(SPACE_A)).details
            val (series, target) = if (kind == ItemKind.EVENT) "s1" to "s1" else "s2" to "row-1"
            val occurrence = "$series@2026-11-24"
            val before = assertIs<RepositoryResult.Content<WorkItem>>(items.load(kind, occurrence)).value
            assertEquals(false, holds(before), "$change")

            val written = assertIs<RepositoryResult.Content<WorkItem>>(items.update(before, change), "$change").value
            assertEquals(occurrence to true, written.id to holds(written), "$change")
            runCurrent()

            assertEquals(listOf("PUT /api/items/$target/personal"), server.changes, "$change")
            assertEquals(emptyList(), layer.queued().writes, "$change")
            assertEquals(emptyList(), layer.queued().failures, "$change")
            layer.frameArrived()
            val after = assertIs<RepositoryResult.Content<WorkItem>>(items.load(kind, occurrence), "$change").value
            assertEquals(occurrence to true, after.id to holds(after), "$change")
        }
    }
}
