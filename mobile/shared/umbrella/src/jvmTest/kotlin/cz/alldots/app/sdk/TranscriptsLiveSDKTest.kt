package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.ScreenViewModel
import io.ktor.http.ContentType
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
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
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertFalse

private const val LIVE_WAIT_MILLIS = 10_000L
private const val APP_MODULES_INVALIDATION = """{"type":"invalidate","scope":"appModules"}"""

private fun modules(transcripts: Boolean) =
    """{"modules":[{"key":"books","enabled":true},{"key":"transcripts","enabled":$transcripts}]}"""

/**
 * `GET /api/app-modules` and `WS /api/sync` on the loopback interface, for a server whose Transcripts app module is
 * [transcripts]. It answers nothing else, so the screens that read their data end in an error, which does not change
 * whether they show what belongs to Transcripts.
 */
private class LiveTranscriptsServer {
    @Volatile var transcripts = false
    val sockets = Channel<DefaultWebSocketServerSession>(Channel.UNLIMITED)
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        install(WebSockets)
        routing {
            get("/api/app-modules") { call.respondText(modules(transcripts), ContentType.Application.Json) }
            webSocket("/api/sync") {
                sockets.send(this)
                for (ignored in incoming) Unit
            }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/** What the Overview, the Journal, the status of Semp and the page of an event of a real [HomeSDK] show of Transcripts. */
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

    private fun <T : ScreenViewModel<*, *, *>> T.owned(): T = also { closers += it::close }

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
}
