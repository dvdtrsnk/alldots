package cz.alldots.app.sdk

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.AppModuleSwitch
import cz.alldots.app.presentation.AppModulesSettingsPhase
import cz.alldots.app.presentation.AppModulesSettingsViewModel
import cz.alldots.app.presentation.CollectionPhase
import cz.alldots.app.presentation.CollectionTarget
import cz.alldots.app.presentation.CollectionViewModel
import cz.alldots.app.presentation.OverviewPhase
import cz.alldots.app.presentation.OverviewViewModel
import io.ktor.http.ContentType
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.post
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
import kotlin.test.assertEquals

private const val LIVE_WAIT_MILLIS = 10_000L
private const val BOOKS_OFF = """{"modules":[{"key":"books","enabled":false},{"key":"movies","enabled":true},
    {"key":"recipes","enabled":false}]}"""
private const val BOOKS_ON = """{"modules":[{"key":"books","enabled":true},{"key":"movies","enabled":true},
    {"key":"recipes","enabled":false}]}"""
private const val APP_MODULES_INVALIDATION = """{"type":"invalidate","scope":"appModules"}"""
private const val WITHOUT_DATABASES = """{"tenant":{"timezone":"Europe/Prague","today":"2026-12-10"},"databases":[]}"""
private const val WITH_BOOKS_DATABASE = """{"tenant":{"timezone":"Europe/Prague","today":"2026-12-10"},
    "databases":[{"databaseId":"books-db","key":"books","name":"Books"}]}"""
private const val NO_ITEMS = """{"items":[],"nextCursor":null}"""
private const val OVERVIEW_WITH_RECIPES = """{"inboxPending":0,"mailUnread":0,"problemCount":0,"collections":[
    {"databaseId":"books-db","ownerModuleId":"books"},{"databaseId":"recipes-db","ownerModuleId":"recipes"}]}"""
private const val OVERVIEW_WITHOUT_RECIPES = """{"inboxPending":0,"mailUnread":0,"problemCount":0,"collections":[
    {"databaseId":"books-db","ownerModuleId":"books"}]}"""
private const val DATABASES_WITH_RECIPES = """{"databases":[
    {"id":"projects-db","key":"projects","name":"Projects"},
    {"id":"books-db","key":"books","name":"Books","ownerModuleId":"books","overviewOrder":1},
    {"id":"recipes-db","key":"recipes","name":"Recipes","ownerModuleId":"recipes","overviewOrder":2}]}"""
private const val DATABASES_WITHOUT_RECIPES = """{"databases":[
    {"id":"projects-db","key":"projects","name":"Projects"},
    {"id":"books-db","key":"books","name":"Books","ownerModuleId":"books","overviewOrder":1}]}"""

/**
 * `GET /api/app-modules`, `GET /api/schema`, the overview with the databases it names, the query of a database and
 * `WS /api/sync` on the loopback interface. [modules] is what the next read answers and [schema] what the next read of
 * the schema does; [reads] counts the reads of `/api/app-modules` and [overviewReads] those of `/api/overview`.
 * [recipesShown] puts the Recipes collection into the overview and the list of databases, or takes it out of both, as
 * the server does while the Recipes app module is on or off.
 */
private class LiveModulesServer {
    @Volatile var modules = BOOKS_OFF
    @Volatile var schema = WITHOUT_DATABASES
    @Volatile private var overview = OVERVIEW_WITH_RECIPES
    @Volatile private var databases = DATABASES_WITH_RECIPES
    val reads = AtomicInteger()
    val overviewReads = AtomicInteger()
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
            get("/api/schema") { call.respondText(schema, ContentType.Application.Json) }
            get("/api/overview") {
                val answer = overview
                overviewReads.incrementAndGet()
                call.respondText(answer, ContentType.Application.Json)
            }
            get("/api/databases") { call.respondText(databases, ContentType.Application.Json) }
            post("/api/databases/{id}/query") { call.respondText(NO_ITEMS, ContentType.Application.Json) }
            webSocket("/api/sync") {
                sockets.send(this)
                for (ignored in incoming) Unit
            }
        }
    }.start(wait = false)

    fun recipesShown(shown: Boolean) {
        databases = if (shown) DATABASES_WITH_RECIPES else DATABASES_WITHOUT_RECIPES
        // The overview is set last: a read that sees it new has seen the databases new too.
        overview = if (shown) OVERVIEW_WITH_RECIPES else OVERVIEW_WITHOUT_RECIPES
    }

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

    private fun open(sdk: HomeSDK, target: CollectionTarget): CollectionViewModel {
        val viewModel = sdk.collections.collectionViewModel(target)
        closers += viewModel::close
        return viewModel
    }

    private suspend fun CollectionViewModel.settled() =
        withTimeout(LIVE_WAIT_MILLIS) { state.first { it.phase != CollectionPhase.LOADING } }

    private suspend fun readsReach(count: Int) {
        withTimeout(LIVE_WAIT_MILLIS) { while (server.reads.get() < count) delay(10) }
    }

    private suspend fun overviewReadsReach(count: Int) {
        withTimeout(LIVE_WAIT_MILLIS) { while (server.overviewReads.get() < count) delay(10) }
    }

    private fun openOverview(sdk: HomeSDK): OverviewViewModel {
        val viewModel = sdk.overviewViewModel()
        closers += viewModel::close
        return viewModel
    }

    private suspend fun OverviewViewModel.showing(collections: List<String>) = withTimeout(LIVE_WAIT_MILLIS) {
        state.first { state ->
            state.phase == OverviewPhase.CONTENT && state.collections.map { it.name } == collections
        }
    }

    @Test fun `an appModules frame reloads the settings that are open without a tap`() = runBlocking<Unit> {
        val sdk = HomeSDK(sessionStorage = storage)
        val settings = open(sdk)
        settings.showing(books = false)
        sdk.sync.start()
        val socket = withTimeout(LIVE_WAIT_MILLIS) { server.sockets.receive() }
        // The connect raised every topic, which read the list again, and read it from the server itself to load it;
        // nothing but the frame reads it after that.
        readsReach(3)
        server.modules = BOOKS_ON

        socket.send(Frame.Text(APP_MODULES_INVALIDATION))

        settings.showing(books = true)
        readsReach(4)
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

    @Test fun `a collection opened after the frame of a switch sees the database the switch opened`() =
        runBlocking<Unit> {
            val sdk = HomeSDK(sessionStorage = storage)
            // Books is off: the schema lacks it, and the window keeps that schema for the screens that open next.
            val closed = open(sdk, CollectionTarget.Whole("books", null)).settled()
            assertEquals(CollectionPhase.ERROR, closed.phase)
            assertEquals(FailureKind.NOT_FOUND, closed.failure)
            val settings = open(sdk)
            settings.showing(books = false)
            sdk.sync.start()
            val socket = withTimeout(LIVE_WAIT_MILLIS) { server.sockets.receive() }
            readsReach(3)
            server.schema = WITH_BOOKS_DATABASE
            server.modules = BOOKS_ON

            socket.send(Frame.Text(APP_MODULES_INVALIDATION))

            // The settings read the list again once the frame was handled, and nothing but the frame made them.
            settings.showing(books = true)
            readsReach(4)
            val opened = open(sdk, CollectionTarget.Whole("books", null)).settled()
            assertEquals(CollectionPhase.EMPTY, opened.phase)
        }

    @Test fun `an appModules frame takes a collection out of the open overview and the next one puts it back`() =
        runBlocking<Unit> {
            val sdk = HomeSDK(sessionStorage = storage)
            val overview = openOverview(sdk)
            overview.showing(listOf("Books", "Recipes"))
            sdk.sync.start()
            val socket = withTimeout(LIVE_WAIT_MILLIS) { server.sockets.receive() }
            // The connect raised every topic, which read the overview again; nothing but a frame reads it after that.
            overviewReadsReach(2)
            server.recipesShown(false)

            // Recipes was switched off, here or on another device.
            socket.send(Frame.Text(APP_MODULES_INVALIDATION))

            overview.showing(listOf("Books"))
            overviewReadsReach(3)
            server.recipesShown(true)

            socket.send(Frame.Text(APP_MODULES_INVALIDATION))

            overview.showing(listOf("Books", "Recipes"))
            overviewReadsReach(4)
        }
}
