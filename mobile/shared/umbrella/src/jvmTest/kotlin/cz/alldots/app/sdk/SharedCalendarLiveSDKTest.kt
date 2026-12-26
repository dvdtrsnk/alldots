package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.CalendarPhase
import cz.alldots.app.presentation.CalendarViewModel
import cz.alldots.app.presentation.NewCalendarItemViewModel
import cz.alldots.app.presentation.NewItemAction
import cz.alldots.app.presentation.NewItemEffect
import cz.alldots.app.presentation.NewItemKind
import cz.alldots.app.presentation.NewItemPhase
import cz.alldots.app.presentation.SessionPhase
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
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
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val CALENDAR_WAIT_MILLIS = 60_000L
private const val FAMILY = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb"
private const val COTTAGE = "20000000-0000-4000-8000-000000000001"
private const val PROJECT_COLOR = "#34C759"
private const val DAY = "2026-12-10"
private val FAMILY_PATH = Regex("^/api/spaces/$FAMILY(/api/.*)$")

private const val SIGNED_IN = """{"user":{"id":"me-1","email":"jana@example.com","locale":"en","role":"member"}}"""
private const val FAMILY_LIST = """{"spaces":[{"id":"$FAMILY","role":"editor","timezone":"UTC","name":"Family",
    "locale":"en","project":{"id":"$COTTAGE","name":"Cottage"}}]}"""
private const val SLEEP_OFF = """{"items":[{"id":"sleep","version":"1","properties":{"enabled":false,
    "showInCalendar":false,"muteSemp":false,"alarmSound":"piano","alarmSnooze":false,"goalMinutes":480,
    "prepReminder":false,"prepReminderMinutes":30}}],"nextCursor":null}"""
private const val NOTHING = """{"items":[],"nextCursor":null}"""

private fun databases(tenant: String): String =
    listOf("calendars", "sleepSettings", "sleepPlans", "projects", "events", "tasks").joinToString(",") { key ->
        """{"databaseId":"$key-$tenant","id":"$key-$tenant","key":"$key","name":"$key","properties":[]}"""
    }

private fun event(id: String, title: String, project: Boolean): String {
    val tied = if (project) ""","project":{"id":"$COTTAGE","name":"Cottage"}""" else ""
    return """{"kind":"event","id":"$id","title":"$title","date":"$DAY","timeFrom":"10:00","timeTo":"11:00",
        "allDay":false,"readOnly":false,"version":"1"$tied}"""
}

/**
 * The personal tenant and the shared project Cottage on the loopback interface. While [unreachable] every request is
 * answered `503`. An event created in the shared project is on its timeline from then on.
 */
private class SharedCalendarServer {
    @Volatile var unreachable = false
    val asked = CopyOnWriteArrayList<String>()

    /** The bodies of the events created in the shared project. */
    val created = CopyOnWriteArrayList<String>()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing { route("{...}") { handle { call.answer() } } }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)

    private suspend fun ApplicationCall.answer() {
        if (unreachable) {
            json("""{"error":{"code":"unavailable"}}""", HttpStatusCode.ServiceUnavailable)
        } else {
            answerReachable()
        }
    }

    private suspend fun ApplicationCall.answerReachable() {
        val match = FAMILY_PATH.matchEntire(request.path())
        val path = match?.groupValues?.get(1) ?: request.path()
        val tenant = if (match == null) "own" else "family"
        asked += request.path()
        when {
            path == "/api/databases/events-family/items" && request.httpMethod == HttpMethod.Post -> {
                created += receiveText()
                json(
                    """{"id":"made","databaseId":"events-family","version":"1","properties":{}}""",
                    HttpStatusCode.Created,
                )
            }
            else -> {
                val answer = read(path, tenant)
                if (answer == null) {
                    json("""{"error":{"code":"not_found"}}""", HttpStatusCode.NotFound)
                } else {
                    json(answer)
                }
            }
        }
    }

    private fun read(path: String, tenant: String): String? = when {
        path == "/api/auth/session" -> SIGNED_IN
        path == "/api/spaces" -> FAMILY_LIST
        path == "/api/shared-projects/places" -> """{"places":[]}"""
        path == "/api/badge-counts" || path == "/api/notification-preferences" -> "{}"
        path == "/api/schema" ->
            """{"tenant":{"timezone":"UTC","today":"$DAY"},"databases":[${databases(tenant)}]}"""
        path == "/api/databases" -> """{"databases":[${databases(tenant)}]}"""
        path == "/api/calendar/timeline" -> timeline(tenant)
        path == "/api/databases/projects-$tenant/query" -> projects(tenant)
        path == "/api/databases/sleepSettings-$tenant/query" -> SLEEP_OFF
        path.endsWith("/query") -> NOTHING
        else -> null
    }

    private fun timeline(tenant: String): String {
        val items = when {
            tenant == "own" -> event("own-event", "Dentist", project = false)
            created.isEmpty() -> event("family-event", "Roof", project = true)
            else -> listOf(event("family-event", "Roof", project = true), event("made", "Firewood", project = true))
                .joinToString(",")
        }
        return """{"timezone":"UTC","today":"$DAY","now":{"date":"$DAY","time":"08:00"},
            "from":"2026-10-25","to":"2026-12-20","items":[$items]}"""
    }

    private fun projects(tenant: String): String = if (tenant == "own") {
        NOTHING
    } else {
        """{"items":[{"id":"$COTTAGE","databaseId":"projects-family","version":"1",
            "properties":{"name":"Cottage","color":"$PROJECT_COLOR"},"relations":{"parent":[]}}],"nextCursor":null}"""
    }

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)
}

/** The calendar of a member of a shared project through the SDK, with the data the device keeps and its queue. */
@OptIn(ExperimentalCoroutinesApi::class)
class SharedCalendarLiveSDKTest {
    private val server = SharedCalendarServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val dataDirectory = Files.createTempDirectory("alldots-shared-calendar-live").toFile()
    private val closers = mutableListOf<() -> Unit>()

    // One thread, with the real clock: the queue sends after real delays.
    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        closers.forEach { it() }
        server.stop()
        Dispatchers.resetMain()
        dataDirectory.deleteRecursively()
    }

    private suspend fun signedIn(offersSpaces: Boolean = true): HomeSDK {
        val sdk = HomeSDK(sessionStorage = storage, dataDirectory = dataDirectory.path, offersSpaces = offersSpaces)
        val session = sdk.sessionViewModel()
        closers += session::close
        closers += { sdk.sync.stop() }
        withTimeout(CALENDAR_WAIT_MILLIS) { session.state.first { it.phase == SessionPhase.SIGNED_IN } }
        return sdk
    }

    private fun HomeSDK.month(): CalendarViewModel =
        calendar.calendarViewModel(DAY).also { closers += it::close }

    /** The events of [DAY] with their colors, once [isShown] holds for their titles. */
    private suspend fun CalendarViewModel.events(isShown: (Set<String>) -> Boolean): Map<String, String> {
        fun shown() = state.value.days.firstOrNull { it.date == DAY }?.items.orEmpty()
        withTimeout(CALENDAR_WAIT_MILLIS) {
            state.first { it.phase == CalendarPhase.CONTENT && isShown(shown().map { item -> item.title }.toSet()) }
        }
        return shown().associate { it.title to it.color }
    }

    private suspend fun NewCalendarItemViewModel.create(title: String) {
        withTimeout(CALENDAR_WAIT_MILLIS) {
            state.first { form -> form.phase == NewItemPhase.EDITING && form.projects.any { it.id == COTTAGE } }
        }
        onAction(
            NewItemAction.Create(
                kind = NewItemKind.EVENT,
                title = title,
                day = DAY,
                timed = true,
                startMinutes = 600,
                hasEnd = true,
                endMinutes = 660,
                place = "",
                calendarId = "",
                projectId = COTTAGE,
            ),
        )
        assertTrue(withTimeout(CALENDAR_WAIT_MILLIS) { effects.first() } is NewItemEffect.Created)
    }

    @Test fun `a month without a connection shows the events of a shared project in its color`() = runBlocking<Unit> {
        val sdk = signedIn()
        val online = sdk.month().events { "Roof" in it }
        assertEquals(PROJECT_COLOR, online["Roof"])
        server.unreachable = true

        val offline = sdk.month().events { "Roof" in it }

        assertEquals(online, offline)
    }

    @Test fun `an event made without a connection is shown in its color and reaches the shared project once`() =
        runBlocking<Unit> {
            val sdk = signedIn()
            sdk.month().events { "Roof" in it }
            val form = sdk.calendar.itemFormViewModel(DAY).also { closers += it::close }
            withTimeout(CALENDAR_WAIT_MILLIS) { form.state.first { it.projects.isNotEmpty() } }
            server.unreachable = true

            form.create("Firewood")

            assertEquals(PROJECT_COLOR, sdk.month().events { "Firewood" in it }["Firewood"])
            val restarted = signedIn()
            assertEquals(PROJECT_COLOR, restarted.month().events { "Firewood" in it }["Firewood"])
            assertTrue(server.created.isEmpty())

            server.unreachable = false
            val month = restarted.month()
            month.events { "Firewood" in it }
            withTimeout(CALENDAR_WAIT_MILLIS) { while (server.created.isEmpty()) delay(20) }

            assertEquals(1, server.created.size)
            assertTrue(COTTAGE in server.created.single(), server.created.single())
            assertEquals(listOf("Dentist", "Firewood", "Roof"), month.events { "Firewood" in it }.keys.sorted())
        }

    @Test fun `an app without the screens of the spaces shows its own month and asks for no space and no batch`() =
        runBlocking<Unit> {
            val sdk = signedIn(offersSpaces = false)

            val month = sdk.month().events { "Dentist" in it }
            val form = sdk.calendar.itemFormViewModel(DAY).also { closers += it::close }
            withTimeout(CALENDAR_WAIT_MILLIS) { form.state.first { it.phase == NewItemPhase.EDITING } }

            assertEquals(setOf("Dentist"), month.keys)
            assertTrue(
                server.asked.none {
                    it.startsWith("/api/spaces") || it.startsWith("/api/shared-projects") || it == "/api/batch-read"
                },
                "${server.asked}",
            )
        }
}
