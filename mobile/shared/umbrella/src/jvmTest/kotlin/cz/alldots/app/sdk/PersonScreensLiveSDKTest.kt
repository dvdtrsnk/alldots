package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.JournalPhase
import cz.alldots.app.presentation.RecordingsPhase
import cz.alldots.app.presentation.SempApprovalsPhase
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
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val WAIT_MILLIS = 10_000L
private const val DAY = "2026-12-10"
private const val SPACE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa"
private const val SPACE_PREFIX = "/api/spaces/$SPACE"
private const val SPACE_LIST =
    """{"spaces":[{"id":"$SPACE","role":"editor","timezone":"UTC","name":"Cottage","locale":"en",
    "project":{"id":"project","name":"Cottage"}}]}"""
private const val SCHEMA = """{"tenant":{"timezone":"UTC","today":"$DAY"},"databases":[]}"""

private fun recordings(owner: String) =
    """{"transcripts":[{"id":"$owner-recording","displayName":"$owner","date":"$DAY","status":"ready"}]}"""

private fun timeline() = """{"timezone":"UTC","today":"$DAY","now":{"date":"$DAY","time":"08:00"},"from":"$DAY",
    "to":"$DAY","items":[{"kind":"event","id":"shared-event","title":"Roof","date":"$DAY","timeFrom":"10:00"}]}"""

private fun diary(day: String) = """{"period":"$day","range":{"from":"$day","to":"$day"},"today":"$DAY",
    "events":[{"id":"own-event","title":"Dentist","timeFrom":"09:00"}]}"""

private fun answerOf(path: String): String? = when {
    path == "/api/spaces" -> SPACE_LIST
    path == "/api/shared-projects/places" -> """{"places":[]}"""
    path == "/api/schema" -> SCHEMA
    path.startsWith("/api/journal/periods/day/") -> diary(path.substringAfterLast('/'))
    path == "/api/transcripts" -> recordings("own")
    path == "$SPACE_PREFIX/api/transcripts" -> recordings("shared")
    path == "$SPACE_PREFIX/api/calendar/timeline" -> timeline()
    path.endsWith("/api/approval-requests") -> """{"rows":[],"nextCursor":null}"""
    else -> null
}

/** The personal tenant and one shared project on the loopback interface; every path asked is recorded in [asked]. */
private class PersonServer {
    val asked = CopyOnWriteArrayList<String>()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            route("{path...}") {
                handle {
                    val path = call.request.path()
                    asked += path
                    val answer = answerOf(path)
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

/** What the diary, the recordings and Semp ask and show, in an app with and without the screens of shared projects. */
@OptIn(ExperimentalCoroutinesApi::class)
class PersonScreensLiveSDKTest {
    private val main = UnconfinedTestDispatcher()
    private val server = PersonServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }

    // One thread, with the real clock: reads sent in one batch are collected for a real moment.
    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        Dispatchers.resetMain()
        server.stop()
    }

    private suspend fun diaryEvents(home: HomeSDK): List<Pair<String, String?>> {
        val journal = home.journal.journalViewModel(DAY)
        val shown = withTimeout(WAIT_MILLIS) { journal.state.first { it.phase == JournalPhase.CONTENT } }
        journal.close()
        return shown.events.map { it.id to it.spaceId }
    }

    private suspend fun recordingRows(home: HomeSDK): Set<Pair<String, String?>> {
        val recordings = home.recordings.recordingsViewModel()
        val shown = withTimeout(WAIT_MILLIS) { recordings.state.first { it.phase == RecordingsPhase.CONTENT } }
        recordings.close()
        return shown.recordings.map { it.id to it.spaceId }.toSet()
    }

    private suspend fun approvals(home: HomeSDK) {
        val approvals = home.semp.approvalsViewModel(null, null)
        withTimeout(WAIT_MILLIS) { approvals.state.first { it.phase == SempApprovalsPhase.READY } }
        approvals.close()
    }

    @Test fun `without the screens of shared projects nothing of them is asked`() = runBlocking<Unit> {
        val home = HomeSDK(sessionStorage = storage, offersSpaces = false)

        assertEquals(listOf("own-event" to null), diaryEvents(home))
        assertEquals(setOf("own-recording" to null), recordingRows(home))
        approvals(home)

        assertTrue(
            server.asked.none { it.startsWith("/api/spaces") || it.startsWith("/api/shared-projects") },
            "${server.asked}",
        )
    }

    @Test fun `the diary's day and the recordings hold those of a shared project`() = runBlocking<Unit> {
        val home = HomeSDK(sessionStorage = storage, offersSpaces = true)

        assertEquals(listOf("own-event" to null, "shared-event" to SPACE), diaryEvents(home))
        assertEquals(setOf("own-recording" to null, "shared-recording" to SPACE), recordingRows(home))
    }
}
