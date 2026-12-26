package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.presentation.CalendarAgendaAction
import cz.alldots.app.presentation.CalendarAgendaSearchPhase
import cz.alldots.app.presentation.CalendarListPhase
import cz.alldots.app.presentation.ItemDetailsPhase
import cz.alldots.app.presentation.ItemDetailsState
import cz.alldots.app.presentation.SearchAction
import cz.alldots.app.presentation.SearchPhase
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.path
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val MAIN_SETTLE_MILLIS = 500L

private const val OFFERED_WAIT_MILLIS = 10_000L
private const val FAMILY_SPACE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa"
private const val FAMILY_PREFIX = "/api/spaces/$FAMILY_SPACE"
private const val FAMILY_LIST =
    """{"spaces":[{"id":"$FAMILY_SPACE","role":"editor","timezone":"UTC","name":"Family","locale":"en"}]}"""
private const val DATABASES = """{"tenant":{"timezone":"UTC","today":"2026-12-10"},"databases":[
    {"databaseId":"calendars-db","key":"calendars"},{"databaseId":"settings-db","key":"sleepSettings"},
    {"databaseId":"plans-db","key":"sleepPlans"}]}"""
private const val SLEEP_OFF = """{"items":[{"id":"sleep","version":"1","properties":{"enabled":false,
    "showInCalendar":false,"muteSemp":false,"alarmSound":"piano","alarmSnooze":false,"goalMinutes":480,
    "prepReminder":false,"prepReminderMinutes":30}}],"nextCursor":null}"""

/** An event on an account's calendar, which can be shared to a space, and its open proposal to merge with one there. */
private const val ACCOUNT_EVENT = """{"id":"dinner","databaseId":"events-db","version":"1",
    "properties":{"name":"Dinner"},"relations":{"calendar":[
    {"id":"work","title":"Work","properties":{"kind":"account","readOnly":false}}]}}"""
private const val MERGE_PROPOSALS = """[{"id":"proposal","spaceId":"$FAMILY_SPACE","spaceName":"Family",
    "spaceEventId":"family-dinner","spaceEventName":"Dinner"}]"""

private const val NOTHING_STORED = """{"items":[],"nextCursor":null}"""

private fun searchOf(owner: String) = """{"groups":[{"type":"task","total":1,
    "items":[{"itemId":"$owner-task","databaseKey":"tasks","title":"Roof",
    "subtitleParts":[{"kind":"date","value":"2026-12-12"}]}]}]}"""

private fun timelineOf(owner: String) = """{"timezone":"UTC","today":"2026-12-10",
    "now":{"date":"2026-12-10","time":"08:00"},"from":"2026-12-01","to":"2026-12-31","items":[{"kind":"task",
    "id":"$owner-task","title":"Roof","date":"2026-12-12","timeFrom":"10:00","allDay":false,
    "calendarId":"$owner-calendar","status":"notDone","notifications":true,"readOnly":false,"version":"1"}]}"""

private fun calendarsOf(owner: String) = """{"items":[{"id":"$owner-calendar","version":"1","properties":{
    "name":"$owner","color":"#007AFF","notify":true,"hidden":false,"isDefault":false,"kind":"own"}}],
    "nextCursor":null}"""

private const val PROJECT_DATABASE = """{"databases":[{"id":"projects-db","key":"projects"}]}"""

private fun projectsOf(owner: String) = """{"items":[{"id":"$owner-project","databaseId":"projects-db",
    "properties":{"name":"$owner"},"relations":{"parent":[]}}],"nextCursor":null}"""

private const val NOTHING_FOUND = """{"groups":[]}"""

/** One tenant's answers, whose task and calendar are named after [owner]. */
private fun tenantAnswer(path: String, owner: String): String? = when (path) {
    "/api/schema" -> DATABASES
    "/api/databases" -> PROJECT_DATABASE
    "/api/databases/projects-db/query" -> projectsOf(owner)
    "/api/notification-preferences", "/api/badge-counts" -> "{}"
    "/api/search" -> searchOf(owner)
    "/api/calendar/timeline" -> timelineOf(owner)
    "/api/databases/calendars-db/query" -> calendarsOf(owner)
    "/api/databases/settings-db/query" -> SLEEP_OFF
    "/api/databases/plans-db/query" -> NOTHING_STORED
    "/api/items/dinner" -> ACCOUNT_EVENT
    "/api/events/dinner/merge-proposals" -> MERGE_PROPOSALS
    else -> null
}

/** The personal tenant and one space on the loopback interface; every path asked is recorded in [asked]. */
private class TwoTenantServer {
    val asked = CopyOnWriteArrayList<String>()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            route("{path...}") {
                handle {
                    val path = call.request.path()
                    asked += path
                    val answer = when {
                        path.endsWith("/api/search") && call.request.queryParameters["scope"] == "event" ->
                            NOTHING_FOUND
                        path == "/api/spaces" -> FAMILY_LIST
                        path.startsWith(FAMILY_PREFIX) -> tenantAnswer(path.removePrefix(FAMILY_PREFIX), "family")
                        else -> tenantAnswer(path, "own")
                    }
                    if (answer == null) {
                        call.respond(HttpStatusCode.InternalServerError)
                    } else {
                        call.respondText(answer, ContentType.Application.Json)
                    }
                }
            }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/** Whether [path] is asked only of a person who has the screens of the shared spaces. */
private fun isOfSharing(path: String) =
    listOf("/api/spaces", "/api/shared-projects", "/api/batch-read").any(path::startsWith)

/** What an app that offers the shared spaces and one that has no screens for them get for a member of a space. */
@OptIn(ExperimentalCoroutinesApi::class)
class OfferedSpacesLiveSDKTest {
    private val server = TwoTenantServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }

    // One thread, with the real clock: reads sent in one batch are collected for a real moment.
    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        // A cancelled coroutine still ends on Main, so it gets the time to do so while Main is there.
        runBlocking { delay(MAIN_SETTLE_MILLIS) }
        Dispatchers.resetMain()
        server.stop()
    }

    private suspend fun foundTasks(offersSpaces: Boolean): List<Pair<String?, String?>> {
        val search = HomeSDK(sessionStorage = storage, offersSpaces = offersSpaces).searchViewModel()
        search.onAction(SearchAction.QueryChanged("roof"))
        // A retry searches at once, without waiting for more typing.
        search.onAction(SearchAction.Retry)
        val found = withTimeout(OFFERED_WAIT_MILLIS) { search.state.first { it.phase == SearchPhase.RESULTS } }
        search.close()
        return found.groups.flatMap { it.results }.map { it.itemId to it.spaceId }
    }

    private suspend fun foundInCalendar(offersSpaces: Boolean): List<Pair<String, String?>> {
        val agenda = HomeSDK(sessionStorage = storage, offersSpaces = offersSpaces)
            .calendar.calendarAgendaViewModel("2026-12-10")
        agenda.onAction(CalendarAgendaAction.Search("roof"))
        val found = withTimeout(OFFERED_WAIT_MILLIS) {
            agenda.state.first { it.searchPhase == CalendarAgendaSearchPhase.RESULTS }
        }
        agenda.close()
        return found.matches.single { it.day == "2026-12-12" }.entries.map { it.id to it.spaceId }
    }

    private suspend fun calendars(offersSpaces: Boolean): List<Pair<String, String?>> {
        val list = HomeSDK(sessionStorage = storage, offersSpaces = offersSpaces).calendar.calendarListViewModel()
        val shown = withTimeout(OFFERED_WAIT_MILLIS) { list.state.first { it.phase == CalendarListPhase.CONTENT } }
        list.close()
        return shown.calendars.map { it.id to it.spaceId }
    }

    private suspend fun reminders(offersSpaces: Boolean): List<Pair<String, String?>>? =
        DevicePushSDK(sessionStorage = storage, offersSpaces = offersSpaces)
            .notifications.reminders("2026-12-10T08:00:00Z")?.map { it.itemId to it.spaceId }

    /** The sheet of the event on an account's calendar, once [isShown] holds for it. */
    private suspend fun eventSheet(offersSpaces: Boolean, isShown: (ItemDetailsState) -> Boolean): ItemDetailsState {
        val sheet = HomeSDK(sessionStorage = storage, offersSpaces = offersSpaces)
            .itemDetailsViewModel(ItemKind.EVENT, "dinner")
        val shown = withTimeout(OFFERED_WAIT_MILLIS) {
            sheet.state.first { it.phase == ItemDetailsPhase.CONTENT && isShown(it) }
        }
        sheet.close()
        return shown
    }

    @Test fun `an app with the screens of the spaces is offered what is in them with the space it is in`() =
        runBlocking<Unit> {
            assertEquals(listOf("own-task" to null, "family-task" to FAMILY_SPACE), foundTasks(offersSpaces = true))
            assertEquals(
                listOf("own-task" to null, "family-task" to FAMILY_SPACE),
                foundInCalendar(offersSpaces = true),
            )
            assertEquals(
                listOf("own-calendar" to null, "family-calendar" to FAMILY_SPACE),
                calendars(offersSpaces = true),
            )
            assertEquals(
                setOf("own-task" to null, "family-task" to FAMILY_SPACE),
                reminders(offersSpaces = true)?.toSet(),
            )
        }

    @Test fun `an app without the screens of the spaces is offered its own items and reads nothing of a space`() =
        runBlocking<Unit> {
            assertEquals(listOf("own-task" to null), foundTasks(offersSpaces = false))
            assertEquals(listOf("own-task" to null), foundInCalendar(offersSpaces = false))
            assertEquals(listOf("own-calendar" to null), calendars(offersSpaces = false))
            assertEquals(listOf("own-task" to null), reminders(offersSpaces = false))
            assertTrue(server.asked.none(::isOfSharing), "${server.asked}")
        }

    @Test fun `an app without the screens of the spaces lists its own projects and asks for no space nor place`() =
        runBlocking<Unit> {
            val catalog = HomeSDK(sessionStorage = storage, offersSpaces = false).shared.catalog

            val projects = withTimeout(OFFERED_WAIT_MILLIS) { catalog.projects() }

            assertEquals(
                listOf("own-project"),
                assertIs<RepositoryResult.Content<List<ProjectRef>>>(projects).value.map { it.id },
            )
            assertTrue(server.asked.none(::isOfSharing), "${server.asked}")
        }

    @Test fun `the sheet of an event offers sharing and merging only in an app with the screens of the spaces`() =
        runBlocking<Unit> {
            assertTrue(eventSheet(offersSpaces = true) { it.mergeProposals.isNotEmpty() }.canShare)

            val withoutSpaces = HomeSDK(sessionStorage = storage, offersSpaces = false)
            assertNull(withoutSpaces.eventSharing)
            assertNull(withoutSpaces.eventMerges)
            assertFalse(eventSheet(offersSpaces = false) { true }.canShare)
        }
}
