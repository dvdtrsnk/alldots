package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.data.OfflineLayer
import cz.alldots.app.presentation.ItemAction
import cz.alldots.app.presentation.ItemPhase
import cz.alldots.app.presentation.ItemViewModel
import cz.alldots.app.presentation.PageStatus
import cz.alldots.app.presentation.PageView
import cz.alldots.app.presentation.SessionPhase
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
import io.ktor.server.response.header
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.Frame
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import java.io.File
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val SPACE = "eeeeeeee-4444-4444-8444-eeeeeeeeeeee"
private const val PROJECT = "50000000-0000-4000-8000-000000000001"
private const val TASK = "50000000-0000-4000-8000-000000000002"
private const val WAIT_MILLIS = 20_000L
private const val SHOWN = "one\n\ntwo\n\nthree"
private val SPACE_ROUTE = Regex("^/api/spaces/$SPACE(/api/.*)$")

private const val SCHEMA = """{"tenant":{"timezone":"UTC","today":"2026-12-31"},"databases":[""" +
    """{"databaseId":"db-tasks","key":"tasks","name":"tasks",""" +
    """"properties":[{"id":"id-name","key":"name","name":"name","type":"title","config":{}}]}]}"""

private const val TASK_BODY =
    """{"id":"$TASK","databaseId":"db-tasks","version":"1","properties":{"name":"Task"}}"""

/**
 * A server holding one page of one item, which takes a new page only at its current version and tells every connected
 * device of it. [cutOff] devices get no answer they can use.
 */
private class OnePageServer(private val shared: Boolean) {
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    val cutOff = CopyOnWriteArrayList<String>()
    private val sockets = CopyOnWriteArrayList<DefaultWebSocketServerSession>()

    @Volatile var page = SHOWN
        private set

    @Volatile private var version = 1

    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        install(WebSockets)
        routing {
            webSocket("/api/sync") {
                sockets += this
                try {
                    for (ignored in incoming) Unit
                } finally {
                    sockets -= this
                }
            }
            route("{...}") { handle { call.answer() } }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)

    val connected: Int get() = sockets.size

    private suspend fun ApplicationCall.answer() {
        if (cutOff.any { request.headers[HttpHeaders.Authorization].orEmpty().endsWith(it) }) {
            return json("{}", HttpStatusCode.ServiceUnavailable)
        }
        val match = SPACE_ROUTE.matchEntire(request.path())
        val path = match?.groupValues?.get(1) ?: request.path()
        val here = shared == (match != null)
        when {
            here && path == "/api/items/$TASK/page.md" && request.httpMethod.value == "PUT" -> write()
            here && path == "/api/items/$TASK/page.md" -> {
                response.header(HttpHeaders.ETag, "\"v$version\"")
                respondText(page, ContentType.Text.Plain)
            }
            else -> body(path, match != null)?.let { json(it) }
                ?: json("""{"error":{"code":"not_found","message":"No"}}""", HttpStatusCode.NotFound)
        }
    }

    private suspend fun ApplicationCall.write() {
        val text = receiveText()
        val taken = synchronized(this@OnePageServer) {
            (request.headers[HttpHeaders.IfMatch] == "\"v$version\"").also {
                if (it) {
                    page = text
                    version++
                }
            }
        }
        if (!taken) return json("{}", HttpStatusCode.PreconditionFailed)
        response.header(HttpHeaders.ETag, "\"v$version\"")
        json("""{"trashedPages":[]}""")
        val space = if (shared) """"spaceId":"$SPACE",""" else ""
        sockets.forEach { socket ->
            socket.send(
                Frame.Text(
                    """{"type":"invalidate",$space"scope":"item","databaseId":"db-tasks","itemId":"$TASK",""" +
                        """"op":"update","updatedAt":"2026-12-31T10:00:0${version % 10}Z"}""",
                ),
            )
        }
    }

    private fun body(path: String, inSpace: Boolean): String? = when {
        path == "/api/auth/session" -> """{"user":{"id":"me","email":"me@example.com","locale":"en","role":"member"}}"""
        path == "/api/spaces" -> if (shared) {
            """{"spaces":[{"id":"$SPACE","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                """"project":{"id":"$PROJECT","name":"Cottage"}}]}"""
        } else {
            """{"spaces":[]}"""
        }
        path == "/api/schema" -> SCHEMA
        path == "/api/sync/changes" -> """{"cursor":"1","reset":false,"changes":[]}"""
        path == "/api/shared-projects/copies" -> """{"copies":[]}"""
        path == "/api/items/$TASK" && shared == inSpace -> TASK_BODY
        path.endsWith("/related") -> "[]"
        else -> null
    }

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)
}

/** "Edit" of an item's page on two devices, over the real screens, repositories and kept data. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemPageTwoWritersLiveSDKTest {
    private val servers = mutableListOf<OnePageServer>()
    private val directories = mutableListOf<File>()
    private val devices = mutableListOf<Device>()

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        shutDown()
        Dispatchers.resetMain()
    }

    private fun shutDown() {
        runBlocking { devices.forEach { it.close() } }
        devices.clear()
        servers.forEach { it.stop() }
        servers.clear()
        directories.forEach { it.deleteRecursively() }
        directories.clear()
    }

    private suspend fun until(what: String, condition: () -> Boolean) {
        val met = runCatching { withTimeout(WAIT_MILLIS) { while (!condition()) delay(20) } }
        check(met.isSuccess) { "never: $what" }
    }

    /** One signed-in device of [name] with its own kept data. */
    private inner class Device(private val server: OnePageServer, val name: String, private val shared: Boolean) {
        private val data = Files.createTempDirectory("page-$name").toFile().also { directories += it }
        private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok-$name")) }
        private val sdk = HomeSDK(sessionStorage = storage, dataDirectory = data.path)
        private val screens = mutableListOf<ItemViewModel>()
        private val session = sdk.sessionViewModel()

        suspend fun signIn() {
            withTimeout(WAIT_MILLIS) { session.state.first { it.phase == SessionPhase.SIGNED_IN } }
        }

        suspend fun connect() {
            val before = server.connected
            sdk.sync.start()
            until("$name connected") { server.connected > before }
        }

        suspend fun open(): ItemViewModel {
            val factory = if (shared) sdk.space(SPACE).collections else sdk.collections
            val screen = factory.itemViewModel(TASK, "tasks").also { screens += it }
            withTimeout(WAIT_MILLIS) {
                screen.state.first { it.phase == ItemPhase.CONTENT && it.page.status == PageStatus.READY }
            }
            return screen
        }

        suspend fun close() {
            screens.forEach { it.closeAndJoin() }
            session.closeAndJoin()
            sdk.sync.stopAndJoin()
            OfflineLayer.shared(data.path).closeForTesting()
        }
    }

    private suspend fun device(server: OnePageServer, name: String, shared: Boolean) =
        Device(server, name, shared).also {
            devices += it
            it.signIn()
        }

    /** Saves [text] from the sheet that was opened with [opened], and waits for the answer. */
    private suspend fun ItemViewModel.save(opened: PageView, text: String) {
        onAction(ItemAction.Page.Save(text, opened.version, opened.markdown))
        withTimeout(WAIT_MILLIS) { state.first { it.page.status != PageStatus.SAVING } }
    }

    private suspend fun ItemViewModel.shows(text: String) {
        val met = runCatching {
            withTimeout(WAIT_MILLIS) { state.first { it.page.status == PageStatus.READY && it.page.markdown == text } }
        }
        check(met.isSuccess) { "never: shows $text, holds ${state.value.page}" }
    }

    /** Both forms of the item: of a shared project, and the person's own on two devices. */
    private fun both(test: suspend (server: OnePageServer, shared: Boolean) -> Unit) = runBlocking {
        listOf(true, false).forEach { shared ->
            test(OnePageServer(shared).also { servers += it }, shared)
            shutDown()
        }
    }

    private suspend fun otherSavesWhileADraftIsOpen(
        server: OnePageServer,
        shared: Boolean,
        rereads: Boolean,
        mine: String,
        theirs: String,
    ): Pair<ItemViewModel, ItemViewModel> {
        val a = device(server, "a", shared)
        val b = device(server, "b", shared)
        b.connect()
        if (rereads) a.connect()
        val first = a.open()
        val second = b.open()
        val opened = first.state.value.page
        second.save(second.state.value.page, theirs)
        if (rereads) first.shows(theirs)
        first.save(opened, mine)
        return first to second
    }

    private suspend fun endsWith(server: OnePageServer, a: ItemViewModel, b: ItemViewModel, text: String) {
        assertEquals(text, server.page)
        a.shows(text)
        b.shows(text)
    }

    @Test fun `a draft saved after another person saved keeps the words of both`() {
        listOf(true, false).forEach { rereads ->
            both { server, shared ->
                val (a, b) = otherSavesWhileADraftIsOpen(
                    server, shared, rereads, "one mine\n\ntwo\n\nthree", "one\n\ntwo\n\nthree theirs",
                )
                endsWith(server, a, b, "one mine\n\ntwo\n\nthree theirs")
            }
        }
    }

    @Test fun `two changes of one line keep the words of both`() = both { server, shared ->
        val (a, b) = otherSavesWhileADraftIsOpen(
            server, shared, rereads = true, "one\n\ntwo alpha\n\nthree", "one\n\ntwo beta\n\nthree",
        )
        until("both words in ${server.page}") { "alpha" in server.page && "beta" in server.page }
        a.shows(server.page)
        b.shows(server.page)
    }

    @Test fun `saving twice from two sheets leaves the second text once`() = both { server, shared ->
        val a = device(server, "a", shared)
        val b = device(server, "b", shared)
        b.connect()
        val first = a.open()
        val second = b.open()
        first.save(first.state.value.page, "$SHOWN first")
        first.save(first.state.value.page, "$SHOWN second")
        endsWith(server, first, second, "$SHOWN second")
    }

    @Test fun `a page saved without a connection is kept after its screen closed`() = both { server, shared ->
        val a = device(server, "a", shared)
        val b = device(server, "b", shared)
        b.connect()
        val first = a.open()
        val second = b.open()
        server.cutOff += "tok-a"
        first.save(first.state.value.page, "one mine\n\ntwo\n\nthree")
        first.closeAndJoin()
        second.save(second.state.value.page, "one\n\ntwo\n\nthree theirs")

        server.cutOff.clear()
        a.connect()

        until("the text of both, not ${server.page}") { server.page == "one mine\n\ntwo\n\nthree theirs" }
        endsWith(server, a.open(), second, "one mine\n\ntwo\n\nthree theirs")
    }

    @Test fun `a sheet opened after a save without a connection starts from the saved text`() =
        both { server, shared ->
            val a = device(server, "a", shared)
            val b = device(server, "b", shared)
            b.connect()
            val first = a.open()
            val second = b.open()
            server.cutOff += "tok-a"
            first.save(first.state.value.page, "$SHOWN mine")
            assertEquals("$SHOWN mine", first.state.value.page.markdown)
            first.save(first.state.value.page, "$SHOWN mine again")

            server.cutOff.clear()
            a.connect()

            until("the text saved, not ${server.page}") { server.page == "$SHOWN mine again" }
            endsWith(server, first, second, "$SHOWN mine again")
        }
}
