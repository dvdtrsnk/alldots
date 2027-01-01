package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.note.PageChanges
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.ApplicationCallPipeline
import io.ktor.server.application.call
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.Routing
import io.ktor.server.routing.get
import io.ktor.server.routing.patch
import io.ktor.server.routing.post
import io.ktor.server.routing.put
import io.ktor.server.routing.routing
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.CloseReason
import io.ktor.websocket.close
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import java.net.ServerSocket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.BeforeTest

internal const val WAIT_MILLIS = 10_000L

// Long enough for a reconnect after the test's 50 ms delay, which then never happens.
internal const val QUIET_MILLIS = 600L
internal const val SYNC_SCHEMA = """{"databases":[{"databaseId":"db-events","key":"events"},""" +
    """{"databaseId":"db-mailboxes","key":"mailboxes"},{"databaseId":"db-notes","key":"notes"}]}"""
internal const val APP_MODULES_FRAME = """{"type":"invalidate","scope":"appModules"}"""
internal const val PAGE_ITEM = "n1"
internal const val BOOKS_QUERY = "/api/databases/db-books/query"
private const val BOOKS_PAGE = """{"items":[{"id":"b1"}],"nextCursor":null}"""

private fun appModulesBody(books: Boolean) = """{"modules":[{"key":"books","enabled":$books},""" +
    """{"key":"movies","enabled":true},{"key":"recipes","enabled":false}]}"""

/** A window of the app: its api over an offline layer, and the sync socket of that api. */
internal class OfflineWindow(
    val store: OfflineStore,
    val layer: OfflineLayer,
    val api: AuthenticatedApi,
    val socket: SyncSocket,
    val pages: PageChanges,
)

/**
 * A `WS /api/sync`, `GET /api/schema`, `GET /api/app-modules` and `GET /api/auth/session` on the loopback interface; it
 * can be stopped and started on its port. With [handshakeStatus] set, the socket's handshake is refused with that
 * status instead, and [sessionStatus] is what the session check answers. [switchBooks] is the Books app module being
 * switched: the list answers it, and the query of the Books database answers its items or `404`, as the server does for
 * a closed database. With [appModulesReply] set, the read of the list answers that status and body instead, and with
 * [appModulesStallMillis] set it answers only after that long. `GET /api/sync/changes` answers [syncChanges], with the
 * `since` it was asked for, and `404` while that is not set; [changesAsked] records each `since`, empty for none.
 * [booksRead] receives one element for each query of the Books database.
 */
internal class FakeSyncServer(val port: Int) {
    val connections = Channel<DefaultWebSocketServerSession>(Channel.UNLIMITED)
    val authorizations = Channel<String?>(Channel.UNLIMITED)
    val closes = Channel<CloseReason?>(Channel.UNLIMITED)
    val refusedHandshakes = Channel<Unit>(Channel.UNLIMITED)
    var handshakeStatus: HttpStatusCode? = null
    var sessionStatus: HttpStatusCode = HttpStatusCode.OK

    /** What the session check answers to the token named, in place of [sessionStatus]. */
    val sessionStatuses = ConcurrentHashMap<String, HttpStatusCode>()

    /** Runs before a handshake is refused. */
    @Volatile var beforeRefusal: suspend () -> Unit = {}
    @Volatile var schema = SYNC_SCHEMA
    @Volatile var appModulesReply: Pair<HttpStatusCode, String>? = null
    @Volatile var appModulesStallMillis = 0L
    @Volatile private var books = true
    val schemaReads = AtomicInteger()
    val appModulesReads = AtomicInteger()
    val booksReads = AtomicInteger()
    val booksRead = Channel<Unit>(Channel.UNLIMITED)
    @Volatile var syncChanges: ((since: String?) -> String)? = null
    val changesAsked = Channel<String>(Channel.UNLIMITED)

    /** The ids `GET /api/spaces` lists; the space routes below answer for these and `404` for any other. */
    @Volatile var spaces: List<String> = emptyList()

    /** The schema of each space, [SYNC_SCHEMA] without one. */
    val spaceSchemas = ConcurrentHashMap<String, String>()

    /** What `GET /api/spaces/<id>/api/sync/changes` answers for the space, `404` without one. */
    val spaceChanges = ConcurrentHashMap<String, suspend (since: String?) -> String>()

    /** Each catch-up of a space: its id and the `since` it was asked for, empty for none. */
    val spaceChangesAsked = Channel<Pair<String, String>>(Channel.UNLIMITED)

    /** The queries of the Books database of each space. */
    val spaceBooksReads = ConcurrentHashMap<String, AtomicInteger>()

    /** The reads of the page of [PAGE_ITEM], by the space it was asked in, empty for the personal tenant. */
    val pageReads = ConcurrentHashMap<String, AtomicInteger>()
    /** Every request but the upgrade of the socket, as `METHOD path`. */
    val requests = CopyOnWriteArrayList<String>()

    /** What `GET /api/sync/connect` answers for the `since` it was asked for; `404` while it is not set. */
    @Volatile var connectReply: ((since: String?) -> String)? = null

    /** The status [connectReply] is answered with, and how long the answer takes. */
    @Volatile var connectStatus: HttpStatusCode = HttpStatusCode.OK
    @Volatile var connectStallMillis = 0L
    val connectsAsked = Channel<String>(Channel.UNLIMITED)

    /** The root project of each space a test names one for, and the member's role in it, `editor` without one. */
    val spaceProjects = ConcurrentHashMap<String, String>()
    val spaceRoles = ConcurrentHashMap<String, String>()

    /** The status `GET /api/spaces` answers, the list only for `200`. */
    @Volatile var spacesStatus: HttpStatusCode = HttpStatusCode.OK

    /** How long a read of an item of a space waits before it is answered. */
    @Volatile var itemStallMillis = 0L

    /** The spaces whose shared project came back to the person: a read of an item of one of them answers `410`. */
    val returned = ConcurrentHashMap.newKeySet<String>()

    /** What a read of the item of a space with this id answers, in place of the answers above. */
    val itemStatuses = ConcurrentHashMap<String, HttpStatusCode>()

    /** Answers every write of an item and of a page with a server error. */
    @Volatile var writesDown = false

    /** Each write of an item or a page that was taken, as `METHOD path body`. */
    val written = CopyOnWriteArrayList<String>()
    private var server: EmbeddedServer<*, *>? = null

    fun start() {
        server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
            install(WebSockets)
            // Answers before the WebSocket route, as the sync server refuses an upgrade before any socket exists.
            intercept(ApplicationCallPipeline.Plugins) {
                val refused = handshakeStatus
                if (refused != null && call.request.path() == "/api/sync") {
                    refusedHandshakes.send(Unit)
                    beforeRefusal()
                    call.respond(refused)
                    finish()
                }
            }
            intercept(ApplicationCallPipeline.Plugins) {
                val path = call.request.path()
                if (path != "/api/sync") requests.add("${call.request.httpMethod.value} $path")
            }
            routing {
                connectRoute()
                writeRoutes("")
                writeRoutes("/api/spaces/{space}")
                get("/api/schema") {
                    schemaReads.incrementAndGet()
                    call.respondText(schema, ContentType.Application.Json)
                }
                get("/api/auth/session") {
                    val token = call.request.headers[HttpHeaders.Authorization]?.removePrefix("Bearer ")
                    call.respondText("{}", ContentType.Application.Json, sessionStatuses[token] ?: sessionStatus)
                }
                loginRoute()
                get("/api/app-modules") {
                    appModulesReads.incrementAndGet()
                    if (appModulesStallMillis > 0) delay(appModulesStallMillis)
                    val (status, body) = appModulesReply ?: (HttpStatusCode.OK to appModulesBody(books))
                    call.respondText(body, ContentType.Application.Json, status)
                }
                patch("/api/app-modules") {
                    call.respondText(appModulesBody(books), ContentType.Application.Json)
                }
                changesRoute()
                spaceRoutes()
                post(BOOKS_QUERY) {
                    booksReads.incrementAndGet()
                    booksRead.send(Unit)
                    if (books) {
                        call.respondText(BOOKS_PAGE, ContentType.Application.Json)
                    } else {
                        call.respond(HttpStatusCode.NotFound)
                    }
                }
                webSocket("/api/sync") {
                    authorizations.send(call.request.headers[HttpHeaders.Authorization])
                    connections.send(this)
                    for (ignored in incoming) Unit
                    closes.send(closeReason.await())
                }
            }
        }.start(wait = false)
    }

    /** Signs in whoever asks; the token is the part of the e-mail before the `@`. */
    private fun Routing.loginRoute() = post("/api/auth/login") {
        val email = Regex("\"email\":\"([^\"]+)\"").find(call.receiveText())?.groupValues?.get(1).orEmpty()
        val user = """{"id":"u-$email","email":"$email","locale":"en","role":"member"}"""
        call.respondText("""{"token":"${email.substringBefore('@')}","user":$user}""", ContentType.Application.Json)
    }

    private fun Routing.changesRoute() = get("/api/sync/changes") {
        val since = call.request.queryParameters["since"]
        changesAsked.send(since.orEmpty())
        val answer = syncChanges
        if (answer == null) {
            call.respond(HttpStatusCode.NotFound)
        } else {
            call.respondText(answer(since), ContentType.Application.Json)
        }
    }

    private fun Routing.pageRoute(form: String) = get("$form/api/items/$PAGE_ITEM/page.md") {
        pageReads.getOrPut(call.parameters["space"].orEmpty()) { AtomicInteger() }.incrementAndGet()
        call.response.headers.append(HttpHeaders.ETag, "\"v1\"")
        call.respondText("Text")
    }

    private fun Routing.connectRoute() = get("/api/sync/connect") {
        val since = call.request.queryParameters["since"]
        connectsAsked.send(since.orEmpty())
        if (connectStallMillis > 0) delay(connectStallMillis)
        val answer = connectReply
        if (answer == null) {
            call.respond(HttpStatusCode.NotFound)
        } else {
            call.respondText(answer(since), ContentType.Application.Json, connectStatus)
        }
    }

    private fun Routing.writeRoutes(form: String) {
        suspend fun ApplicationCall.write(body: String) {
            if (writesDown) return respond(HttpStatusCode.ServiceUnavailable)
            written.add("${request.httpMethod.value} ${request.path()} $body")
            response.headers.append(HttpHeaders.ETag, "\"v2\"")
            respondText("{}", ContentType.Application.Json)
        }
        patch("$form/api/items/{item}") { call.write(call.receiveText()) }
        put("$form/api/items/$PAGE_ITEM/page.md") { call.write(call.receiveText()) }
    }

    /** The space as the list and the connect answer of it name it. */
    fun spaceJson(id: String): String {
        val project = spaceProjects[id] ?: "project-$id"
        val role = spaceRoles[id] ?: "editor"
        return """{"id":"$id","role":"$role","timezone":"UTC","name":"S","locale":"en",""" +
            """"project":{"id":"$project","name":"S"}}"""
    }

    private fun Routing.spaceRoutes() {
        get("/api/spaces/{space}/api/items/{item}") {
            val space = call.parameters["space"].orEmpty()
            if (itemStallMillis > 0) delay(itemStallMillis)
            itemStatuses[call.parameters["item"]]?.let { status ->
                return@get call.respondText("{}", ContentType.Application.Json, status)
            }
            if (space !in returned) return@get call.respond(HttpStatusCode.NotFound)
            val item = "10000000-0000-4000-8000-000000000001"
            val body = """{"error":{"code":"item_moved","details":{"itemId":"$item","spaceId":null}}}"""
            call.respondText(body, ContentType.Application.Json, HttpStatusCode.Gone)
        }
        get("/api/items/{item}") { call.respondText("{}", ContentType.Application.Json) }
        pageRoute("")
        pageRoute("/api/spaces/{space}")
        get("/api/spaces") {
            if (spacesStatus != HttpStatusCode.OK) return@get call.respond(spacesStatus)
            val listed = spaces.joinToString(",") { spaceJson(it) }
            call.respondText("""{"spaces":[$listed]}""", ContentType.Application.Json)
        }
        get("/api/spaces/{space}/api/schema") {
            val space = call.parameters["space"].orEmpty()
            if (space !in spaces) return@get call.respond(HttpStatusCode.NotFound)
            call.respondText(spaceSchemas[space] ?: SYNC_SCHEMA, ContentType.Application.Json)
        }
        get("/api/spaces/{space}/api/sync/changes") {
            val space = call.parameters["space"].orEmpty()
            val since = call.request.queryParameters["since"]
            spaceChangesAsked.send(space to since.orEmpty())
            val answer = spaceChanges[space]
            if (space !in spaces || answer == null) {
                call.respond(HttpStatusCode.NotFound)
            } else {
                call.respondText(answer(since), ContentType.Application.Json)
            }
        }
        post("/api/spaces/{space}$BOOKS_QUERY") {
            val space = call.parameters["space"].orEmpty()
            if (space !in spaces) return@post call.respond(HttpStatusCode.NotFound)
            spaceBooksReads.getOrPut(space) { AtomicInteger() }.incrementAndGet()
            call.respondText(BOOKS_PAGE, ContentType.Application.Json)
        }
    }

    fun switchBooks(on: Boolean) {
        books = on
    }

    /** Stops answering, as a network that went away: open sockets end without a close frame from the client. */
    fun stop() {
        server?.stop(gracePeriodMillis = 0, timeoutMillis = 500)
        server = null
    }
}

/**
 * What a test of the sync socket stands on: a [FakeSyncServer], a window signed in to it, and a record of the topics the
 * socket raised. [socket] is the window without an offline layer, [offlineWindow] makes one with it.
 */
internal abstract class SyncSocketHarness {
    /** How the connect route of the server answers in a test; not set, it answers `404`. */
    protected open fun breakConnect(server: FakeSyncServer) = Unit

    protected val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    protected val server = FakeSyncServer(ServerSocket(0).use { it.localPort })
    protected val storage = InMemorySessionStorage()
    protected val changes = SyncChanges()
    protected var rejected = 0
    private val raises = SyncTopic.entries.associateWith { Channel<Unit>(Channel.UNLIMITED) }

    protected val socket = SyncSocket(
        AuthenticatedApi(ApiClient(), storage) { rejected += 1 },
        changes,
        scope,
        reconnectDelay = { 50L },
        coalesceMillis = 200L,
    )

    @BeforeTest fun breakTheConnectRoute() = breakConnect(server)

    init {
        raises.forEach { (topic, channel) -> scope.launch { changes.changes(topic).collect { channel.send(Unit) } } }
    }

    @AfterTest fun tearDown() {
        socket.stop()
        server.stop()
        scope.cancel()
    }

    protected fun signIn() = storage.save(StoredSession("http://127.0.0.1:${server.port}", "tok"))

    protected suspend fun raised(topic: SyncTopic) = withTimeout(WAIT_MILLIS) { raises.getValue(topic).receive() }

    protected suspend fun everyTopicRaised() = SyncTopic.entries.forEach { raised(it) }

    protected fun pendingRaises(topic: SyncTopic): Int {
        var count = 0
        while (raises.getValue(topic).tryReceive().isSuccess) count += 1
        return count
    }

    private var lastConnection: DefaultWebSocketServerSession? = null

    protected suspend fun connection() =
        withTimeout(WAIT_MILLIS) { server.connections.receive() }.also { lastConnection = it }

    /** How long a read of a connect waits in the windows of a test. */
    protected open val connectTimeoutMillis: Long = APP_MODULES_READ_TIMEOUT_MILLIS

    protected fun offlineWindow(
        readTimeoutMillis: Long = connectTimeoutMillis,
        directory: String = newTestDirectory(),
    ): OfflineWindow {
        val store = OfflineStore(directory)
        val layer = OfflineLayer(store, scope)
        val api = AuthenticatedApi(ApiClient(), storage, offline = layer) { rejected += 1 }
        val pages = PageChanges()
        val socket = SyncSocket(
            api,
            changes,
            scope,
            { 50L },
            200L,
            layer,
            pages,
            appModulesReadTimeoutMillis = readTimeoutMillis,
        )
        return OfflineWindow(store, layer, api, socket, pages)
    }

    protected suspend fun OfflineWindow.readBooks() = api.send(HttpMethod.Post, BOOKS_QUERY, body = "{}")

    protected suspend fun OfflineWindow.keptBooksPage(): KeptAnswer? {
        val key = ApiRequest(HttpMethod.Post, BOOKS_QUERY, body = "{}").key()
        return store.answers.answer(accountKey(checkNotNull(storage.load())), key)
    }

    /**
     * The server closes the socket of [connection], [change] happens before the window connects again. The server is
     * not restarted: a request the client then sends on a connection of the old one gets no answer, and the window
     * reads everything again as after a time offline.
     */
    protected suspend fun whileTheSocketIsDown(change: () -> Unit) {
        change()
        checkNotNull(lastConnection).close()
        connection()
        everyTopicRaised()
    }
}

internal fun FakeSyncServer.failConnect() {
    connectReply = { "{}" }
    connectStatus = HttpStatusCode.InternalServerError
}

internal fun FakeSyncServer.garbleConnect() {
    connectReply = { """{"tenants":[{"tenant":"personal"}]}""" }
}

internal fun FakeSyncServer.stallConnect() {
    connectReply = { "{}" }
    connectStallMillis = 1_500L
}
