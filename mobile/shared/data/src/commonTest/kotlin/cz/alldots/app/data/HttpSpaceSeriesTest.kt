package cz.alldots.app.data

import cz.alldots.app.core.EventResponse
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarRepeat
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.NewCalendarItem
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val WIRE_SPACE = "/api/spaces/$SPACE_A"
private val DAY = CalendarDay(2026, 12, 24)
private val SCHEDULE = CalendarSchedule(DAY, null, ClockTime(600), ClockTime(660))

private fun property(key: String, type: String, personal: Boolean) =
    """{"id":"p-$key","key":"$key","type":"$type","name":"$key","owner":"user","filterable":false,""" +
        """"personal":$personal,"config":{}}"""

/** A space's schema: the personal properties its seed declares for events and tasks. */
private val SCHEMA = """{
  "tenant":{"timezone":"UTC","today":"2026-12-24"},
  "databases":[
    {"databaseId":"db-event","key":"events","name":"Events","properties":[
      ${property("name", "title", false)},
      ${property("alertMinutes", "number", true)},
      ${property("travelMinutes", "number", true)},
      ${property("response", "select", true)},
      ${property("privateNote", "longText", true)},
      ${property("timelineVisibility", "select", true)}
    ]},
    {"databaseId":"db-task","key":"tasks","name":"Tasks","properties":[
      ${property("name", "title", false)},
      ${property("notifications", "checkbox", true)},
      ${property("alarm", "checkbox", true)},
      ${property("timelineVisibility", "select", true)}
    ]}
  ]
}"""

private const val STORED =
    """{"id":"stored","databaseId":"db-task","version":"9","properties":{"name":"Water","date":"2026-12-24"}}"""

/** The stored occurrence the unstored ones of the task series `s2` are read from. */
private const val TASK_ROW = """{"id":"row-1","databaseId":"db-task","version":"2","properties":{"name":"Water",""" +
    """"date":"2026-12-23","status":"notDone","seriesId":"s2","occurrenceDate":"2026-12-23"}}"""

private data class SeriesRequest(val method: String, val path: String, val body: JsonObject?)

private fun entry(
    kind: CalendarEntryKind,
    id: String = "i1",
    seriesId: String? = null,
    virtual: Boolean = false,
) = CalendarEntry(
    id = id,
    kind = kind,
    title = "Item",
    calendarId = "cal-s",
    date = DAY,
    endDate = null,
    timeFrom = ClockTime(600),
    timeTo = ClockTime(660),
    effectiveTo = ClockTime(660),
    allDay = false,
    status = if (kind == CalendarEntryKind.TASK) CalendarEntry.STATUS_OPEN else null,
    place = null,
    readOnly = virtual,
    version = "4".takeUnless { virtual },
    seriesId = seriesId,
    occurrenceDate = DAY.takeIf { seriesId != null },
    tenant = Tenant.Space(SPACE_A),
)

class HttpSpaceSeriesTest {
    private fun recorder() = Recorder { request ->
        val path = request.url.encodedPath.removePrefix(WIRE_SPACE)
        when {
            path == "/api/schema" -> json(SCHEMA)
            path == "/api/databases" -> json("""{"databases":[{"id":"db-task","key":"tasks","name":"Tasks"}]}""")
            path == "/api/databases/db-task/query" -> json("""{"items":[$TASK_ROW],"nextCursor":null}""")
            path == "/api/events/series/s1/split" ->
                json("""{"id":"split","version":"5","properties":{"date":"2026-12-24"}}""")
            else -> json(STORED)
        }
    }

    private fun Recorder.sent(): List<SeriesRequest> = requests.indices
        .filter { requests[it].url.encodedPath != "$WIRE_SPACE/api/schema" }
        .map { index ->
            val body = if (bodies[index].isEmpty()) null else bodyJson(index)
            SeriesRequest(requests[index].method.value, requests[index].url.encodedPath, body)
        }

    /** The requests of [sent] that change something: neither a read nor a query. */
    private fun Recorder.changes() = sent().filterNot { it.method == "GET" || it.path.endsWith("/query") }

    private fun calendarIn(recorder: Recorder) =
        HttpCalendarRepository(recorder.api.inSpace(SPACE_A), CalendarChanges())

    private fun itemsIn(recorder: Recorder, viewer: Boolean = false): HttpItemRepository {
        val api = recorder.api.inSpace(SPACE_A)
        return HttpItemRepository(ItemsApi(api), ItemWrites(api), onlyReads = { viewer }) { "2026-12-24" }
    }

    private fun newItem(kind: CalendarEntryKind, repeat: CalendarRepeat = CalendarRepeat.NEVER) = NewCalendarItem(
        kind = kind,
        title = "Review",
        schedule = SCHEDULE,
        place = null,
        calendarId = "cal-s".takeIf { kind == CalendarEntryKind.EVENT },
        alertMinutes = 15.takeIf { kind == CalendarEntryKind.EVENT },
        travelMinutes = 30.takeIf { kind == CalendarEntryKind.EVENT },
        repeat = repeat,
        submissionKey = "key-1",
        tenant = Tenant.Space(SPACE_A),
    )

    @Test fun `an event created in a space's calendar is the space's and its own alert and travel are its member's`() =
        runTest {
            val recorder = recorder()

            val created = calendarIn(recorder).create(newItem(CalendarEntryKind.EVENT))

            assertEquals(RepositoryResult.Content("stored"), created)
            val writes = recorder.sent()
            assertEquals(listOf("POST", "PUT"), writes.map { it.method })
            assertEquals("$WIRE_SPACE/api/databases/db-event/items", writes[0].path)
            val properties = writes[0].body?.get("properties") as JsonObject
            assertTrue("alertMinutes" !in properties && "travelMinutes" !in properties, "$properties")
            assertEquals(
                """[{"propertyKey":"calendar","targetItemIds":["cal-s"]}]""",
                writes[0].body?.get("relations").toString(),
            )
            assertEquals("$WIRE_SPACE/api/items/stored/personal", writes[1].path)
            assertEquals(
                JsonObject(mapOf("alertMinutes" to JsonPrimitive(15), "travelMinutes" to JsonPrimitive(30))),
                writes[1].body?.get("values"),
            )
            assertTrue(writes.all { it.path.startsWith("$WIRE_SPACE/api/") })
            val key = recorder.requests.first { it.method == HttpMethod.Post }.headers["Idempotency-Key"]
            assertEquals("key-1", key)
        }

    @Test fun `a repeating task created in a space is the space's and its recurrence is set in the space`() = runTest {
        val recorder = recorder()

        val created = calendarIn(recorder).create(newItem(CalendarEntryKind.TASK, CalendarRepeat.WEEKLY))

        assertEquals(RepositoryResult.Content("stored"), created)
        val sent = recorder.sent()
        assertEquals(
            listOf("POST $WIRE_SPACE/api/databases/db-task/items", "PUT $WIRE_SPACE/api/tasks/stored/recurrence"),
            sent.map { "${it.method} ${it.path}" },
        )
        assertEquals(JsonObject(mapOf("preset" to JsonPrimitive("weekly"))), sent[1].body)
    }

    @Test fun `an event whose own values the space refuses fails the create`() = runTest {
        val recorder = Recorder { request ->
            when {
                request.url.encodedPath.removePrefix(WIRE_SPACE) == "/api/schema" -> json(SCHEMA)
                request.method == HttpMethod.Put -> json("{}", HttpStatusCode.Forbidden)
                else -> json(STORED)
            }
        }

        val created = calendarIn(recorder).create(newItem(CalendarEntryKind.EVENT))

        assertIs<RepositoryResult.Failure>(created)
        assertEquals(
            listOf("POST $WIRE_SPACE/api/databases/db-event/items", "PUT $WIRE_SPACE/api/items/stored/personal"),
            recorder.sent().map { "${it.method} ${it.path}" },
        )
    }

    @Test fun `an event created in the personal tenant keeps its alert and travel in the one create`() = runTest {
        val recorder = Recorder { request ->
            if (request.url.encodedPath == "/api/schema") json(SCHEMA) else json(STORED)
        }

        HttpCalendarRepository(recorder.api, CalendarChanges())
            .create(newItem(CalendarEntryKind.EVENT).copy(tenant = Tenant.Personal))

        val writes = recorder.requests.filter { it.method != HttpMethod.Get }
        assertEquals(listOf("/api/databases/db-event/items"), writes.map { it.url.encodedPath })
        val properties = recorder.bodyJson(recorder.requests.indexOf(writes.single()))["properties"] as JsonObject
        assertEquals(JsonPrimitive(15), properties["alertMinutes"])
        assertEquals(JsonPrimitive(30), properties["travelMinutes"])
    }

    @Test fun `each series and day feature of a space's item is sent to the space's path`() = runTest {
        val task = entry(CalendarEntryKind.TASK, id = "t1")
        val event = entry(CalendarEntryKind.EVENT, id = "e1")
        val repeating = entry(CalendarEntryKind.EVENT, id = "e2", seriesId = "s1")
        val virtualTask = entry(CalendarEntryKind.TASK, id = "s2@2026-12-24", seriesId = "s2", virtual = true)
        val trace = entry(CalendarEntryKind.TRACE, id = "tr").copy(sourceTaskId = "t1")
        val cases: List<Pair<String, suspend (HttpCalendarRepository) -> Any>> = listOf(
            "POST $WIRE_SPACE/api/calendar/items/t1/duplicate" to { it.duplicate(task, SCHEDULE) },
            "POST $WIRE_SPACE/api/events/series/s1/end" to { it.deleteFollowing(repeating) },
            "POST $WIRE_SPACE/api/events/series/s1/split" to { it.rescheduleFollowing(repeating, SCHEDULE) },
            "PUT $WIRE_SPACE/api/tasks/t1/day-time/$DAY" to { it.setTraceDayTime(trace, SCHEDULE) },
            "PUT $WIRE_SPACE/api/tasks/t1/host-events/e1" to { it.putTaskInEvent(task, event) },
            "PUT $WIRE_SPACE/api/tasks/t1/completed-in-event/e1" to { it.completeTaskInEvent(task, event) },
            "PUT $WIRE_SPACE/api/tasks/t1/completed-in-event/e1" to { it.skipTaskInEvent(task, event) },
            "DELETE $WIRE_SPACE/api/tasks/t1/host-events" to { it.pullTaskOutOfEvents(task, SCHEDULE) },
            "POST $WIRE_SPACE/api/tasks/series/s2/occurrences/$DAY" to { it.skipTask(virtualTask) },
        )
        cases.forEach { (expected, call) ->
            val recorder = recorder()

            val answer = call(calendarIn(recorder))

            assertTrue(answer is RepositoryResult.Content<*>, "$expected: $answer")
            val sent = recorder.sent().map { "${it.method} ${it.path}" }
            assertTrue(expected in sent, "$expected not in $sent")
            assertTrue(sent.all { it.substringAfter(' ').startsWith("$WIRE_SPACE/api/") }, "$sent")
        }
    }

    @Test fun `an event series edit of a space's occurrence carries no personal key`() = runTest {
        val recorder = recorder()

        val answer = calendarIn(recorder).rescheduleFollowing(
            entry(CalendarEntryKind.EVENT, id = "e2", seriesId = "s1"),
            SCHEDULE,
        )

        assertEquals(RepositoryResult.Content("split"), answer)
        val bodies = recorder.sent().mapNotNull { it.body }
        val keys = bodies.flatMap { body -> (body["properties"] as? JsonObject)?.keys.orEmpty() + body.keys }
        val personal = setOf("alertMinutes", "travelMinutes", "response", "privateNote", "notifications", "alarm")
        assertTrue(keys.none { it in personal }, "$keys")
        assertEquals(listOf("POST", "PATCH"), recorder.sent().map { it.method })
    }

    @Test fun `a series of events of a space is edited split and ended on the space's path`() = runTest {
        val recorder = recorder()
        val occurrence = WorkItem(
            kind = ItemKind.EVENT,
            id = "s1@2026-12-24",
            version = "1",
            title = "Standup",
            schedule = Schedule("2026-12-24", null, null),
            series = SeriesPlace("s1", "2026-12-24"),
        )

        val answer = itemsIn(recorder).updateFollowing(occurrence, ItemChange.Place("Berlin"))

        assertIs<RepositoryResult.Content<WorkItem>>(answer)
        val split = recorder.sent().first()
        assertEquals("POST $WIRE_SPACE/api/events/series/s1/split", "${split.method} ${split.path}")
        assertEquals(JsonObject(mapOf("from" to JsonPrimitive("2026-12-24"))), split.body)
        val patch = recorder.sent().first { it.method == "PATCH" }
        assertEquals("$WIRE_SPACE/api/items/split", patch.path)
        assertEquals(JsonObject(mapOf("place" to JsonPrimitive("Berlin"))), patch.body?.get("properties"))
        assertTrue(recorder.sent().all { it.path.startsWith("$WIRE_SPACE/api/") })
    }

    @Test fun `the repeat and the skip of a space's task are sent to the space's path`() = runTest {
        val task = WorkItem(ItemKind.TASK, "t1", "3", "Water", Schedule("2026-12-24", null, null))
        val cases = listOf(
            ItemChange.Repeat(TaskRepeat.DAILY) to SeriesRequest(
                "PUT",
                "$WIRE_SPACE/api/tasks/t1/recurrence",
                JsonObject(mapOf("preset" to JsonPrimitive("daily"))),
            ),
            ItemChange.Repeat(TaskRepeat.NONE) to SeriesRequest("DELETE", "$WIRE_SPACE/api/tasks/t1/recurrence", null),
            ItemChange.SkipOccurrence to SeriesRequest("POST", "$WIRE_SPACE/api/tasks/t1/recurrence/skip", null),
        )
        cases.forEach { (change, expected) ->
            val recorder = recorder()

            assertIs<RepositoryResult.Content<WorkItem>>(itemsIn(recorder).update(task, change), "$change")

            assertEquals(expected, recorder.sent().first(), "$change")
        }
    }

    @Test fun `a reminder change of a space's repeating task goes only to the member's own values`() = runTest {
        val recorder = recorder()
        val occurrence = WorkItem(
            ItemKind.TASK,
            "s2@2026-12-24",
            "1",
            "Water",
            Schedule("2026-12-24", null, null),
            series = SeriesPlace("s2", "2026-12-24"),
        )

        val answer = itemsIn(recorder).update(occurrence, ItemChange.Reminder(TaskReminder.ALARM))

        assertIs<RepositoryResult.Content<WorkItem>>(answer)
        val writes = recorder.sent().filter { it.method != "GET" }
        assertEquals(
            listOf(
                SeriesRequest("POST", "$WIRE_SPACE/api/tasks/series/s2/occurrences/2026-12-24", null),
                SeriesRequest(
                    "PUT",
                    "$WIRE_SPACE/api/items/stored/personal",
                    JsonObject(
                        mapOf(
                            "values" to JsonObject(
                                mapOf("notifications" to JsonPrimitive(true), "alarm" to JsonPrimitive(true)),
                            ),
                        ),
                    ),
                ),
            ),
            writes,
        )
    }

    /** An occurrence of [series] on [DAY]; [id] is its own id once it is stored. */
    private fun occurrenceOf(kind: ItemKind, series: String, id: String = "$series@$DAY") = WorkItem(
        kind,
        id,
        "1",
        "Water",
        Schedule("$DAY", null, null),
        series = SeriesPlace(series, "$DAY"),
    )

    private fun ownValues(id: String, vararg values: Pair<String, JsonPrimitive>) = SeriesRequest(
        "PUT",
        "$WIRE_SPACE/api/items/$id/personal",
        JsonObject(mapOf("values" to JsonObject(mapOf(*values)))),
    )

    /** Each change of a member's own values: its kind of item and the values it writes. */
    private val ownChanges: List<Triple<ItemKind, ItemChange, Array<Pair<String, JsonPrimitive>>>> = listOf(
        Triple(
            ItemKind.EVENT,
            ItemChange.Response(EventResponse.DECLINED),
            arrayOf("response" to JsonPrimitive("declined")),
        ),
        Triple(ItemKind.EVENT, ItemChange.Alert(5), arrayOf("alertMinutes" to JsonPrimitive(5))),
        Triple(ItemKind.EVENT, ItemChange.Travel(30), arrayOf("travelMinutes" to JsonPrimitive(30))),
        Triple(ItemKind.EVENT, ItemChange.PrivateNote("Mine"), arrayOf("privateNote" to JsonPrimitive("Mine"))),
        Triple(ItemKind.EVENT, ItemChange.InMyDay(false), arrayOf("timelineVisibility" to JsonPrimitive("hidden"))),
        Triple(ItemKind.TASK, ItemChange.InMyDay(true), arrayOf("timelineVisibility" to JsonPrimitive("shown"))),
        Triple(
            ItemKind.TASK,
            ItemChange.Reminder(TaskReminder.ALARM),
            arrayOf("notifications" to JsonPrimitive(true), "alarm" to JsonPrimitive(true)),
        ),
    )

    @Test fun `a viewer's own value of an occurrence that is not stored goes to the item of its series`() = runTest {
        ownChanges.forEach { (kind, change, values) ->
            val recorder = recorder()
            val series = if (kind == ItemKind.EVENT) "s1" else "s2"

            val answer = itemsIn(recorder, viewer = true).update(occurrenceOf(kind, series), change)

            val shown = assertIs<RepositoryResult.Content<WorkItem>>(answer, "$change").value
            assertEquals("$series@$DAY", shown.id, "$change")
            val target = if (kind == ItemKind.EVENT) "s1" else "row-1"
            assertEquals(listOf(ownValues(target, *values)), recorder.changes(), "$change")
        }
    }

    @Test fun `an editor's own value of an occurrence stores it first and one of a stored occurrence is its own`() =
        runTest {
            ownChanges.forEach { (kind, change, values) ->
                val (family, series) = if (kind == ItemKind.EVENT) "events" to "s1" else "tasks" to "s2"
                val storing =
                    SeriesRequest("POST", "$WIRE_SPACE/api/$family/series/$series/occurrences/$DAY", null)
                val editor = recorder()
                itemsIn(editor).update(occurrenceOf(kind, series), change)
                assertEquals(listOf(storing, ownValues("stored", *values)), editor.changes(), "$change")

                listOf(true, false).forEach { viewer ->
                    val recorder = recorder()
                    itemsIn(recorder, viewer).update(occurrenceOf(kind, series, id = "stored"), change)
                    assertEquals(listOf(ownValues("stored", *values)), recorder.changes(), "$change viewer=$viewer")
                }
            }
        }

    @Test fun `the habit of a series is sent to the space`() = runTest {
        val recorder = recorder()
        val habits = HttpHabitsRepository(recorder.api.inSpace(SPACE_A))

        habits.setTracked("s1", true)
        habits.setTracked("s1", false)

        val path = "/api/spaces/$SPACE_A/api/tasks/series/s1/habit"
        assertEquals(
            listOf("PUT $path", "DELETE $path"),
            recorder.requests.map { "${it.method.value} ${it.url.encodedPath}" },
        )
    }
}
