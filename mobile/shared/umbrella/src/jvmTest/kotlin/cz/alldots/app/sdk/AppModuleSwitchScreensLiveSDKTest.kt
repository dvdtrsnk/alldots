package cz.alldots.app.sdk

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.AppModulesSettingsAction
import cz.alldots.app.presentation.AppModulesSettingsPhase
import cz.alldots.app.presentation.AppModulesSettingsViewModel
import cz.alldots.app.presentation.CollectionEffect
import cz.alldots.app.presentation.CollectionPhase
import cz.alldots.app.presentation.CollectionState
import cz.alldots.app.presentation.CollectionTarget
import cz.alldots.app.presentation.CollectionViewModel
import cz.alldots.app.presentation.ItemEffect
import cz.alldots.app.presentation.ItemPhase
import cz.alldots.app.presentation.ItemState
import cz.alldots.app.presentation.ItemViewModel
import cz.alldots.app.presentation.ProfilePhase
import cz.alldots.app.presentation.ProfileViewModel
import cz.alldots.app.presentation.ScreenViewModel
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.patch
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.Frame
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.ContinuationInterceptor
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val LIVE_WAIT_MILLIS = 10_000L
private const val SETTLE_MILLIS = 300L
private const val APP_MODULES_INVALIDATION = """{"type":"invalidate","scope":"appModules"}"""
private const val NAME = """[{"id":"name-id","key":"name","type":"title","name":"Name"}]"""
private const val BOOKS = """{"databaseId":"books-db","key":"books","name":"Books","properties":$NAME}"""
private const val PROJECTS = """{"databaseId":"projects-db","key":"projects","name":"Projects","properties":$NAME}"""
private const val BOOK = """{"id":"b1","databaseId":"books-db","properties":{"name":"Dune"}}"""
private const val PROJECT = """{"id":"pr1","databaseId":"projects-db","properties":{"name":"Alpha"}}"""
/** Books as the overview opens its row: by the id of its database, naming the module that owns it, without a key. */
private val BOOKS_BY_ID = CollectionTarget.Whole(null, "books-db", "books")
private const val TRASH_WITH_BOOKS = 5
private const val TRASH_WITHOUT_BOOKS = 1

private fun modules(on: Map<String, Boolean>) = """{"modules":[{"key":"books","enabled":${on["books"]}},
    {"key":"movies","enabled":${on["movies"]}},{"key":"recipes","enabled":${on["recipes"]}}]}"""

/**
 * The account summary, the app modules, the schema, the collections and the items of Books and Projects, and
 * `WS /api/sync` on the loopback interface, for a server whose Books app module is [booksOn]. While it is off the
 * server no longer answers the schema, the collection or the items of Books and counts less in the trash, as the real
 * one does. [holdNextSummary] and [holdNextSchema] keep the answer of the next read of the summary or of the schema at
 * the server until it is released.
 */
private class LiveSwitchServer {
    private val on = ConcurrentHashMap(mapOf("books" to true, "movies" to true, "recipes" to false))
    var booksOn: Boolean
        get() = on.getValue("books")
        set(value) {
            on["books"] = value
        }
    val summaryReads = AtomicInteger()
    val sockets = Channel<DefaultWebSocketServerSession>(Channel.UNLIMITED)
    @Volatile private var held: CompletableDeferred<Unit>? = null
    val heldArrived = CompletableDeferred<Unit>()
    @Volatile private var heldSchema: CompletableDeferred<Unit>? = null
    val heldSchemaArrived = CompletableDeferred<Unit>()
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        install(WebSockets)
        routing {
            get("/api/app-modules") { call.respondText(modules(on), ContentType.Application.Json) }
            patch("/api/app-modules") {
                val body = call.receiveText()
                for (key in on.keys) {
                    Regex(""""$key":\s*(true|false)""").find(body)?.let { on[key] = it.groupValues[1] == "true" }
                }
                call.respondText(modules(on), ContentType.Application.Json)
            }
            get("/api/schema") {
                heldSchema?.let { gate ->
                    heldSchema = null
                    heldSchemaArrived.complete(Unit)
                    gate.await()
                }
                val databases = if (booksOn) "$BOOKS,$PROJECTS" else PROJECTS
                call.respondText(
                    """{"tenant":{"timezone":"Europe/Prague","today":"2026-12-10"},"databases":[$databases]}""",
                    ContentType.Application.Json,
                )
            }
            get("/api/account/summary") {
                val trash = if (booksOn) TRASH_WITH_BOOKS else TRASH_WITHOUT_BOOKS
                summaryReads.incrementAndGet()
                held?.let { gate ->
                    held = null
                    heldArrived.complete(Unit)
                    gate.await()
                }
                call.respondText("""{"trashItems":$trash,"trashDatabases":0}""", ContentType.Application.Json)
            }
            post("/api/databases/books-db/query") {
                if (booksOn) {
                    call.respondText("""{"items":[$BOOK],"nextCursor":null}""", ContentType.Application.Json)
                } else {
                    call.respond(HttpStatusCode.NotFound, """{"error":"not_found"}""")
                }
            }
            post("/api/databases/projects-db/query") {
                call.respondText("""{"items":[$PROJECT],"nextCursor":null}""", ContentType.Application.Json)
            }
            get("/api/items/b1") {
                if (booksOn) {
                    call.respondText(BOOK, ContentType.Application.Json)
                } else {
                    call.respond(HttpStatusCode.NotFound, """{"error":"not_found"}""")
                }
            }
            get("/api/items/pr1") { call.respondText(PROJECT, ContentType.Application.Json) }
            get("/api/items/{id}/related") { call.respondText("[]", ContentType.Application.Json) }
            get("/api/items/{id}/page.md") { call.respond(HttpStatusCode.NotFound, """{"error":"not_found"}""") }
            webSocket("/api/sync") {
                sockets.send(this)
                for (ignored in incoming) Unit
            }
        }
    }.start(wait = false)

    fun holdNextSummary(): CompletableDeferred<Unit> = CompletableDeferred<Unit>().also { held = it }

    fun holdNextSchema(): CompletableDeferred<Unit> = CompletableDeferred<Unit>().also { heldSchema = it }

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

/** What a real [HomeSDK] shows of the Profile and of the screens of Books when the Books app module is switched. */
@OptIn(ExperimentalCoroutinesApi::class)
class AppModuleSwitchScreensLiveSDKTest {
    private val server = LiveSwitchServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val closers = mutableListOf<() -> Unit>()
    private val watching = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)

    /**
     * Runs [test] with its own thread as the main one, as in the apps: what a screen does and what the server answers
     * take turns there.
     */
    private fun onMain(test: suspend CoroutineScope.() -> Unit) = runBlocking {
        Dispatchers.setMain(coroutineContext[ContinuationInterceptor] as CoroutineDispatcher)
        test()
    }

    @AfterTest fun tearDown() {
        watching.cancel()
        closers.forEach { it() }
        Dispatchers.resetMain()
        server.stop()
    }

    private fun HomeSDK.owned(): HomeSDK = also { sdk -> closers += { sdk.sync.stop() } }

    private fun <T : ScreenViewModel<*, *, *>> T.owned(): T = also { closers += it::close }

    private suspend fun ProfileViewModel.showingTrash(count: Int) = withTimeout(LIVE_WAIT_MILLIS) {
        state.first { it.phase == ProfilePhase.CONTENT && it.figures?.trashCount == count }
    }

    private suspend fun AppModulesSettingsViewModel.showing(books: Boolean) = withTimeout(LIVE_WAIT_MILLIS) {
        state.first { state ->
            state.phase == AppModulesSettingsPhase.CONTENT &&
                state.modules.single { it.key == AppModuleKey.BOOKS }.enabled == books
        }
    }

    private suspend fun AppModulesSettingsViewModel.switchBooks(on: Boolean) {
        onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, on))
        showing(books = on)
    }

    private suspend fun CollectionViewModel.showingRows() = withTimeout(LIVE_WAIT_MILLIS) {
        state.first { it.phase == CollectionPhase.CONTENT }
    }

    private suspend fun ItemViewModel.showingItem() = withTimeout(LIVE_WAIT_MILLIS) {
        state.first { it.phase == ItemPhase.CONTENT }
    }

    /** Every state the collection published from now on: collected unconfined, so that none is conflated away. */
    private fun CollectionViewModel.recorded(): List<CollectionState> {
        val states = mutableListOf<CollectionState>()
        watching.launch { state.collect { states += it } }
        return states
    }

    private fun ItemViewModel.recorded(): List<ItemState> {
        val states = mutableListOf<ItemState>()
        watching.launch { state.collect { states += it } }
        return states
    }

    private suspend fun readsReach(count: Int) {
        withTimeout(LIVE_WAIT_MILLIS) { while (server.summaryReads.get() < count) delay(10) }
    }

    @Test fun `the open profile shows the new trash count after each switch of Books and an older read is dropped`() =
        onMain {
            val sdk = HomeSDK(sessionStorage = storage).owned()
            val profile = sdk.account.profileViewModel().owned()
            val settings = sdk.account.appModulesSettingsViewModel().owned()
            profile.showingTrash(TRASH_WITH_BOOKS)
            settings.showing(books = true)

            settings.switchBooks(on = false)
            profile.showingTrash(TRASH_WITHOUT_BOOKS)

            settings.switchBooks(on = true)
            profile.showingTrash(TRASH_WITH_BOOKS)

            // The read that follows this switch is held at the server and answered after the next one.
            val gate = server.holdNextSummary()
            settings.switchBooks(on = false)
            withTimeout(LIVE_WAIT_MILLIS) { server.heldArrived.await() }
            settings.switchBooks(on = true)
            profile.showingTrash(TRASH_WITH_BOOKS)
            gate.complete(Unit)
            delay(SETTLE_MILLIS)
            assertEquals(ProfilePhase.CONTENT, profile.state.value.phase)
            assertEquals(TRASH_WITH_BOOKS, profile.state.value.figures?.trashCount)
        }

    @Test fun `an appModules frame reloads the open profile with the trash count the server holds then`() =
        onMain {
            val sdk = HomeSDK(sessionStorage = storage).owned()
            val profile = sdk.account.profileViewModel().owned()
            profile.showingTrash(TRASH_WITH_BOOKS)
            sdk.sync.start()
            val socket = withTimeout(LIVE_WAIT_MILLIS) { server.sockets.receive() }
            // The connect raised every topic, which read the summary again; nothing but a frame reads it after that.
            readsReach(2)
            delay(SETTLE_MILLIS)
            val reads = server.summaryReads.get()
            server.booksOn = false

            socket.send(Frame.Text(APP_MODULES_INVALIDATION))
            profile.showingTrash(TRASH_WITHOUT_BOOKS)
            assertTrue(server.summaryReads.get() > reads)

            server.booksOn = true
            socket.send(Frame.Text(APP_MODULES_INVALIDATION))
            profile.showingTrash(TRASH_WITH_BOOKS)
        }

    @Test fun `switching Books off here closes its collection and item and leaves those of Projects`() =
        onMain {
            val sdk = HomeSDK(sessionStorage = storage).owned()
            val settings = sdk.account.appModulesSettingsViewModel().owned()
            val books = sdk.collections.collectionViewModel(BOOKS_BY_ID).owned()
            val book = sdk.collections.itemViewModel("b1", "books").owned()
            val projects = sdk.collections.collectionViewModel(CollectionTarget.Whole("projects", null)).owned()
            val project = sdk.collections.itemViewModel("pr1", "projects").owned()
            books.showingRows()
            book.showingItem()
            projects.showingRows()
            project.showingItem()
            settings.showing(books = true)
            val bookStates = books.recorded()
            val itemStates = book.recorded()

            settings.switchBooks(on = false)

            assertEquals(CollectionEffect.Close, withTimeout(LIVE_WAIT_MILLIS) { books.effects.first() })
            assertEquals(ItemEffect.Close, withTimeout(LIVE_WAIT_MILLIS) { book.effects.first() })
            delay(SETTLE_MILLIS)
            assertEquals(CollectionState(), books.state.value)
            assertEquals(ItemState(deleted = true), book.state.value)
            assertTrue(bookStates.none { it.phase == CollectionPhase.ERROR || it.failure != null })
            assertTrue(itemStates.none { it.phase == ItemPhase.ERROR || it.failure != null })
            assertEquals(CollectionPhase.CONTENT, projects.state.value.phase)
            assertEquals(ItemPhase.CONTENT, project.state.value.phase)
            books.close()
            book.close()
            projects.close()
            project.close()
            // The one Close was taken above, so a second would be all that is left.
            assertEquals(emptyList(), books.effects.toList())
            assertEquals(emptyList(), book.effects.toList())
            assertEquals(emptyList(), projects.effects.toList())
            assertEquals(emptyList(), project.effects.toList())
        }

    @Test fun `an appModules frame closes the collection and item of Books that are open`() = onMain {
        val sdk = HomeSDK(sessionStorage = storage).owned()
        val books = sdk.collections.collectionViewModel(BOOKS_BY_ID).owned()
        val book = sdk.collections.itemViewModel("b1", "books").owned()
        books.showingRows()
        book.showingItem()
        sdk.sync.start()
        val socket = withTimeout(LIVE_WAIT_MILLIS) { server.sockets.receive() }
        delay(SETTLE_MILLIS)
        val bookStates = books.recorded()
        val itemStates = book.recorded()
        server.booksOn = false

        socket.send(Frame.Text(APP_MODULES_INVALIDATION))

        assertEquals(CollectionEffect.Close, withTimeout(LIVE_WAIT_MILLIS) { books.effects.first() })
        assertEquals(ItemEffect.Close, withTimeout(LIVE_WAIT_MILLIS) { book.effects.first() })
        delay(SETTLE_MILLIS)
        assertTrue(bookStates.none { it.phase == CollectionPhase.ERROR || it.failure != null })
        assertTrue(itemStates.none { it.phase == ItemPhase.ERROR || it.failure != null })
        assertEquals(CollectionState(), books.state.value)
        assertEquals(ItemState(deleted = true), book.state.value)
        books.close()
        book.close()
        // The one Close of each was taken above, so a second would be all that is left.
        assertEquals(emptyList(), books.effects.toList())
        assertEquals(emptyList(), book.effects.toList())
    }

    @Test fun `a collection of Books opened by its id leaves when Books goes off while its schema read is held`() =
        onMain {
            val sdk = HomeSDK(sessionStorage = storage).owned()
            val settings = sdk.account.appModulesSettingsViewModel().owned()
            settings.showing(books = true)
            val gate = server.holdNextSchema()
            val books = sdk.collections.collectionViewModel(BOOKS_BY_ID).owned()
            withTimeout(LIVE_WAIT_MILLIS) { server.heldSchemaArrived.await() }
            val bookStates = books.recorded()

            settings.switchBooks(on = false)
            // The switch shows at once; the held read is released only when the server holds Books off and the window
            // has the list that says so, so what it answers is the schema without Books.
            withTimeout(LIVE_WAIT_MILLIS) { while (server.booksOn) delay(10) }
            delay(SETTLE_MILLIS)
            assertTrue(books.state.value.phase == CollectionPhase.LOADING)
            gate.complete(Unit)

            assertEquals(CollectionEffect.Close, withTimeout(LIVE_WAIT_MILLIS) { books.effects.first() })
            delay(SETTLE_MILLIS)
            assertEquals(CollectionState(), books.state.value)
            assertTrue(bookStates.none { it.phase == CollectionPhase.ERROR || it.failure != null })
            books.close()
            assertEquals(emptyList(), books.effects.toList())
        }

    @Test fun `a collection of Books opened while Books is on stays when Movies is switched off`() =
        onMain {
            val sdk = HomeSDK(sessionStorage = storage).owned()
            val settings = sdk.account.appModulesSettingsViewModel().owned()
            val books = sdk.collections.collectionViewModel(CollectionTarget.Whole("books", null)).owned()
            books.showingRows()
            settings.showing(books = true)

            settings.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.MOVIES, false))
            delay(SETTLE_MILLIS)

            assertEquals(CollectionPhase.CONTENT, books.state.value.phase)
            books.close()
            assertEquals(emptyList(), books.effects.toList())
        }
}
