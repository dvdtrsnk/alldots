package cz.alldots.app.sdk

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.AppModuleSwitch
import cz.alldots.app.presentation.AppModulesSettingsPhase
import cz.alldots.app.presentation.AppModulesSettingsViewModel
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test

private const val LIVE_WAIT_MILLIS = 10_000L
private const val BOOKS_OFF = """{"modules":[{"key":"books","enabled":false},{"key":"movies","enabled":true},
    {"key":"recipes","enabled":false}]}"""
private const val BOOKS_ON = """{"modules":[{"key":"books","enabled":true},{"key":"movies","enabled":true},
    {"key":"recipes","enabled":false}]}"""
private const val APP_MODULES_INVALIDATION = """{"type":"invalidate","scope":"appModules"}"""

/**
 * `GET /api/app-modules`, `GET /api/schema` and `WS /api/sync` on the loopback interface. [modules] is what the next
 * read answers; [reads] counts the reads of `/api/app-modules`.
 */
private class LiveModulesServer {
    @Volatile var modules = BOOKS_OFF
    val reads = AtomicInteger()
    val sockets = Channel<DefaultWebSocketServerSession>(Channel.UNLIMITED)
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        install(WebSockets)
        routing {
            get("/api/app-modules") {
                // Decided before the read is counted, so a read that the test saw counted answers what was set then.
                val answer = modules
                reads.incrementAndGet()
                call.respondText(answer, ContentType.Application.Json)
            }
            get("/api/schema") { call.respondText("""{"databases":[]}""", ContentType.Application.Json) }
            webSocket("/api/sync") {
                sockets.send(this)
                for (ignored in incoming) Unit
            }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/** The app modules settings of a real [HomeSDK] over a real server and a real sync socket on the loopback interface. */
@OptIn(ExperimentalCoroutinesApi::class)
class AppModulesLiveSDKTest {
    private val server = LiveModulesServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val dataDirectory = Files.createTempDirectory("alldots-app-modules-live").toFile()
    private val closers = mutableListOf<() -> Unit>()

    @BeforeTest fun installMain() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @AfterTest fun tearDown() {
        closers.forEach { it() }
        Dispatchers.resetMain()
        server.stop()
        dataDirectory.deleteRecursively()
    }

    private fun open(sdk: HomeSDK): AppModulesSettingsViewModel {
        val viewModel = sdk.account.appModulesSettingsViewModel()
        closers += {
            viewModel.close()
            sdk.sync.stop()
        }
        return viewModel
    }

    private suspend fun AppModulesSettingsViewModel.showing(books: Boolean) = withTimeout(LIVE_WAIT_MILLIS) {
        state.first { state ->
            state.phase == AppModulesSettingsPhase.CONTENT &&
                state.modules == listOf(
                    AppModuleSwitch(AppModuleKey.BOOKS, books),
                    AppModuleSwitch(AppModuleKey.MOVIES, true),
                    AppModuleSwitch(AppModuleKey.RECIPES, false),
                )
        }
    }

    private suspend fun readsReach(count: Int) {
        withTimeout(LIVE_WAIT_MILLIS) { while (server.reads.get() < count) delay(10) }
    }

    @Test fun `an appModules frame reloads the settings that are open without a tap`() = runBlocking<Unit> {
        val sdk = HomeSDK(sessionStorage = storage)
        val settings = open(sdk)
        settings.showing(books = false)
        sdk.sync.start()
        val socket = withTimeout(LIVE_WAIT_MILLIS) { server.sockets.receive() }
        // The connect raised every topic, which read the list again; nothing but the frame reads it after that.
        readsReach(2)
        server.modules = BOOKS_ON

        socket.send(Frame.Text(APP_MODULES_INVALIDATION))

        settings.showing(books = true)
        readsReach(3)
    }

    @Test fun `a switch made while this window had no socket shows once the kept answer was read again behind`() =
        runBlocking<Unit> {
            val sdk = HomeSDK(sessionStorage = storage, dataDirectory = dataDirectory.path)
            val settings = open(sdk)
            settings.showing(books = false)
            // Another device switched Books on while this window was away; no frame tells it.
            server.modules = BOOKS_ON

            sdk.sync.start()

            // The connect reads the list again and is answered with the answer kept before, at once; the server's
            // answer read behind it differs, and the offline layer tells the windows.
            settings.showing(books = true)
        }
}
