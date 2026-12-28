package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.RecordingsEffect
import cz.alldots.app.presentation.RecordingsPhase
import cz.alldots.app.presentation.RecordingsState
import cz.alldots.app.presentation.ScreenViewModel
import cz.alldots.app.presentation.SempStatusPhase
import cz.alldots.app.presentation.SempStatusState
import cz.alldots.app.presentation.TranscriptEffect
import cz.alldots.app.presentation.TranscriptPhase
import cz.alldots.app.presentation.TranscriptState
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.routing
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.Frame
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

private const val LIVE_WAIT_MILLIS = 10_000L
private const val APP_MODULES_INVALIDATION = """{"type":"invalidate","scope":"appModules"}"""

private const val RECORDINGS_LIST = """{"transcripts":[{"id":"tr-1","displayName":"Client meeting","status":"done"}]}"""
private const val TRANSCRIPT = """{"id":"tr-1","displayName":"Client meeting"}"""

private fun modules(transcripts: Boolean, books: Boolean) =
    """{"modules":[{"key":"books","enabled":$books},{"key":"transcripts","enabled":$transcripts}]}"""

/**
 * The status of Semp as the server gives it: a transcription problem, a failing `transcription` service and a resolved
 * row of it while Transcripts is on, and none of them once it is off.
 */
private fun sempStatus(transcripts: Boolean): String {
    val problem = """{"id":"t1","category":"transcription","severity":"critical","title":"Transcription failed",""" +
        """"text":"Transcription of Client meeting needs attention.","shortText":"Needs attention"}"""
    val resolved = """{"id":"r1","resolutionTitle":"Transcription of Client meeting needs attention.",""" +
        """"resolvedAt":"2026-10-20T17:00:00.000Z"}"""
    val state = if (transcripts) """"state":"error","since":"2026-10-21T09:10:00.000Z"""" else """"state":"ok""""
    val service = """{"key":"transcription","name":"Transcription",$state}"""
    val problems = if (transcripts) problem else ""
    val resolvedRecent = if (transcripts) resolved else ""
    return """{"activeCount":${if (transcripts) 1 else 0},"services":[$service],""" +
        """"problems":[$problems],"resolvedRecent":[$resolvedRecent]}"""
}

/**
 * `GET /api/app-modules`, `GET /api/semp-status`, `WS /api/sync`, the list of the recordings and one transcript on the
 * loopback interface, for a server whose Transcripts app module is [transcripts] and whose Books app module is [books].
 * The recordings routes answer not found while Transcripts is off, as the server does. It answers nothing else, so the
 * other screens that read their data end in an error, which does not change whether they show what belongs to
 * Transcripts.
 */
private class LiveTranscriptsServer {
    @Volatile var transcripts = false
    @Volatile var books = true
    val modulesReads = AtomicInteger()
    val sockets = Channel<DefaultWebSocketServerSession>(Channel.UNLIMITED)
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        install(WebSockets)
        routing {
            get("/api/app-modules") {
                modulesReads.incrementAndGet()
                call.respondText(modules(transcripts, books), ContentType.Application.Json)
            }
            get("/api/semp-status") { call.respondText(sempStatus(transcripts), ContentType.Application.Json) }
            get("/api/transcripts") {
                if (transcripts) call.respondText(RECORDINGS_LIST, ContentType.Application.Json)
                else call.respond(HttpStatusCode.NotFound)
            }
            get("/api/transcripts/tr-1") {
                if (transcripts) call.respondText(TRANSCRIPT, ContentType.Application.Json)
                else call.respond(HttpStatusCode.NotFound)
            }
            webSocket("/api/sync") {
                sockets.send(this)
                for (ignored in incoming) Unit
            }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/**
 * What the Overview, the Journal, the status of Semp and the page of an event of a real [HomeSDK] show of Transcripts,
 * and that the recordings and a transcript that are open leave when it is switched off.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class TranscriptsLiveSDKTest {
    private val server = LiveTranscriptsServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val closers = mutableListOf<() -> Unit>()

    @BeforeTest fun installMain() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @AfterTest fun tearDown() {
        closers.forEach { it() }
        Dispatchers.resetMain()
        server.stop()
    }

    private fun <T : ScreenViewModel<*, *, *>> T.owned(): T = also { screen -> closers += { screen.closeAndJoin() } }

    @Test fun `an appModules frame shows and hides Transcripts on every screen that has them`() = runBlocking<Unit> {
        val sdk = HomeSDK(sessionStorage = storage).also { closers += { it.sync.stop() } }
        val overview = sdk.overviewViewModel().owned()
        val journal = sdk.journal.journalViewModel("2026-12-10").owned()
        val status = sdk.semp.statusViewModel().owned()
        val meeting = sdk.recordings.meetingViewModel("ev-1").owned()
        // No list is loaded yet: Transcripts count as off on every screen.
        assertFalse(overview.state.value.transcriptsEnabled)
        assertFalse(journal.state.value.transcriptsEnabled)
        assertFalse(status.state.value.transcriptsEnabled)
        assertFalse(meeting.state.value.transcriptsEnabled)

        // The list the connect loads is the one the screens learn Transcripts from.
        server.transcripts = true
        sdk.sync.start()
        val socket = withTimeout(LIVE_WAIT_MILLIS) { server.sockets.receive() }
        withTimeout(LIVE_WAIT_MILLIS) {
            overview.state.first { it.transcriptsEnabled }
            journal.state.first { it.transcriptsEnabled }
            status.state.first { it.transcriptsEnabled }
            meeting.state.first { it.transcriptsEnabled }
        }

        server.transcripts = false
        socket.send(Frame.Text(APP_MODULES_INVALIDATION))
        withTimeout(LIVE_WAIT_MILLIS) {
            overview.state.first { !it.transcriptsEnabled }
            journal.state.first { !it.transcriptsEnabled }
            status.state.first { !it.transcriptsEnabled }
            meeting.state.first { !it.transcriptsEnabled }
        }

        server.transcripts = true
        socket.send(Frame.Text(APP_MODULES_INVALIDATION))
        withTimeout(LIVE_WAIT_MILLIS) {
            overview.state.first { it.transcriptsEnabled }
            journal.state.first { it.transcriptsEnabled }
            status.state.first { it.transcriptsEnabled }
            meeting.state.first { it.transcriptsEnabled }
        }
    }

    @Test fun `the open status of Semp loses what belongs to Transcripts when it is switched off and gets it back`() =
        runBlocking<Unit> {
            server.transcripts = true
            val sdk = HomeSDK(sessionStorage = storage).also { closers += { it.sync.stop() } }
            val status = sdk.semp.statusViewModel().owned()
            sdk.sync.start()
            val socket = withTimeout(LIVE_WAIT_MILLIS) { server.sockets.receive() }
            withTimeout(LIVE_WAIT_MILLIS) { status.state.first { it.transcriptsEnabled && it.showsTranscription() } }

            server.transcripts = false
            socket.send(Frame.Text(APP_MODULES_INVALIDATION))
            withTimeout(LIVE_WAIT_MILLIS) { status.state.first { !it.transcriptsEnabled && !it.showsTranscription() } }

            server.transcripts = true
            socket.send(Frame.Text(APP_MODULES_INVALIDATION))
            withTimeout(LIVE_WAIT_MILLIS) { status.state.first { it.transcriptsEnabled && it.showsTranscription() } }
        }

    /** Whether the status shows the problem of a transcription, the service failing and the problem resolved. */
    private fun SempStatusState.showsTranscription() = phase == SempStatusPhase.READY &&
        issues.any { it.category == "transcription" } &&
        services.any { it.key == "transcription" && it.failingSince != null } &&
        resolved.any { it.id == "r1" }

    @Test fun `an appModules frame that switches Transcripts off closes the open recordings and transcript`() =
        runBlocking<Unit> {
            server.transcripts = true
            val sdk = HomeSDK(sessionStorage = storage).also { closers += { it.sync.stop() } }
            val overview = sdk.overviewViewModel().owned()
            sdk.sync.start()
            val socket = withTimeout(LIVE_WAIT_MILLIS) { server.sockets.receive() }
            withTimeout(LIVE_WAIT_MILLIS) { overview.state.first { it.transcriptsEnabled } }
            val recordings = sdk.recordings.recordingsViewModel().owned()
            val transcript = sdk.recordings.transcriptViewModel("tr-1").owned()
            withTimeout(LIVE_WAIT_MILLIS) {
                recordings.state.first { it.phase == RecordingsPhase.CONTENT && it.recordings.isNotEmpty() }
                transcript.state.first { it.phase == TranscriptPhase.CONTENT }
            }

            // A frame about another app module leaves both open. The second frame is read only once the first is done.
            val reads = server.modulesReads.get()
            server.books = false
            socket.send(Frame.Text(APP_MODULES_INVALIDATION))
            socket.send(Frame.Text(APP_MODULES_INVALIDATION))
            withTimeout(LIVE_WAIT_MILLIS) { while (server.modulesReads.get() < reads + 2) delay(10) }
            assertFalse(recordings.isClosed)
            assertFalse(transcript.isClosed)

            server.transcripts = false
            socket.send(Frame.Text(APP_MODULES_INVALIDATION))
            withTimeout(LIVE_WAIT_MILLIS) {
                assertEquals(listOf<RecordingsEffect>(RecordingsEffect.Close), recordings.effects.toList())
                assertEquals(listOf<TranscriptEffect>(TranscriptEffect.Close), transcript.effects.toList())
            }
            assertEquals(RecordingsState(RecordingsPhase.CONTENT), recordings.state.value)
            assertEquals(TranscriptState(), transcript.state.value)
        }
}
