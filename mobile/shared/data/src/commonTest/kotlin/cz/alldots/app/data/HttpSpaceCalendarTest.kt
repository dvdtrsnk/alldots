package cz.alldots.app.data

import cz.alldots.app.core.EventLock
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEdit
import cz.alldots.app.domain.CalendarInfo
import cz.alldots.app.domain.CalendarKind
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.EditCalendars
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.Tenant
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val WIRE = "/api/spaces/$SPACE_A"
private val FROM = CalendarDay(2026, 12, 21)
private val TO = CalendarDay(2026, 12, 27)

private fun property(key: String, type: String, personal: Boolean) =
    """{"id":"p-$key","key":"$key","type":"$type","name":"$key","owner":"user","filterable":false,""" +
        """"personal":$personal,"config":{}}"""

/** The schema of a space: the calendars database with the seed's personal `notify` and `hidden`. */
private val SCHEMA = """{
  "tenant":{"timezone":"UTC","today":"2026-12-21"},
  "databases":[
    {"databaseId":"db-cal","key":"calendars","name":"Calendars","properties":[
      ${property("name", "title", false)},
      ${property("color", "color", false)},
      ${property("notify", "checkbox", true)},
      ${property("hidden", "checkbox", true)}
    ]},
    {"databaseId":"db-task","key":"tasks","name":"Tasks","properties":[${property("name", "title", false)}]}
  ]
}"""

private const val TIMELINE =
    """{"timezone":"UTC","today":"2026-12-21","now":{"date":"2026-12-21","time":"09:30"},"from":"2026-12-21",""" +
        """"to":"2026-12-27","items":[{"kind":"event","id":"ev1","title":"Dinner","date":"2026-12-22",""" +
        """"timeFrom":"18:00","timeTo":"19:00","effectiveTo":"19:00","allDay":false,"calendarId":"cal-s",""" +
        """"readOnly":false,"version":"3","calendarLock":"organizedByOthers"},""" +
        """{"kind":"task","id":"t1","title":"Shop","date":"2026-12-22",""" +
        """"allDay":true,"calendarId":null,"status":"notDone","readOnly":false,"version":"4"}]}"""

private const val CALENDARS =
    """{"items":[{"id":"cal-s","version":"7","properties":{"name":"Home","color":"#34C759","notify":true,""" +
        """"hidden":false,"isDefault":true,"kind":"own"}}]}"""

private const val AGENDA =
    """{"items":[{"kind":"event","id":"ev1","title":"Dinner","date":"2026-12-22","allDay":true,""" +
        """"calendarId":"cal-s","version":"3"}],"nextCursor":"more"}"""

private data class CalendarRequest(val method: HttpMethod, val path: String, val body: JsonObject?)

class HttpSpaceCalendarTest {
    private fun recorder() = Recorder { request ->
        val path = request.url.encodedPath.removePrefix(WIRE)
        when (path) {
            "/api/schema" -> json(SCHEMA)
            "/api/calendar/timeline" -> json(TIMELINE)
            "/api/calendar/agenda" -> json(AGENDA)
            "/api/databases/db-cal/query" -> json(CALENDARS)
            "/api/calendar/calendars/cal-s/cancellation-impact" ->
                json("""{"eventCount":2,"recipientCount":0,"cancellationCount":0}""")
            "/api/items/cal-s/personal", "/api/items/cal-s" ->
                json("""{"id":"cal-s","databaseId":"db-cal","version":"8","properties":{}}""")
            else -> respond("", HttpStatusCode.NotFound)
        }
    }

    private fun Recorder.sent(): List<CalendarRequest> = requests.indices.map { index ->
        CalendarRequest(
            requests[index].method,
            requests[index].url.encodedPath,
            bodies[index].takeIf { it.isNotEmpty() }?.let { bodyJson(index) },
        )
    }

    private fun CalendarInfo.inSpace() = copy(tenant = Tenant.Space(SPACE_A))

    @Test fun `an event answered as an item or a row says the lock and any other item none`() {
        val answered = """{"id":"e1","databaseId":"db-ev","calendarLock":"readOnlyCalendar"}"""
        val open = """{"id":"e2","databaseId":"db-ev","calendarLock":null}"""
        val events = CollectionDatabase(
            "db-ev", "events", "Events", null, null, null, emptyList(), emptyList(),
            SortSpec(null, "createdAt", descending = true), null, null, null,
        )

        listOf(answered to EventLock.READ_ONLY_CALENDAR, open to null).forEach { (body, lock) ->
            val item = ApiJson.decodeFromString<ItemDto>(body)
            assertEquals(lock, item.toWorkItem(ItemKind.EVENT).calendarLock)
            assertEquals(lock, ApiJson.decodeFromString<CollectionItemDto>(body).toDomain(events).calendarLock)
        }
    }

    private val home = CalendarInfo("cal-s", "Home", "#34C759", true, false, true, CalendarKind.OWN, null, "7")

    @Test fun `a space's window reads its own timeline and calendars asks for no invitations and is the space's`() =
        runTest {
            val recorder = recorder()
            val repository = HttpCalendarRepository(recorder.api.inSpace(SPACE_A), CalendarChanges())

            val window = assertIs<RepositoryResult.Content<CalendarWindow>>(repository.window(FROM, TO)).value

            val paths = recorder.sent().map { it.path }
            assertTrue(paths.all { it.startsWith("$WIRE/api/") }, "$paths")
            assertTrue("$WIRE/api/calendar/timeline" in paths)
            assertTrue(paths.none { it.endsWith("/api/badge-counts") }, "$paths")
            assertEquals(listOf("ev1", "t1"), window.timeline.entries.map { it.id })
            assertTrue(window.timeline.entries.all { it.tenant == Tenant.Space(SPACE_A) })
            assertEquals(listOf(EventLock.ORGANIZED_BY_OTHERS, null), window.timeline.entries.map { it.calendarLock })
            assertEquals(listOf(Tenant.Space(SPACE_A)), window.calendars.map { it.tenant })
            assertEquals(0, window.pendingInvitations)
        }

    @Test fun `the personal tenant's window still reads its invitations and its entries are personal`() = runTest {
        val recorder = Recorder { request ->
            when (request.url.encodedPath) {
                "/api/schema" -> json(SCHEMA)
                "/api/calendar/timeline" -> json(TIMELINE)
                "/api/databases/db-cal/query" -> json(CALENDARS)
                "/api/badge-counts" -> json("""{"pendingInvites":2}""")
                else -> respond("", HttpStatusCode.NotFound)
            }
        }

        val window = assertIs<RepositoryResult.Content<CalendarWindow>>(
            HttpCalendarRepository(recorder.api, CalendarChanges()).window(FROM, TO),
        ).value

        assertEquals(2, window.pendingInvitations)
        assertTrue(window.timeline.entries.all { it.tenant == Tenant.Personal })
        assertTrue(window.calendars.all { it.tenant == Tenant.Personal })
    }

    @Test fun `a space's calendars are asked for without the internet accounts that only the personal tenant has`() =
        runTest {
            val cases = listOf(
                { recorder: Recorder -> recorder.api.inSpace(SPACE_A) } to JsonObject(emptyMap()),
                { recorder: Recorder -> recorder.api } to ApiJson.parseToJsonElement(
                    """{"include":{"relations":{"account":["addresses"]}}}""",
                ),
            )
            cases.forEach { (apiOf, expected) ->
                val recorder = recorder()

                val calendars = HttpCalendarCatalogRepository(apiOf(recorder), CalendarChanges()).calendars()

                assertIs<RepositoryResult.Content<List<CalendarInfo>>>(calendars)
                val query = recorder.requests.indexOfFirst {
                    it.url.encodedPath.endsWith("/api/databases/db-cal/query")
                }
                assertEquals(expected, ApiJson.parseToJsonElement(recorder.bodies[query].decodeToString()))
            }
        }

    @Test fun `a space's agenda is read from its own path and its entries are the space's`() = runTest {
        val recorder = recorder()

        val page = assertIs<RepositoryResult.Content<cz.alldots.app.domain.CalendarAgendaPage>>(
            HttpCalendarAgendaRepository(recorder.api.inSpace(SPACE_A)).page(FROM, null),
        ).value

        assertEquals(listOf("$WIRE/api/calendar/agenda"), recorder.sent().map { it.path })
        assertEquals(listOf(Tenant.Space(SPACE_A)), page.entries.map { it.tenant })
        assertEquals("more", page.nextCursor)
    }

    @Test fun `a space calendar's cancellation impact is read from the space`() = runTest {
        val recorder = recorder()

        val impact = HttpCalendarCatalogRepository(recorder.api.inSpace(SPACE_A), CalendarChanges())
            .cancellationImpact("cal-s")

        assertIs<RepositoryResult.Content<*>>(impact)
        assertEquals(listOf("$WIRE/api/calendar/calendars/cal-s/cancellation-impact"), recorder.sent().map { it.path })
    }

    @Test fun `showing hiding and muting a space calendar write the member's own values to the space's path only`() =
        runTest {
            val cases = listOf(
                CalendarEdit(hidden = true) to """{"hidden":true}""",
                CalendarEdit(hidden = false) to """{"hidden":false}""",
                CalendarEdit(notify = false) to """{"notify":false}""",
            )
            cases.forEach { (change, values) ->
                val recorder = recorder()
                val changes = CalendarChanges()
                val catalog = HttpCalendarCatalogRepository(recorder.api.inSpace(SPACE_A), changes)

                val answer = catalog.edit(home.inSpace(), change)

                assertIs<RepositoryResult.Content<Unit>>(answer, "$change")
                val writes = recorder.sent().filter { it.method != HttpMethod.Get }
                assertEquals(
                    listOf(
                        CalendarRequest(
                            HttpMethod.Put,
                            "$WIRE/api/items/cal-s/personal",
                            JsonObject(mapOf("values" to ApiJson.parseToJsonElement(values))),
                        ),
                    ),
                    writes,
                    "$change",
                )
                assertEquals(1, changes.revision.value, "$change")
            }
        }

    @Test fun `the same edit in the personal tenant is one item write against the version`() = runTest {
        val recorder = Recorder { json("""{"id":"cal-s","version":"8","properties":{}}""") }

        HttpCalendarCatalogRepository(recorder.api, CalendarChanges()).edit(home, CalendarEdit(hidden = true))

        assertEquals(
            listOf(
                CalendarRequest(
                    HttpMethod.Patch,
                    "/api/items/cal-s",
                    JsonObject(
                        mapOf(
                            "properties" to JsonObject(mapOf("hidden" to JsonPrimitive(true))),
                            "ifVersion" to JsonPrimitive("7"),
                        ),
                    ),
                ),
            ),
            recorder.sent(),
        )
    }

    @Test fun `a space calendar is not renamed recoloured or deleted and nothing is sent for it`() = runTest {
        val recorder = recorder()
        val edits = EditCalendars(HttpCalendarCatalogRepository(recorder.api.inSpace(SPACE_A), CalendarChanges()))
        val shared = home.inSpace()

        val refused = listOf(
            edits.edit(shared, CalendarEdit(name = "Mine")),
            edits.edit(shared, CalendarEdit(color = "#FF3B30")),
            edits.delete(shared),
        )

        assertTrue(refused.all { it == RepositoryResult.Failure(FailureKind.REJECTED) }, "$refused")
        assertTrue(recorder.requests.isEmpty())
    }
}
