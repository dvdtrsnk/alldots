package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarRepeat
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.EventTaskState
import cz.alldots.app.domain.NewCalendarItem
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.TraceOutcome
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.coroutines.CoroutineContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val SERVER = "https://s.example"
private val DAY = CalendarDay(2026, 10, 16)
private const val SCHEMA =
    """{"databases":[{"databaseId":"db-cal","key":"calendars"},{"databaseId":"db-ev","key":"events"},""" +
        """{"databaseId":"db-task","key":"tasks"},{"databaseId":"db-inv","key":"invitations"}]}"""
private const val TIMELINE =
    """{"timezone":"Europe/Prague","today":"2026-10-16","now":{"date":"2026-10-16","time":"13:24"},""" +
        """"from":"2026-10-12","to":"2026-10-18","items":[""" +
        """{"kind":"holiday","id":"holiday:cz:2026-10-16","title":"Holiday","date":"2026-10-16","allDay":true,""" +
        """"calendarId":"cal-h"},""" +
        """{"kind":"event","id":"ev1","title":"Meeting","date":"2026-10-16","endDate":null,"timeFrom":"10:00",""" +
        """"timeTo":"11:30","effectiveTo":"11:30","hasEnd":true,"allDay":false,"calendarId":"cal-w","status":null,""" +
        """"place":"Office","alertMinutes":15,"travelMinutes":30,"notifications":false,"alarm":true,""" +
        """"readOnly":false,""" +
        """"updatedAt":"2026-10-16T08:00:00.000Z","version":"11",""" +
        """"attendance":"tentative",""" +
        """"tasks":[{"taskId":"t9","title":"Agenda","state":{"kind":"doneElsewhere","eventName":"Review"}},""" +
        """{"taskId":"t8","title":"Slides","state":{"kind":"open"}}],"counts":{"open":1,"total":2}},""" +
        """{"kind":"event","id":"series1@2026-10-16","title":"Standup","date":"2026-10-16","endDate":null,""" +
        """"timeFrom":"09:00","timeTo":"09:30","effectiveTo":"09:30","allDay":false,"calendarId":"cal-w",""" +
        """"readOnly":true,"version":"12","seriesId":"series1","occurrenceDate":"2026-10-16",""" +
        """"overridden":false},""" +
        """{"kind":"task","id":"t1","title":"Invoice","date":"2026-10-16","timeFrom":"14:00","timeTo":null,""" +
        """"effectiveTo":"14:00","allDay":false,"calendarId":"cal-t","status":"notDone","notifications":true,""" +
        """"alarm":true,""" +
        """"readOnly":false,""" +
        """"version":"13","carriedFrom":"2026-10-14","hostEvent":{"id":"ev1","title":"Meeting"}},""" +
        """{"kind":"trace","id":"trace:t1:2026-10-14","taskId":"t1","day":"2026-10-14","firstDay":"2026-10-14",""" +
        """"sinceTime":{"from":"15:00","to":null},"outcome":{"kind":"movedToEvent","id":"ev1",""" +
        """"title":"Meeting"},"readOnly":true},""" +
        """{"kind":"sleep","id":"sleep:2026-10-15","night":"2026-10-15","planId":"p1","bedTime":"23:00",""" +
        """"wakeTime":"06:45",""" +
        """"alarm":true,"changed":true,"bedAt":"x","wakeAt":"y","prepReminderAt":"2026-10-15T22:30:00+02:00"},""" +
        """{"kind":"birthday","id":"birthday:p1:2026","title":"Jana","date":"2026-10-16","allDay":true,""" +
        """"calendarId":null},""" +
        """{"kind":"mystery","id":"m1"},{"kind":"event","id":"bad","title":"Bad","date":"nonsense"}]}"""
private const val CALENDARS =
    """{"items":[{"id":"cal-w","version":"1","properties":{"name":"Work","color":"#007AFF","notify":true,""" +
        """"hidden":false,"isDefault":false,"kind":"own"}},{"id":"cal-h","version":"2",""" +
        """"properties":{"name":"Holidays",""" +
        """"color":"#34C759","hidden":true,"kind":"subscription"}},{"id":"cal-x","version":"3",""" +
        """"properties":{"color":"#000000"}}]}"""

@OptIn(ExperimentalCoroutinesApi::class)
class HttpCalendarRepositoryTest {
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()
    private val changes = CalendarChanges()

    /** The engine answers on the test's scheduler, so the parallel reads of a window are recorded one after another. */
    private fun TestScope.repository(
        handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData,
    ): HttpCalendarRepository {
        val storage = InMemorySessionStorage().apply { save(StoredSession(SERVER, "tok")) }
        val config = MockEngineConfig().apply {
            dispatcher = StandardTestDispatcher(testScheduler)
            addHandler { request ->
                requests += request
                bodies += request.body.toByteArray().decodeToString()
                handler(request)
            }
        }
        return HttpCalendarRepository(AuthenticatedApi(ApiClient(MockEngine(config)), storage) {}, changes)
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    private fun HttpRequestData.path() = url.encodedPath

    private fun MockRequestHandleScope.reads(request: HttpRequestData): HttpResponseData = when (request.path()) {
        "/api/schema" -> json(SCHEMA)
        "/api/calendar/timeline" -> json(TIMELINE)
        "/api/databases/db-cal/query" -> json(CALENDARS)
        "/api/badge-counts" -> json("""{"pendingApprovals":0,"pendingInvites":3,"openInboxItems":0}""")
        else -> json("""{"id":"new1","updatedAt":"2026-10-16T08:00:00.000Z","version":"5","properties":{}}""")
    }

    private fun sent(index: Int): JsonObject = Json.parseToJsonElement(bodies[index]).jsonObject

    private suspend fun HttpCalendarRepository.loaded(): CalendarWindow =
        assertIs<RepositoryResult.Content<CalendarWindow>>(window(DAY.plusDays(-4), DAY.plusDays(2))).value

    private fun entryOf(
        id: String = "ev1",
        kind: CalendarEntryKind = CalendarEntryKind.EVENT,
        seriesId: String? = null,
        readOnly: Boolean = false,
    ) = CalendarEntry(
        id, kind, "T", null, DAY, null, ClockTime(600), ClockTime(660), ClockTime(660), false, null, null, readOnly,
        "4", seriesId = seriesId, occurrenceDate = DAY,
    )

    @Test fun `a window without a session fails without waiting for the decoding thread`() = runTest {
        val api = AuthenticatedApi(ApiClient(MockEngine { error("no request") }), InMemorySessionStorage()) {}
        val repository = HttpCalendarRepository(api, CalendarChanges(), decoding = NeverRuns)
        assertEquals(RepositoryResult.Failure(FailureKind.UNAUTHORIZED), repository.window(DAY, DAY))
    }

    @Test fun `the window asks for the range and carries the calendars and the badge`() = runTest {
        val window = repository { reads(it) }.loaded()
        val ask = requests.single { it.path() == "/api/calendar/timeline" }
        assertEquals("2026-10-12", ask.url.parameters["from"])
        assertEquals("2026-10-18", ask.url.parameters["to"])
        assertEquals("Bearer tok", ask.headers[HttpHeaders.Authorization])
        assertEquals(3, window.pendingInvitations)
        assertEquals(listOf("cal-w", "cal-h"), window.calendars.map { it.id })
        assertEquals(true, window.calendars[1].hidden)
        assertEquals(cz.alldots.app.domain.CalendarKind.SUBSCRIPTION, window.calendars[1].kind)
        assertEquals(DAY, window.timeline.today)
        assertEquals(13 * 60 + 24, window.timeline.nowMinutes)
    }

    @Test fun `every kind of entry is mapped and unknown or unreadable ones are skipped`() = runTest {
        val entries = repository { reads(it) }.loaded().timeline.entries
        assertEquals(
            listOf("holiday", "event", "event", "task", "trace", "sleep", "birthday"),
            entries.map { it.kind.name.lowercase() },
        )
        val event = entries[1]
        assertEquals("Meeting", event.title)
        assertEquals(ClockTime(630 + 60), event.effectiveTo)
        assertEquals("Office", event.place)
        assertEquals(true, event.tentative)
        assertEquals(listOf(EventTaskState.DONE_ELSEWHERE, EventTaskState.OPEN), event.tasks.map { it.state })
        assertEquals("Review", event.tasks[0].note)
        assertEquals(listOf(15, 30), listOf(event.alertMinutes, event.travelMinutes))
        assertEquals(true, entries[2].isVirtualOccurrence)
        val occurrence = entries[2]
        assertEquals(
            listOf(null, null, false),
            listOf(occurrence.alertMinutes, occurrence.travelMinutes, occurrence.notifications),
        )
        val task = entries[3]
        assertEquals(true, task.notifications)
        assertEquals(true, task.alarm)
        assertEquals(false, event.alarm, "Only a task rings as an alarm")
        assertEquals(DAY.plusDays(-2), task.carriedFrom)
        assertEquals("Meeting", task.hostEventTitle)
        assertNull(task.timeTo)
    }

    @Test fun `a trace takes the title of its task and a sleep night carries its times`() = runTest {
        val entries = repository { reads(it) }.loaded().timeline.entries
        val trace = entries.single { it.kind == CalendarEntryKind.TRACE }
        assertEquals("Invoice", trace.title)
        assertEquals(TraceOutcome.MOVED_TO_EVENT, trace.trace)
        assertEquals("Meeting", trace.traceNote)
        assertEquals(ClockTime(15 * 60), trace.timeFrom)
        assertEquals("t1", trace.sourceTaskId)
        assertEquals(false, trace.readOnly)
        val sleep = entries.single { it.kind == CalendarEntryKind.SLEEP }.sleep
        assertEquals(ClockTime(23 * 60), sleep?.bedTime)
        assertEquals(true, sleep?.alarm)
        assertEquals(true, sleep?.changed)
        assertEquals("2026-10-15T22:30:00+02:00", sleep?.prepReminderAt)
    }

    @Test fun `a trace of a task given up on a day carries that day`() = runTest {
        val givenUp = TIMELINE.replace(
            """"outcome":{"kind":"movedToEvent","id":"ev1","title":"Meeting"}""",
            """"outcome":{"kind":"wontDoOn","date":"2026-10-14"}""",
        )
        val entries = repository { request ->
            if (request.path() == "/api/calendar/timeline") json(givenUp) else reads(request)
        }.loaded().timeline.entries
        val trace = entries.single { it.kind == CalendarEntryKind.TRACE }
        assertEquals(TraceOutcome.WONT_DO_ON, trace.trace)
        assertEquals("2026-10-14", trace.traceNote)
    }

    @Test fun `a failing timeline calendars or badge fails the window`() = runTest {
        val onTimeline = repository { request ->
            if (request.path() == "/api/calendar/timeline") json("{}", HttpStatusCode.BadGateway) else reads(request)
        }
        assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(onTimeline.window(DAY, DAY)).kind)
        val onCalendars = repository { request ->
            if (request.path() == "/api/databases/db-cal/query") json("{}", HttpStatusCode.NotFound) else reads(request)
        }
        assertEquals(FailureKind.NOT_FOUND, assertIs<RepositoryResult.Failure>(onCalendars.window(DAY, DAY)).kind)
        val onBadge =
            repository { if (it.path() == "/api/badge-counts") json("{}", HttpStatusCode.Forbidden) else reads(it) }
        assertEquals(FailureKind.UNAUTHORIZED, assertIs<RepositoryResult.Failure>(onBadge.window(DAY, DAY)).kind)
    }

    @Test fun `an unreadable timeline is invalid data and a tenant without calendars is not found`() = runTest {
        val garbled = repository { request ->
            if (request.path() == "/api/calendar/timeline") json("""{"nope":1}""") else reads(request)
        }
        assertEquals(FailureKind.INVALID_DATA, assertIs<RepositoryResult.Failure>(garbled.window(DAY, DAY)).kind)
        val badTimeline = TIMELINE.replace("\"today\":\"2026-10-16\"", "\"today\":\"x\"")
        val badToday = repository { request ->
            if (request.path() == "/api/calendar/timeline") json(badTimeline) else reads(request)
        }
        assertEquals(FailureKind.INVALID_DATA, assertIs<RepositoryResult.Failure>(badToday.window(DAY, DAY)).kind)
        val noCalendars = repository { request ->
            if (request.path() == "/api/schema") json("""{"databases":[]}""") else reads(request)
        }
        assertEquals(FailureKind.NOT_FOUND, assertIs<RepositoryResult.Failure>(noCalendars.window(DAY, DAY)).kind)
    }

    @Test fun `a move patches the schedule against the version of the timeline`() = runTest {
        val schedule = CalendarSchedule(DAY.plusDays(1), null, ClockTime(14 * 60), ClockTime(15 * 60))
        val result = repository { reads(it) }.reschedule(entryOf(), schedule)
        assertEquals(RepositoryResult.Content(Unit), result)
        val patch = requests.single()
        assertEquals(HttpMethod.Patch, patch.method)
        assertEquals("/api/items/ev1", patch.path())
        val body = sent(0)
        assertEquals("4", body["ifVersion"]?.jsonPrimitive?.content)
        val properties = body["properties"]!!.jsonObject
        assertEquals("2026-10-17", properties["date"]?.jsonPrimitive?.content)
        assertEquals("14:00", properties["timeFrom"]?.jsonPrimitive?.content)
        assertEquals("15:00", properties["timeTo"]?.jsonPrimitive?.content)
        assertEquals(JsonNull, properties["endDate"])
        assertEquals(1, changes.revision.value)
    }

    @Test fun `skipping a task writes its status as wontDo with its version`() = runTest {
        val repo = repository { reads(it) }
        val task = repo.loaded().timeline.entries.single { it.id == "t1" && it.kind == CalendarEntryKind.TASK }

        repo.skipTask(task)

        val patch = requests.indices.last { requests[it].method == HttpMethod.Patch }
        assertEquals("/api/items/t1", requests[patch].path())
        assertEquals("wontDo", sent(patch)["properties"]?.jsonObject?.get("status")?.jsonPrimitive?.content)
        assertEquals("13", sent(patch)["ifVersion"]?.jsonPrimitive?.content)
    }

    @Test fun `the version a timeline entry carries is what its next write sends`() = runTest {
        val repo = repository { reads(it) }
        val entries = repo.loaded().timeline.entries
        val event = entries.single { it.id == "ev1" }
        assertEquals("11", event.version)
        val task = entries.single { it.id == "t1" && it.kind == CalendarEntryKind.TASK }

        repo.reschedule(event, event.schedule)
        repo.setTaskDone(task, true)

        val patches = requests.indices.filter { requests[it].method == HttpMethod.Patch }
        assertEquals(listOf("/api/items/ev1", "/api/items/t1"), patches.map { requests[it].path() })
        assertEquals(listOf("11", "13"), patches.map { sent(it)["ifVersion"]?.jsonPrimitive?.content })
    }

    @Test fun `a task patch never carries an end date and an all day move clears the times`() = runTest {
        val allDay = CalendarSchedule(DAY, null, null, null)
        repository { reads(it) }.reschedule(entryOf(id = "t1", kind = CalendarEntryKind.TASK), allDay)
        val properties = sent(0)["properties"]!!.jsonObject
        assertEquals(JsonNull, properties["timeFrom"])
        assertEquals(JsonNull, properties["timeTo"])
        assertTrue("endDate" !in properties)
    }

    @Test fun `an entry without a version is patched without the check`() = runTest {
        val listed = entryOf(id = "t1", kind = CalendarEntryKind.TASK).copy(version = null)
        repository { reads(it) }.setTaskDone(listed, true)
        assertTrue("ifVersion" !in sent(0))
        assertEquals("done", sent(0)["properties"]!!.jsonObject["status"]?.jsonPrimitive?.content)
    }

    @Test fun `a series occurrence is stored first and the patch goes to the stored item`() = runTest {
        val repo = repository { reads(it) }
        val occurrence = entryOf(id = "series1@2026-10-16", seriesId = "series1", readOnly = true)
        repo.reschedule(occurrence, CalendarSchedule(DAY, null, ClockTime(0), ClockTime(60)))
        assertEquals("/api/events/series/series1/occurrences/2026-10-16", requests[0].path())
        assertEquals(HttpMethod.Post, requests[0].method)
        assertEquals("/api/items/new1", requests[1].path())
        assertEquals("5", sent(1)["ifVersion"]?.jsonPrimitive?.content)
    }

    @Test fun `a task occurrence is stored through the tasks family`() = runTest {
        val occurrence = entryOf(id = "s@2026-10-16", kind = CalendarEntryKind.TASK, seriesId = "s", readOnly = true)
        repository { reads(it) }.setTaskDone(occurrence, true)
        assertEquals("/api/tasks/series/s/occurrences/2026-10-16", requests[0].path())
        assertEquals("done", sent(1)["properties"]!!.jsonObject["status"]?.jsonPrimitive?.content)
    }

    @Test fun `a task is done and open again by its status`() = runTest {
        val repo = repository { reads(it) }
        repo.setTaskDone(entryOf(id = "t1", kind = CalendarEntryKind.TASK), true)
        repo.setTaskDone(entryOf(id = "t1", kind = CalendarEntryKind.TASK), false)
        assertEquals("done", sent(0)["properties"]!!.jsonObject["status"]?.jsonPrimitive?.content)
        assertEquals("notDone", sent(1)["properties"]!!.jsonObject["status"]?.jsonPrimitive?.content)
    }

    @Test fun `a conflict or a missing item comes back as a failure and nothing changes`() = runTest {
        val conflict = repository { json("{}", HttpStatusCode.Conflict) }
        val moved = entryOf().schedule.copy(date = DAY.plusDays(1))
        val failure = assertIs<RepositoryResult.Failure>(conflict.reschedule(entryOf(), moved))
        assertEquals(FailureKind.REJECTED, failure.kind)
        val gone = repository { json("{}", HttpStatusCode.NotFound) }
        assertEquals(FailureKind.NOT_FOUND, assertIs<RepositoryResult.Failure>(gone.delete(entryOf())).kind)
        assertEquals(0, changes.revision.value)
    }

    @Test fun `a task is put into an event through its host events`() = runTest {
        val repo = repository { reads(it) }
        val result = repo.putTaskInEvent(entryOf(id = "t1", kind = CalendarEntryKind.TASK), entryOf(id = "ev1"))
        assertEquals(RepositoryResult.Content(Unit), result)
        assertEquals(HttpMethod.Put, requests.single().method)
        assertEquals("/api/tasks/t1/host-events/ev1", requests.single().path())
        assertEquals(1, changes.revision.value)
    }

    @Test fun `a task goes into an occurrence of a series after it is stored`() = runTest {
        val event = entryOf(id = "series1@2026-10-16", seriesId = "series1", readOnly = true)
        repository { reads(it) }.putTaskInEvent(entryOf(id = "t1", kind = CalendarEntryKind.TASK), event)
        assertEquals("/api/events/series/series1/occurrences/2026-10-16", requests[0].path())
        assertEquals("/api/tasks/t1/host-events/new1", requests[1].path())
    }

    @Test fun `a failing host event write fails the move into the event`() = runTest {
        val repo = repository { request ->
            if (request.method == HttpMethod.Put) json("{}", HttpStatusCode.Conflict) else reads(request)
        }
        val result = repo.putTaskInEvent(entryOf(id = "t1", kind = CalendarEntryKind.TASK), entryOf())
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test fun `a duplicate posts the new schedule and answers the copy`() = runTest {
        val schedule = CalendarSchedule(DAY.plusDays(3), DAY.plusDays(4), ClockTime(600), ClockTime(660))
        val result = repository { reads(it) }.duplicate(entryOf(), schedule)
        assertEquals(RepositoryResult.Content("new1"), result)
        assertEquals("/api/calendar/items/ev1/duplicate", requests.single().path())
        val body = sent(0)
        assertEquals("2026-10-19", body["date"]?.jsonPrimitive?.content)
        assertEquals("2026-10-20", body["endDate"]?.jsonPrimitive?.content)
        assertEquals("10:00", body["timeFrom"]?.jsonPrimitive?.content)
    }

    @Test fun `a duplicate of a task sends no end date`() = runTest {
        repository {
            reads(it)
        }.duplicate(
            entryOf(id = "t1", kind = CalendarEntryKind.TASK),
            CalendarSchedule(DAY, DAY.plusDays(1), null, null),
        )
        assertTrue("endDate" !in sent(0))
    }

    @Test fun `a delete sends the delete of the item`() = runTest {
        val result = repository { reads(it) }.delete(entryOf())
        assertEquals(RepositoryResult.Content(Unit), result)
        assertEquals(HttpMethod.Delete, requests.single().method)
        assertEquals("/api/items/ev1", requests.single().path())
    }

    @Test fun `deleting the later occurrences ends the series from the occurrence's rule day`() = runTest {
        val occurrence = entryOf(id = "series1@2026-10-16", seriesId = "series1", readOnly = true)
            .copy(occurrenceDate = DAY.plusDays(-1))
        val result = repository { reads(it) }.deleteFollowing(occurrence)
        assertEquals(RepositoryResult.Content(Unit), result)
        assertEquals(HttpMethod.Post, requests.single().method)
        assertEquals("/api/events/series/series1/end", requests.single().path())
        assertEquals(Json.parseToJsonElement("""{"from":"2026-10-15"}"""), sent(0))
        assertEquals(1, changes.revision.value)
    }

    @Test fun `moving the later occurrences splits the series and gives the new one the schedule`() = runTest {
        val occurrence = entryOf(id = "series1@2026-10-16", seriesId = "series1", readOnly = true)
        val schedule = CalendarSchedule(DAY.plusDays(2), null, ClockTime(8 * 60), ClockTime(9 * 60))
        val repo = repository { request ->
            if (request.path() == "/api/events/series/series1/split") {
                json("""{"id":"split1","updatedAt":"2026-10-16T08:00:00.000Z","version":"7","properties":{}}""")
            } else {
                reads(request)
            }
        }

        assertEquals(RepositoryResult.Content("split1"), repo.rescheduleFollowing(occurrence, schedule))

        assertEquals(
            listOf(HttpMethod.Post to "/api/events/series/series1/split", HttpMethod.Patch to "/api/items/split1"),
            requests.map { it.method to it.path() },
        )
        assertEquals(Json.parseToJsonElement("""{"from":"2026-10-16","to":"2026-10-18"}"""), sent(0))
        assertEquals("7", sent(1)["ifVersion"]?.jsonPrimitive?.content)
        val properties = sent(1)["properties"]!!.jsonObject
        assertEquals("2026-10-18", properties["date"]?.jsonPrimitive?.content)
        assertEquals("08:00", properties["timeFrom"]?.jsonPrimitive?.content)
        assertEquals("09:00", properties["timeTo"]?.jsonPrimitive?.content)
        assertEquals(1, changes.revision.value)
    }

    @Test fun `a refused split moves nothing and changes nothing`() = runTest {
        val occurrence = entryOf(id = "series1@2026-10-16", seriesId = "series1", readOnly = true)
        val repo = repository { json("{}", HttpStatusCode.Conflict) }
        val result = repo.rescheduleFollowing(occurrence, occurrence.schedule.copy(date = DAY.plusDays(1)))
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind)
        assertEquals(listOf("/api/events/series/series1/split"), requests.map { it.path() })
        assertEquals(0, changes.revision.value)
    }

    @Test fun `the later occurrences of an entry that does not repeat are refused without a request`() = runTest {
        val repo = repository { reads(it) }
        val entries = listOf(
            entryOf(),
            entryOf(id = "s@2026-10-16", kind = CalendarEntryKind.TASK, seriesId = "s", readOnly = true),
            entryOf(id = "series1@2026-10-16", seriesId = "series1").copy(occurrenceDate = null),
        )
        val refused = RepositoryResult.Failure(FailureKind.REJECTED)
        for (entry in entries) {
            val moved = entry.schedule.copy(date = DAY.plusDays(1))
            assertEquals(refused, repo.deleteFollowing(entry), entry.id)
            assertEquals(refused, repo.rescheduleFollowing(entry, moved), entry.id)
        }
        assertTrue(requests.isEmpty())
    }

    @Test fun `a new event in a chosen calendar is one create naming the calendar and its key`() = runTest {
        val draft = NewCalendarItem(
            CalendarEntryKind.EVENT,
            "Lunch",
            CalendarSchedule(DAY, null, ClockTime(720), ClockTime(780)),
            "Cafe",
            "cal-w",
            submissionKey = "key-1",
        )
        val result = repository { reads(it) }.create(draft)
        assertEquals(RepositoryResult.Content("new1"), result)
        val writes = requests.indices.filter { requests[it].method != HttpMethod.Get }
        val create = writes.single()
        assertEquals(HttpMethod.Post, requests[create].method)
        assertEquals("/api/databases/db-ev/items", requests[create].path())
        assertEquals("key-1", requests[create].headers["Idempotency-Key"])
        val properties = sent(create)["properties"]!!.jsonObject
        assertEquals("Lunch", properties["name"]?.jsonPrimitive?.content)
        assertEquals("Cafe", properties["place"]?.jsonPrimitive?.content)
        assertEquals("12:00", properties["timeFrom"]?.jsonPrimitive?.content)
        assertEquals(
            Json.parseToJsonElement("""[{"propertyKey":"calendar","targetItemIds":["cal-w"]}]"""),
            sent(create)["relations"],
        )
        assertTrue(requests.none { it.method == HttpMethod.Put })
        assertEquals(1, changes.revision.value)
    }

    @Test fun `a new event in the default calendar names no calendar`() = runTest {
        val draft =
            NewCalendarItem(EVENT, "Lunch", CalendarSchedule(DAY, null, null, null), null, null, submissionKey = "k")
        assertEquals(RepositoryResult.Content("new1"), repository { reads(it) }.create(draft))
        val create = requests.indexOfFirst { it.path() == "/api/databases/db-ev/items" }
        assertTrue("relations" !in sent(create))
        assertEquals("k", requests[create].headers["Idempotency-Key"])
        assertTrue(requests.none { it.method == HttpMethod.Put })
    }

    @Test fun `a new item of a project names the project in the one create`() = runTest {
        val schedule = CalendarSchedule(DAY, null, null, null)
        listOf(
            Triple(CalendarEntryKind.EVENT, "db-ev", """{"propertyKey":"calendar","targetItemIds":["cal-w"]},"""),
            Triple(CalendarEntryKind.TASK, "db-task", ""),
        ).forEach { (kind, database, calendar) ->
            requests.clear()
            bodies.clear()
            val draft =
                NewCalendarItem(kind, "Lunch", schedule, null, "cal-w", submissionKey = "k", projectId = "house")

            assertEquals(RepositoryResult.Content("new1"), repository { reads(it) }.create(draft))

            val create = requests.indexOfFirst { it.path() == "/api/databases/$database/items" }
            assertEquals(
                Json.parseToJsonElement("""[$calendar{"propertyKey":"project","targetItemIds":["house"]}]"""),
                sent(create)["relations"],
                "$kind",
            )
            assertTrue(requests.none { it.method == HttpMethod.Put }, "$kind")
        }
    }

    @Test fun `a new task sends its chosen assignees and none without a choice`() = runTest {
        val schedule = CalendarSchedule(DAY, null, null, null)
        listOf(null, listOf("eva", "me"), emptyList()).forEach { assignees ->
            requests.clear()
            bodies.clear()
            val draft = NewCalendarItem(
                CalendarEntryKind.TASK, "Pay", schedule, null, null, submissionKey = "k", assignees = assignees,
            )

            assertEquals(RepositoryResult.Content("new1"), repository { reads(it) }.create(draft))

            val create = requests.indexOfFirst { it.path() == "/api/databases/db-task/items" }
            val properties = sent(create).getValue("properties").jsonObject
            assertEquals(assignees, properties["assignees"]?.jsonArray?.map { it.jsonPrimitive.content })
        }
    }

    @Test fun `the entry of an item made on the device names its project without a colour`() {
        fun made(relations: String) = Json.parseToJsonElement(
            """{"id":"i1","version":"v","properties":{"name":"Lunch","date":"$DAY"},"relations":{$relations}}""",
        ).jsonObject

        val named = entryOf(made(""""project":[{"id":"house","title":"House"}]"""), "event")
        val plain = entryOf(made(""), "event")

        assertEquals(Json.parseToJsonElement("""{"id":"house","name":"House"}"""), named["project"])
        assertEquals(null, plain["project"])
        val entry = named.toEntryDto()?.toEntry(emptyMap())
        assertEquals(listOf("house", null), listOf(entry?.projectId, entry?.projectColor))
    }

    @Test fun `each create sends the key of its submission`() = runTest {
        val schedule = CalendarSchedule(DAY, null, null, null)
        val repository = repository { reads(it) }
        for (key in listOf("first", "first", "second")) {
            repository.create(NewCalendarItem(EVENT, "Lunch", schedule, null, "cal-w", submissionKey = key))
        }
        val creates = requests.filter { it.path() == "/api/databases/db-ev/items" }
        assertEquals(listOf("first", "first", "second"), creates.map { it.headers["Idempotency-Key"] })
    }

    @Test fun `a new task goes to the tasks database without a place or a calendar link`() = runTest {
        val draft =
            NewCalendarItem(
                CalendarEntryKind.TASK,
                "Pay",
                CalendarSchedule(DAY, DAY.plusDays(1), null, null),
                "x",
                "cal-w",
                submissionKey = "k",
            )
        repository { reads(it) }.create(draft)
        val create = requests.indexOfFirst { it.path() == "/api/databases/db-task/items" }
        val properties = sent(create)["properties"]!!.jsonObject
        assertEquals("Pay", properties["name"]?.jsonPrimitive?.content)
        assertTrue("place" !in properties)
        assertTrue("endDate" !in properties)
        assertTrue("relations" !in sent(create))
        assertTrue(requests.none { it.method == HttpMethod.Put })
    }

    @Test fun `a new event sends its notes url alert travel time end day and repeat rule`() = runTest {
        val cases = listOf(
            CalendarRepeat.DAILY to """{"kind":"weekdays","days":["mon","tue","wed","thu","fri","sat","sun"]}""",
            CalendarRepeat.WEEKDAYS to """{"kind":"weekdays","days":["mon","tue","wed","thu","fri"]}""",
            CalendarRepeat.WEEKLY to """{"kind":"weekdays","days":["fri"]}""",
            CalendarRepeat.MONTHLY to """{"kind":"monthDates","dates":[${DAY.day}]}""",
        )
        for ((repeat, rule) in cases) {
            requests.clear()
            bodies.clear()
            bodies.clear()
            val draft = NewCalendarItem(
                CalendarEntryKind.EVENT,
                "Trip",
                CalendarSchedule(DAY, DAY.plusDays(2), ClockTime(600), ClockTime(540)),
                null,
                null,
                notes = "Bring the map",
                url = "https://example.com",
                alertMinutes = 25,
                travelMinutes = 45,
                repeat = repeat,
                submissionKey = "k",
            )
            repository { reads(it) }.create(draft)
            val create = requests.indexOfFirst { it.path() == "/api/databases/db-ev/items" }
            val properties = sent(create)["properties"]!!.jsonObject
            assertEquals("Bring the map", properties["description"]?.jsonPrimitive?.content)
            assertEquals("https://example.com", properties["url"]?.jsonPrimitive?.content)
            assertEquals(25, properties["alertMinutes"]?.jsonPrimitive?.int)
            assertEquals(45, properties["travelMinutes"]?.jsonPrimitive?.int)
            assertEquals(DAY.plusDays(2).toString(), properties["endDate"]?.jsonPrimitive?.content)
            assertEquals(Json.parseToJsonElement(rule), properties["recurrence"])
        }
    }

    @Test fun `a repeating event sends its end repeat day and one that does not repeat sends none`() = runTest {
        val cases = listOf(CalendarRepeat.DAILY to DAY.plusDays(5).toString(), CalendarRepeat.NEVER to null)
        for ((repeat, expected) in cases) {
            requests.clear()
            bodies.clear()
            val draft = NewCalendarItem(
                CalendarEntryKind.EVENT,
                "Course",
                CalendarSchedule(DAY, null, ClockTime(600), ClockTime(660)),
                null,
                null,
                repeat = repeat,
                submissionKey = "k",
                repeatEnd = DAY.plusDays(5),
            )
            repository { reads(it) }.create(draft)
            val create = requests.indexOfFirst { it.path() == "/api/databases/db-ev/items" }
            val properties = sent(create)["properties"]!!.jsonObject
            assertEquals(expected, properties["recurrenceEnd"]?.jsonPrimitive?.content, "$repeat")
        }
    }

    @Test fun `a new task sends its notes and flag and sets its repeat preset afterwards`() = runTest {
        val draft = NewCalendarItem(
            CalendarEntryKind.TASK,
            "Water plants",
            CalendarSchedule(DAY, null, null, null),
            null,
            null,
            notes = "Balcony",
            repeat = CalendarRepeat.WEEKDAYS,
            flagged = true,
            submissionKey = "k",
        )
        val result = repository { reads(it) }.create(draft)
        assertEquals(RepositoryResult.Content("new1"), result)
        val create = requests.indexOfFirst { it.path() == "/api/databases/db-task/items" }
        val properties = sent(create)["properties"]!!.jsonObject
        assertEquals("Balcony", properties["description"]?.jsonPrimitive?.content)
        assertEquals(true, properties["flagged"]?.jsonPrimitive?.boolean)
        assertTrue("recurrence" !in properties)
        val repeat = requests.last()
        assertEquals(HttpMethod.Put, repeat.method)
        assertEquals("/api/tasks/new1/recurrence", repeat.path())
        assertEquals("weekdays", sent(requests.lastIndex)["preset"]?.jsonPrimitive?.content)
        assertEquals(1, changes.revision.value)
    }

    @Test fun `a task whose repeat the server refuses fails and does not report a change`() = runTest {
        val draft = NewCalendarItem(
            CalendarEntryKind.TASK,
            "Water plants",
            CalendarSchedule(DAY, null, null, null),
            null,
            null,
            repeat = CalendarRepeat.DAILY,
            submissionKey = "k",
        )
        val refused =
            repository { if (it.method == HttpMethod.Put) json("{}", HttpStatusCode.BadRequest) else reads(it) }
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(refused.create(draft)).kind)
        assertEquals(0, changes.revision.value)
    }

    @Test fun `a refused creation fails and a missing database is not found`() = runTest {
        val draft =
            NewCalendarItem(EVENT, "Lunch", CalendarSchedule(DAY, null, null, null), null, "cal-w", submissionKey = "k")
        for (status in listOf(HttpStatusCode.BadRequest, HttpStatusCode.Conflict)) {
            val refused = repository { request ->
                val creates = request.method == HttpMethod.Post && request.path().endsWith("/items")
                if (creates) json("""{"error":{"code":"cardinality_violation"}}""", status) else reads(request)
            }
            assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(refused.create(draft)).kind)
        }
        val noDatabase = repository { json("""{"databases":[]}""") }
        assertEquals(FailureKind.NOT_FOUND, assertIs<RepositoryResult.Failure>(noDatabase.create(draft)).kind)
        assertTrue(requests.none { it.method == HttpMethod.Put })
        assertEquals(0, changes.revision.value)
    }
}

private val EVENT = CalendarEntryKind.EVENT

/** A thread that never gets to what is sent to it. */
private object NeverRuns : CoroutineDispatcher() {
    override fun dispatch(context: CoroutineContext, block: Runnable) = Unit
}
