package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.WorkItem
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val PRAGUE = """{"tenant":{"timezone":"Europe/Prague","today":"2026-12-10"},"databases":[]}"""
private const val DAILY = """"recurrence":{"kind":"weekdays","days":["mon","tue","wed","thu","fri","sat","sun"]}"""

private fun stored(properties: String, id: String = "e1") =
    """{"id":"$id","databaseId":"db-event","version":"3","properties":{"name":"Call",$properties}}"""

/** The stored days and times of an event with the zone [zone], or without one. */
private fun times(date: String, from: String?, to: String?, zone: String?, endDate: String? = null): String =
    listOf("date" to date, "timeFrom" to from, "timeTo" to to, "endDate" to endDate, "timeZone" to zone)
        .joinToString(",") { (key, value) -> """"$key":${value?.let { "\"$it\"" } ?: "null"}""" }

/** An event of a zone of its own is shown and changed on the clock of the tenant it is read in. */
class EventZoneTest {
    private fun server(properties: String, schema: String = PRAGUE, status: HttpStatusCode = HttpStatusCode.OK) =
        Recorder { request ->
            if (request.url.encodedPath.endsWith("/api/schema")) json(schema, status) else json(stored(properties))
        }

    private fun Recorder.schemaReads() = requests.count { it.url.encodedPath.endsWith("/api/schema") }

    private fun <T> RepositoryResult<T>.content(): T = assertIs<RepositoryResult.Content<T>>(this).value

    private suspend fun Recorder.schedule(id: String = "e1", kind: ItemKind = ItemKind.EVENT): Schedule =
        WorkData(api).details.load(kind, id).content().schedule

    @Test fun `a timed event of another zone loads on the tenant's clock`() = runTest {
        val cases = listOf(
            times("2026-12-10", "10:00", "11:00", "Europe/London") to
                Schedule("2026-12-10", "11:00", "12:00"),
            times("2026-12-10", "20:00", "21:30", "America/New_York") to
                Schedule("2026-12-11", "02:00", "03:30"),
            times("2026-12-10", "05:00", "06:00", "Asia/Tokyo") to
                Schedule("2026-12-09", "21:00", "22:00"),
            times("2026-12-10", "22:00", "23:00", "Europe/London") to
                Schedule("2026-12-10", "23:00", "24:00"),
            times("2026-12-10", "22:30", "23:30", "Europe/London") to
                Schedule("2026-12-10", "23:30", "00:30", "2026-12-11"),
            times("2026-12-10", "10:00", null, "Europe/London") to
                Schedule("2026-12-10", "11:00", null),
        )
        cases.forEach { (properties, shown) ->
            assertEquals(shown, server(properties).schedule(), properties)
        }
    }

    @Test fun `an event of a space loads on the clock of the space`() = runTest {
        val recorder = server(times("2026-12-10", "10:00", "11:00", "Europe/London"))

        val loaded = WorkData(recorder.api.inSpace(SPACE_A)).details.load(ItemKind.EVENT, "e1").content()

        assertEquals(Schedule("2026-12-10", "11:00", "12:00"), loaded.schedule)
        assertEquals(
            listOf("/api/spaces/$SPACE_A/api/items/e1", "/api/spaces/$SPACE_A/api/schema"),
            recorder.requests.map { it.url.encodedPath },
        )
    }

    @Test fun `an occurrence that is not stored counts the clock change of its own day`() = runTest {
        val series = times("2027-03-01", "10:00", "11:00", "America/New_York") + "," + DAILY
        val recorder = server(series)

        // New York changes its clocks on 14 March 2027 and Prague on 28 March.
        assertEquals(Schedule("2027-03-02", "16:00", "17:00"), recorder.schedule("e1@2027-03-02"))
        assertEquals(Schedule("2027-03-15", "15:00", "16:00"), recorder.schedule("e1@2027-03-15"))
    }

    @Test fun `the rule day and the id of an occurrence and the end of its series stay as they are stored`() = runTest {
        val series = times("2026-12-01", "20:00", "21:00", "America/New_York") +
            """,$DAILY,"recurrenceEnd":"2026-12-31""""

        val shown = WorkData(server(series).api).details.load(ItemKind.EVENT, "e1@2026-12-10").content()

        assertEquals(Schedule("2026-12-11", "02:00", "03:00"), shown.schedule)
        assertEquals(SeriesPlace("e1", "2026-12-10"), shown.series)
        assertEquals("e1@2026-12-10" to "2026-12-31", shown.id to shown.seriesEnd)
    }

    @Test fun `a schedule that is not of another zone loads as stored`() = runTest {
        val allDay = server(times("2026-12-10", null, null, "America/New_York", endDate = "2026-12-12"))
        assertEquals(Schedule("2026-12-10", null, null, "2026-12-12"), allDay.schedule())
        val unzoned = server(times("2026-12-10", "10:00", "11:00", null))
        assertEquals(Schedule("2026-12-10", "10:00", "11:00"), unzoned.schedule())
        val task = server(times("2026-12-10", "10:00", "11:00", "Europe/London"))
        assertEquals(Schedule("2026-12-10", "10:00", "11:00"), task.schedule(kind = ItemKind.TASK))
        assertEquals(listOf(0, 0, 0), listOf(allDay, unzoned, task).map { it.schemaReads() })

        val same = server(times("2026-12-10", "10:00", "11:00", "Europe/Prague"))
        assertEquals(Schedule("2026-12-10", "10:00", "11:00"), same.schedule())
    }

    @Test fun `an event whose zones cannot be told does not load`() = runTest {
        val london = times("2026-12-10", "10:00", "11:00", "Europe/London")
        val unzonedTenant = """{"tenant":{"today":"2026-12-10"},"databases":[]}"""
        val cases = listOf(
            server(london, "{}", HttpStatusCode.ServiceUnavailable) to FailureKind.UNAVAILABLE,
            server(london, "{}", HttpStatusCode.Forbidden) to FailureKind.UNAUTHORIZED,
            server(london, unzonedTenant) to FailureKind.INVALID_DATA,
            server(times("2026-12-10", "10:00", "11:00", "Mars/Olympus")) to FailureKind.INVALID_DATA,
        )
        cases.forEach { (recorder, kind) ->
            val failed = WorkData(recorder.api).details.load(ItemKind.EVENT, "e1")
            assertEquals(kind, assertIs<RepositoryResult.Failure>(failed).kind)
        }
    }

    @Test fun `an edit of the end sends the start that was shown`() = runTest {
        val recorder = server(times("2026-12-10", "10:00", "11:00", "Europe/London"))
        val details = WorkData(recorder.api).details
        val shown = details.load(ItemKind.EVENT, "e1").content()

        details.update(shown, ItemChange.Reschedule(shown.schedule.copy(timeTo = "13:00"))).content()

        assertEquals(
            parsed("""{"date":"2026-12-10","timeFrom":"11:00","timeTo":"13:00","endDate":null}"""),
            recorder.patched(),
        )
    }

    @Test fun `the later occurrences of a series count their last day from its first day in the tenant's zone`() =
        runTest {
            // On 10 December from 20:00 in New York is on 11 December from 02:00 in Prague.
            val shown = Schedule("2026-12-11", "02:00", "03:00")
            val cases = listOf(
                Triple("America/New_York", Schedule("2026-12-11", "23:00", "01:00", "2026-12-12"), "2026-12-12"),
                Triple("America/New_York", shown.copy(timeTo = "04:00"), null),
                // Nothing moves the days of an all-day event, so the series keeps the stored one.
                Triple("America/New_York", Schedule("2026-12-11", null, null, "2026-12-12"), "2026-12-11"),
                Triple(null, Schedule("2026-12-11", "23:00", "01:00", "2026-12-12"), "2026-12-11"),
            )
            cases.forEach { (zone, change, lastDay) ->
                val recorder = server(times("2026-12-10", "20:00", "21:00", zone) + "," + DAILY)
                val occurrence = WorkItem(ItemKind.EVENT, "e1@2026-12-10", "3", "Call", shown)
                    .copy(series = SeriesPlace("e1", "2026-12-10"), repeatRule = RepeatRule(RepeatFrequency.DAILY))

                WorkData(recorder.api).details.updateFollowing(occurrence, ItemChange.Reschedule(change)).content()

                val expected = mapOf("timeFrom" to change.timeFrom, "timeTo" to change.timeTo, "endDate" to lastDay)
                assertEquals(expected.mapValues { it.value.toJson() }, recorder.patched().toMap(), "$zone $change")
            }
        }

    @Test fun `a change of the later occurrences splits nothing when the zones cannot be told`() = runTest {
        val zoned = { zone: String -> times("2026-12-10", "20:00", "21:00", zone) + "," + DAILY }
        val cases = listOf(
            server(zoned("America/New_York"), "{}", HttpStatusCode.ServiceUnavailable) to FailureKind.UNAVAILABLE,
            server(zoned("Mars/Olympus")) to FailureKind.INVALID_DATA,
        )
        val change = ItemChange.Reschedule(Schedule("2026-12-11", "23:00", "01:00", "2026-12-12"))
        cases.forEach { (recorder, kind) ->
            val shown = Schedule("2026-12-11", "02:00", "03:00")
            val occurrence = WorkItem(ItemKind.EVENT, "e1@2026-12-10", "3", "Call", shown)
                .copy(series = SeriesPlace("e1", "2026-12-10"))

            val failed = WorkData(recorder.api).details.updateFollowing(occurrence, change)

            assertEquals(kind, assertIs<RepositoryResult.Failure>(failed).kind)
            assertEquals(setOf("GET"), recorder.requests.map { it.method.value }.toSet())
        }
    }

    private fun parsed(json: String): JsonObject = Json.parseToJsonElement(json).obj()

    /** The properties of the one patch that was sent. */
    private fun Recorder.patched(): JsonObject {
        val index = requests.indices.single { requests[it].method.value == "PATCH" }
        return bodyJson(index).getValue("properties").obj()
    }
}
