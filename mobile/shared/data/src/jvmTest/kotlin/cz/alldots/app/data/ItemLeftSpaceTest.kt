package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.note.PageChanges
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCallPipeline
import io.ktor.server.application.call
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.response.respondText
import io.ktor.server.routing.routing
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import java.io.File
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val CREATED = "11111111-0000-4000-8000-0000000c4ea7"
private const val MAIL_ITEM = "11111111-0000-4000-8000-00000000ea11"
private const val THREAD = "11111111-0000-4000-8000-000000007ead"
private const val ITEM = "11111111-0000-4000-8000-0000000000aa"
private const val OTHER = "11111111-0000-4000-8000-0000000000bb"
private const val CHILD = "11111111-0000-4000-8000-0000000000cc"
private const val UNSENT = "Unsent words"
private const val SETTLED_MILLIS = 500L
private const val RECORD_FILE = "11111111-0000-4000-8000-00000000f11e"
private const val ELSEWHERE = "11111111-0000-4000-8000-00000000e15e"
private const val RECORDS_QUERY = "/api/databases/db-records/query"
private const val ELSEWHERE_QUERY = "/api/databases/db-elsewhere/query"
private const val SPACES_FRAME = """{"type":"spaces"}"""

private enum class LeavingFate { DELETED, MOVED_OUT, MOVED_TO_PROJECT, MOVED_HOME }

private enum class LeavingDelivery { LIVE_FRAME, MISSED_FRAME, APP_NOT_RUNNING }

private const val NAMING = "11111111-0000-4000-8000-0000000000dd"
private const val SERIES = "11111111-0000-4000-8000-0000000000ee"

/** An id a kept mail answer carries in [field], and whether it is still asked about as an item of its own. */
private class MailAnswerId(val field: String, val asked: Boolean, number: Int) {
    val id = "11111111-0000-4000-8000-000000f000" + number.toString().padStart(2, '0')
}

/** What a list that a screen reads again during a round of the sweep shows of the item. */
private enum class Listed(val kind: LeavingKind, val database: String) {
    HEALTH_RECORD(LeavingKind.TASK, "records"),
    TASK(LeavingKind.TASK, "tasks"),
    FILE(LeavingKind.FILE, "files"),
}

private enum class CaughtUpBy { FRAME, CONNECT }

private fun record(id: String, name: String = "Secret record") =
    """{"id":"$id","databaseId":"db-records","properties":{"name":"$name"},"relations":{},"links":{},""" +
        """"sharedRecord":{"userId":"u1"}}"""

private fun recordList(vararg rows: String) = """{"items":[${rows.joinToString(",")}],"nextCursor":null}"""

private enum class LeavingKind(val database: String) {
    TASK("tasks"),
    EVENT("events"),
    PAGE("pages"),
    FILE("files"),
    PERSON("people"),
    COMPANY("companies"),
    TRANSCRIPT("transcripts"),
}

/**
 * A server with two shared projects the person is a member of and one item of [kind] in the first, which then leaves it
 * as [fate] says. It answers as the real one does: a deleted item and one moved where the person cannot read it are
 * `404`, one moved to their other project is `410 item_moved`.
 */
private class LeavingServer(val kind: LeavingKind) {
    val port = ServerSocket(0).use { it.localPort }
    val connections = Channel<DefaultWebSocketServerSession>(Channel.UNLIMITED)

    @Volatile var fate: LeavingFate? = null

    /** What the server answers for these paths, instead of its own answers; with a space id before one, in that space. */
    @Volatile var answers: Map<String, String> = emptyMap()

    @Volatile var writesDown = false

    /** Refuses every create for good, and has no item but the two it started with. */
    @Volatile var refusesCreates = false

    /** The id the next create is answered with, though writes are down. */
    @Volatile var createsAs: String? = null

    @Volatile var down = false

    /** Answers the read of the item in the person's own place with a server error. */
    @Volatile var homeDown = false

    /** Holds the answer to the read of the item in the person's own place. */
    @Volatile var homeGate: CompletableDeferred<Unit>? = null

    /** The person's other project does not show them the item that moved into it. */
    @Volatile var unreadableThere = false

    /** Answers every read of an item with a server error. */
    @Volatile var itemsDown = false

    /** Each request but the upgrade of the socket, as `METHOD path`. */
    val requests = CopyOnWriteArrayList<String>()

    /** What the next connect answers for the first space. */
    @Volatile var reset = false

    @Volatile var named = false

    /** The spaces whose changes since a cursor cannot be told. */
    @Volatile var resetSpaces = emptySet<String>()

    /** Answers the read of a space's changes with a server error. */
    @Volatile var changesDown = false

    /** Holds every read of a space's changes. */
    @Volatile var changesGate: CompletableDeferred<Unit>? = null

    /** Holds the answer to the list of conversations. */
    @Volatile var mailGate: CompletableDeferred<Unit>? = null

    /** What the changes of each of these spaces name, as the entries of the list. */
    @Volatile var spaceChanges = emptyMap<String, String>()

    /** Each read of a space's changes: the space and the `since` it was asked for. */
    val changesSince = CopyOnWriteArrayList<String>()

    /** Holds every request of each of these paths, in whatever tenant. */
    @Volatile var gates = emptyMap<String, CompletableDeferred<Unit>>()

    /** Has no one request of a connect. */
    @Volatile var noConnect = false

    /** The spaces a connect answers for. */
    @Volatile var connectedSpaces = listOf(SPACE_A, SPACE_B)

    /** The cursors each connect sent. */
    val since = CopyOnWriteArrayList<String>()

    val served = AtomicInteger()

    private val title = "Secret ${kind.name}"

    private fun item(id: String, name: String) =
        """{"id":"$id","databaseId":"db-${kind.database}","properties":{"name":"$name"},""" +
            """"relations":{},"links":{}}"""

    private fun has(space: String, id: String): Boolean = when {
        id != ITEM -> space == SPACE_A && (id == OTHER || !refusesCreates)
        fate == null -> space == SPACE_A
        fate == LeavingFate.MOVED_TO_PROJECT -> space == SPACE_B && !unreadableThere
        fate == LeavingFate.MOVED_HOME -> space == ""
        else -> false
    }

    /** How often the item itself was read in the first space. */
    fun reads(id: String = ITEM) = requests.count { it == "GET /api/spaces/$SPACE_A/api/items/$id" }

    private fun rows(space: String, row: (String, String) -> String) =
        listOf(ITEM to title, OTHER to "Other").filter { has(space, it.first) }
            .joinToString(",") { row(it.first, it.second) }

    private fun list(path: String, space: String): String = when (path) {
        "/api/schema" -> {
            val databases = listOf("threads", "emails")
                .joinToString(",") { """{"databaseId":"db-$it","key":"$it","name":"$it","properties":[]}""" }
            """{"tenant":{"timezone":"UTC","today":"2026-12-29"},"databases":[$databases]}"""
        }
        "/api/databases/db-${kind.database}/query" -> """{"items":[${rows(space, ::item)}],"nextCursor":null}"""
        "/api/databases/db-children/query" -> {
            val target = if (has(space, ITEM)) """{"id":"$ITEM","title":"$title"}""" else ""
            """{"items":[{"id":"$CHILD","databaseId":"db-children","properties":{"name":"Child"},""" +
                """"relations":{"parent":[$target]},"links":{}}],"nextCursor":null}"""
        }
        "/api/calendar/timeline" -> {
            val entries =
                rows(space) { id, name -> """{"kind":"${kind.name.lowercase()}","id":"$id","title":"$name"}""" }
            """{"timezone":"UTC","items":[$entries]}"""
        }
        "/api/databases/db-threads/query" ->
            """{"items":[{"id":"$MAIL_ITEM","databaseId":"db-threads","properties":{},"relations":{}}]}"""
        "/api/mail/threads" -> """{"threads":[{"threadId":"$THREAD"}]}"""
        "/api/transcripts" -> {
            val listed = rows(space) { id, name -> """{"id":"$id","displayName":"$name"}""" }
            """{"transcripts":[$listed]}"""
        }
        else -> "{}"
    }

    @Suppress("CyclomaticComplexMethod", "ReturnCount") // A fake server's routes.
    private fun answer(method: HttpMethod, path: String, space: String): Triple<HttpStatusCode, String, String?> {
        (answers["$space$path"] ?: answers[path])?.let { return Triple(HttpStatusCode.OK, it, null) }
        if (path == "/api/sync/changes") {
            val reset = space in resetSpaces
            val status = if (changesDown) HttpStatusCode.ServiceUnavailable else HttpStatusCode.OK
            val changes = spaceChanges[space].orEmpty()
            return Triple(status, """{"cursor":"7","reset":$reset,"changes":[$changes]}""", null)
        }
        val segments = path.split('/')
        val id = segments.getOrNull(3).orEmpty()
        val creates = createsAs.takeIf { method == HttpMethod.Post && path.endsWith("/items") }
        if (creates != null) {
            createsAs = null
            return Triple(HttpStatusCode.Created, item(creates, "Made"), null)
        }
        if (method == HttpMethod.Post && path.endsWith("/items") && refusesCreates) {
            return Triple(HttpStatusCode.BadRequest, """{"error":{"code":"validation_error"}}""", null)
        }
        if (method == HttpMethod.Post && path.endsWith("/items") && writesDown) {
            return Triple(HttpStatusCode.ServiceUnavailable, "{}", null)
        }
        if (!path.startsWith("/api/items/")) return Triple(HttpStatusCode.OK, list(path, space), null)
        val movedTo = when (fate) {
            LeavingFate.MOVED_TO_PROJECT -> "\"$SPACE_B\""
            LeavingFate.MOVED_HOME -> "null"
            LeavingFate.DELETED, LeavingFate.MOVED_OUT, null -> null
        }
        return when {
            movedTo != null && id == ITEM && space == SPACE_A -> {
                val body = """{"error":{"code":"item_moved","details":{"itemId":"$ITEM","spaceId":$movedTo}}}"""
                Triple(HttpStatusCode.Gone, body, null)
            }
            itemsDown || (homeDown && space == "") -> Triple(HttpStatusCode.ServiceUnavailable, "{}", null)
            !has(space, id) -> Triple(HttpStatusCode.NotFound, """{"error":{"code":"not_found"}}""", null)
            method == HttpMethod.Put && writesDown -> Triple(HttpStatusCode.ServiceUnavailable, "{}", null)
            path.endsWith("/page.md") -> Triple(HttpStatusCode.OK, "Secret text ${kind.name}\n", "\"v1\"")
            path.endsWith("/related") -> {
                val filter = """{"property":"parent","value":"$id"}"""
                Triple(HttpStatusCode.OK, """[{"databaseId":"db-children","count":1,"filter":$filter}]""", null)
            }
            id == MAIL_ITEM -> Triple(HttpStatusCode.OK, """{"id":"$id","databaseId":"db-threads"}""", null)
            else -> Triple(HttpStatusCode.OK, item(id, if (id == ITEM) title else "Other"), null)
        }
    }

    private fun space(id: String) =
        """{"id":"$id","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
            """"project":{"id":"p-$id","name":"S"}}"""

    private fun tenant(id: String): String {
        val first = id == SPACE_A
        val change = """{"scope":"item","databaseId":"db-${kind.database}","itemId":"$ITEM"}"""
        val changes = if (first && named) change else ""
        val listed = if (id == "personal") "null" else space(id)
        val unknown = (first && reset) || id in resetSpaces
        return """{"tenant":"$id","space":$listed,"cursor":"5","reset":$unknown,"changes":[$changes],""" +
            """"schema":{"version":"v1","databases":[]},"error":null}"""
    }

    private val server = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        install(WebSockets)
        intercept(ApplicationCallPipeline.Plugins) {
            val full = call.request.path()
            if (full == "/api/sync") return@intercept
            served.incrementAndGet()
            requests += "${call.request.httpMethod.value} $full"
            val space = full.removePrefix("/api/spaces/").substringBefore('/').takeIf { full.length > 12 }
            val path = if (full.startsWith("/api/spaces/")) full.substring(full.indexOf("/api/", 12)) else full
            if (full == "/api/items/$ITEM") homeGate?.await()
            if (path == "/api/sync/changes") changesGate?.await()
            if (path == "/api/mail/threads") mailGate?.await()
            gates[path]?.await()
            if (path == "/api/sync/changes") changesSince += "$space ${call.request.queryParameters["since"]}"
            if (full == "/api/sync/connect") since += call.request.queryParameters["since"].orEmpty()
            val (status, body, etag) = when {
                down -> Triple(HttpStatusCode.ServiceUnavailable, "{}", null)
                full == "/api/spaces" ->
                    Triple(HttpStatusCode.OK, """{"spaces":[${space(SPACE_A)},${space(SPACE_B)}]}""", null)
                full == "/api/sync/connect" && noConnect -> Triple(HttpStatusCode.NotFound, "{}", null)
                full == "/api/sync/connect" -> {
                    val tenants = (listOf("personal") + connectedSpaces).joinToString(",", transform = ::tenant)
                    Triple(HttpStatusCode.OK, """{"tenants":[$tenants]}""", null)
                }
                full.startsWith("/api/spaces/") -> answer(call.request.httpMethod, path, space.orEmpty())
                full.startsWith("/api/items/") -> answer(call.request.httpMethod, path, "")
                full == "/api/app-modules" -> Triple(HttpStatusCode.OK, """{"modules":[]}""", null)
                else -> Triple(HttpStatusCode.OK, "{}", null)
            }
            etag?.let { call.response.headers.append(HttpHeaders.ETag, it) }
            call.respondText(body, ContentType.Application.Json, status)
            finish()
        }
        routing {
            webSocket("/api/sync") {
                connections.send(this)
                for (ignored in incoming) Unit
            }
        }
    }.also { it.start(wait = false) }

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)
}

private class LeavingDevice(val directory: String, port: Int, readTimeoutMillis: Long = 5_000L) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val storage = InMemorySessionStorage().apply { save(StoredSession("http://127.0.0.1:$port", "tok")) }
    val layer = OfflineLayer(OfflineStore(directory), scope)
    val api = AuthenticatedApi(ApiClient(), storage, offline = layer) {}
    val socket = SyncSocket(api, SyncChanges(), scope, { 50L }, 50L, layer, PageChanges(), readTimeoutMillis)

    fun at(space: String) = api.inSpace(space)

    suspend fun end() {
        socket.stopAndJoin()
        scope.cancel()
    }
}

/** An item that left a shared project, through the real socket, offline layer and store. */
@Suppress("LargeClass") // One server and device for every way something leaves a shared project.
internal class ItemLeftSpaceTest {
    private val servers = mutableListOf<LeavingServer>()

    @AfterTest fun tearDown() = servers.forEach { it.stop() }

    @Test fun task() = table(LeavingKind.TASK)

    @Test fun event() = table(LeavingKind.EVENT)

    @Test fun `page item`() = table(LeavingKind.PAGE)

    @Test fun file() = table(LeavingKind.FILE)

    @Test fun person() = table(LeavingKind.PERSON)

    @Test fun company() = table(LeavingKind.COMPANY)

    @Test fun transcript() = table(LeavingKind.TRANSCRIPT)

    private fun table(kind: LeavingKind) = runBlocking<Unit> {
        val failed = mutableListOf<String>()
        val server = LeavingServer(kind).also(servers::add)
        for (fate in LeavingFate.entries - LeavingFate.MOVED_HOME) {
            for (delivery in LeavingDelivery.entries) {
                for (unsent in listOf(false, true)) {
                    val row = "$kind x $fate x $delivery x unsent=$unsent"
                    try {
                        withTimeout(2 * WAIT_MILLIS) { case(server, fate, delivery, unsent) }
                    } catch (error: AssertionError) {
                        failed += "$row: ${error.message}"
                    } catch (error: TimeoutCancellationException) {
                        failed += "$row: ${error.stackTraceToString().take(3000)} ${server.requests.takeLast(30)}"
                    }
                }
            }
        }
        assertTrue(failed.isEmpty(), "${failed.size} rows fail:\n${failed.joinToString("\n")}")
    }

    private fun listsOf(kind: LeavingKind): List<ApiRequest> {
        val query = { database: String ->
            ApiRequest(HttpMethod.Post, "/api/databases/$database/query", body = "{}")
        }
        val extra = when (kind) {
            LeavingKind.TASK, LeavingKind.EVENT ->
                ApiRequest(HttpMethod.Get, "/api/calendar/timeline", listOf("from" to "2026-12-01"))
            LeavingKind.TRANSCRIPT -> ApiRequest(HttpMethod.Get, "/api/transcripts")
            LeavingKind.PAGE, LeavingKind.FILE, LeavingKind.PERSON, LeavingKind.COMPANY -> null
        }
        return listOfNotNull(query("db-${kind.database}"), query("db-children"), extra)
    }

    private suspend fun AuthenticatedApi.send(request: ApiRequest) =
        send(request.method, request.path, request.query, request.body)

    private suspend fun LeavingServer.connected(): DefaultWebSocketServerSession =
        withTimeout(WAIT_MILLIS) { connections.receive() }

    /** Waits until the device asks for nothing more. */
    private suspend fun LeavingServer.settled() = withTimeout(WAIT_MILLIS) {
        do {
            val before = served.get()
            delay(SETTLED_MILLIS)
        } while (served.get() != before)
    }

    private suspend fun case(server: LeavingServer, fate: LeavingFate, delivery: LeavingDelivery, unsent: Boolean) {
        server.fate = null
        server.writesDown = false
        server.down = false
        server.reset = false
        server.named = false
        server.requests.clear()
        var device = LeavingDevice(newTestDirectory(), server.port)
        try {
            device.socket.start()
            var session = server.connected()
            server.settled()
            val space = device.at(SPACE_A)
            for (path in listOf("/api/items/$ITEM", "/api/items/$ITEM/related")) space.send(HttpMethod.Get, path)
            listsOf(server.kind).forEach { space.send(it) }
            val page = device.layer.pages.read(ITEM, SPACE_A)
            if (unsent) {
                server.writesDown = true
                val document = (page as RepositoryResult.Content).value
                val typed = document.markdown + "$UNSENT\n"
                device.layer.pages.write(ITEM, typed, document.etag, document.markdown, SPACE_A)
            }
            when (delivery) {
                LeavingDelivery.LIVE_FRAME -> {
                    server.fate = fate
                    session.send(Frame.Text(frameOf(server.kind, fate)))
                }
                LeavingDelivery.MISSED_FRAME -> {
                    server.fate = fate
                    server.named = fate == LeavingFate.DELETED
                    server.reset = fate != LeavingFate.DELETED
                    session.close()
                    session = server.connected()
                }
                LeavingDelivery.APP_NOT_RUNNING -> {
                    val directory = device.directory
                    device.end()
                    server.fate = fate
                    device = LeavingDevice(directory, server.port)
                    device.socket.start()
                    session = server.connected()
                }
            }
            device.dropped()
            server.settled()
            device.socket.stopAndJoin()
            server.down = true
            if (fate == LeavingFate.MOVED_TO_PROJECT) moved(device, unsent) else gone(device, server.kind, unsent)
        } finally {
            device.end()
        }
    }

    /** Waits, a bounded time, for what a quiet server does not say has happened yet. */
    private suspend fun eventually(happened: suspend () -> Boolean) = withTimeout(WAIT_MILLIS) {
        while (!happened()) delay(20)
    }

    /** Waits until the device keeps nothing of the item in the first space: a quiet server does not say so. */
    private suspend fun LeavingDevice.dropped() {
        val account = accountKey(checkNotNull(api.session()))
        eventually { !layer.store.keeps(account, ITEM, SPACE_A) }
    }

    /** A device that keeps what [keep] reads, whose socket is connected and has nothing left to ask. */
    private suspend fun connectedDevice(
        server: LeavingServer,
        readTimeoutMillis: Long = 5_000L,
        keep: suspend (LeavingDevice) -> Unit,
    ): Pair<LeavingDevice, DefaultWebSocketServerSession> {
        val device = LeavingDevice(newTestDirectory(), server.port, readTimeoutMillis)
        device.socket.start()
        val session = server.connected()
        server.settled()
        keep(device)
        return device to session
    }

    private suspend fun LeavingServer.reconnect(
        session: DefaultWebSocketServerSession,
    ): DefaultWebSocketServerSession {
        requests.clear()
        session.close()
        return connected().also { settled() }
    }

    private val ownRead = ApiRequest(HttpMethod.Get, "/api/items/$ITEM")

    @Test fun `the one who moves an item to their own place keeps it there, at the latest after the next connect`() =
        runBlocking<Unit> {
            for (answered in listOf(true, false)) {
                val server = LeavingServer(LeavingKind.TASK).also(servers::add)
                val query = listsOf(LeavingKind.TASK).first()
                val (device, session) = connectedDevice(server) {
                    it.at(SPACE_A).send(ownRead)
                    it.at(SPACE_A).send(query)
                    it.at(SPACE_A).send(query.copy(body = """{"limit":5}"""))
                    it.layer.pages.read(ITEM, SPACE_A)
                }
                try {
                    server.homeDown = !answered
                    server.fate = LeavingFate.MOVED_HOME
                    session.send(Frame.Text("""{"type":"spaces"}"""))
                    server.settled()
                    var current = session
                    if (answered) device.dropped()
                    if (!answered) {
                        val account = accountKey(checkNotNull(device.api.session()))
                        assertTrue(device.layer.store.keeps(account, ITEM, SPACE_A), "the old copies stay")
                        server.homeDown = false
                        current = server.reconnect(current)
                        device.dropped()
                    }
                    device.layer.pages.read(ITEM, null)
                    device.socket.stopAndJoin()
                    server.down = true
                    assertTrue("Secret" in device.api.send(ownRead).text(), "answered=$answered")
                    val page = device.layer.pages.read(ITEM, null)
                    assertTrue(page is RepositoryResult.Content && "Secret text" in page.value.markdown, "$page")
                    assertTrue(device.at(SPACE_A).send(ownRead).unavailable(), "the old copy, answered=$answered")
                    current.close()
                } finally {
                    device.end()
                }
            }
        }

    @Test fun `two kept lists that show the same items are asked about with one request`() = runBlocking<Unit> {
        val server = LeavingServer(LeavingKind.TASK).also(servers::add)
        val query = listsOf(LeavingKind.TASK).first()
        val (device, session) = connectedDevice(server) {
            it.at(SPACE_A).send(query)
            it.at(SPACE_A).send(query.copy(body = """{"limit":5}"""))
        }
        try {
            server.reset = true
            server.reconnect(session)

            val path = "/api/spaces/$SPACE_A"
            eventually { "POST $path${query.path}" in server.requests }
            server.settled()
            val asked = server.requests.filter { "/databases/" in it || "/api/items/" in it }
            assertEquals(1, asked.count { it == "POST $path${query.path}" }, "$asked")
            assertEquals(0, server.reads() + server.reads(OTHER), "$asked")
        } finally {
            device.end()
        }
    }

    @Test fun `an item kept only by its own answer is read once and a catch-up that names nothing asks nothing`() =
        runBlocking<Unit> {
            val server = LeavingServer(LeavingKind.TASK).also(servers::add)
            val (device, session) = connectedDevice(server) { it.at(SPACE_A).send(ownRead) }
            try {
                val quiet = server.reconnect(session)
                assertEquals(0, server.reads())

                server.reset = true
                server.reconnect(quiet)
                eventually { server.reads() > 0 }
                server.settled()
                assertEquals(1, server.reads(), "${server.requests}")
            } finally {
                device.end()
            }
        }

    @Test fun `a read that fails leaves everything and the next connect asks again`() = runBlocking<Unit> {
        val server = LeavingServer(LeavingKind.TASK).also(servers::add)
        val (device, session) = connectedDevice(server) { it.at(SPACE_A).send(ownRead) }
        try {
            val account = accountKey(checkNotNull(device.api.session()))
            server.fate = LeavingFate.MOVED_OUT
            server.itemsDown = true
            server.reset = true
            val second = server.reconnect(session)
            eventually { server.reads() > 0 }
            assertEquals(1, server.reads())
            assertTrue(device.layer.store.keeps(account, ITEM, SPACE_A))

            server.itemsDown = false
            server.reset = false
            server.reconnect(second)
            device.dropped()
            assertEquals(1, server.reads())
            assertTrue(!device.layer.store.keeps(account, ITEM, SPACE_A))
        } finally {
            device.end()
        }
    }

    @Test fun `an item that moved where the person cannot read it is removed from both places`() = runBlocking<Unit> {
        val server = LeavingServer(LeavingKind.TASK).also(servers::add)
        val (device, session) = connectedDevice(server) {
            it.at(SPACE_A).send(ownRead)
            it.layer.pages.read(ITEM, SPACE_A)
        }
        try {
            server.unreadableThere = true
            server.fate = LeavingFate.MOVED_TO_PROJECT
            session.send(Frame.Text("""{"type":"spaces"}"""))
            device.dropped()
            eventually { device.api.moves.unsettled.isEmpty() }

            val account = accountKey(checkNotNull(device.api.session()))
            assertTrue(!device.layer.store.keeps(account, ITEM, SPACE_B), "${server.requests}")
            assertEquals(emptySet(), device.api.moves.unsettled)
        } finally {
            device.end()
        }
    }

    @Test fun `a move that got no answer is settled by the old place saying it has nothing`() = runBlocking<Unit> {
        val server = LeavingServer(LeavingKind.TASK).also(servers::add)
        val (device, session) = connectedDevice(server) {
            it.at(SPACE_A).send(ownRead)
            it.layer.pages.read(ITEM, SPACE_A)
        }
        try {
            server.homeDown = true
            server.fate = LeavingFate.MOVED_HOME
            session.send(Frame.Text("""{"type":"spaces"}"""))
            server.settled()

            server.homeDown = false
            server.fate = LeavingFate.MOVED_OUT
            server.reset = true
            server.reconnect(session)
            device.dropped()
            eventually { device.api.moves.unsettled.isEmpty() }

            val account = accountKey(checkNotNull(device.api.session()))
            assertTrue(!device.layer.store.keeps(account, ITEM, SPACE_A), "${server.requests}")
            assertTrue(!device.layer.store.keeps(account, ITEM, null), "${server.requests}")
            assertEquals(emptySet(), device.api.moves.unsettled)
        } finally {
            device.end()
        }
    }

    @Test fun `an item that came back while it was read elsewhere keeps its copies`() = runBlocking<Unit> {
        val server = LeavingServer(LeavingKind.TASK).also(servers::add)
        val (device, session) = connectedDevice(server) {
            it.at(SPACE_A).send(ownRead)
            it.layer.pages.read(ITEM, SPACE_A)
        }
        try {
            val gate = CompletableDeferred<Unit>().also { server.homeGate = it }
            server.fate = LeavingFate.MOVED_HOME
            session.send(Frame.Text("""{"type":"spaces"}"""))
            eventually { "GET /api/items/$ITEM" in server.requests }
            server.fate = null
            device.api.moved(ITEM, null, MovedTo(SPACE_A))
            gate.complete(Unit)
            server.settled()

            val account = accountKey(checkNotNull(device.api.session()))
            assertTrue(device.layer.store.keeps(account, ITEM, SPACE_A), "${server.requests}")
        } finally {
            device.end()
        }
    }

    @Test fun `a mail item is not asked about`() = runBlocking<Unit> {
        val server = LeavingServer(LeavingKind.TASK).also(servers::add)
        val (device, session) = connectedDevice(server) {
            it.at(SPACE_A).send(HttpMethod.Post, "/api/databases/db-threads/query", body = "{}")
            it.at(SPACE_A).send(HttpMethod.Get, "/api/items/$MAIL_ITEM")
            it.at(SPACE_A).send(HttpMethod.Get, "/api/mail/threads")
            it.at(SPACE_A).send(HttpMethod.Get, "/api/items/$THREAD")
        }
        try {
            server.requests.clear()
            session.send(Frame.Text("""{"type":"spaces"}"""))
            server.settled()

            assertEquals(0, server.reads(MAIL_ITEM) + server.reads(THREAD), "${server.requests}")
        } finally {
            device.end()
        }
    }

    private val mailReads = listOf(
        ApiRequest(HttpMethod.Get, "/api/mail/threads"),
        ApiRequest(HttpMethod.Get, "/api/mail/threads/$THREAD"),
        ApiRequest(HttpMethod.Get, "/api/mail/messages/$MAIL_ITEM/content"),
    )

    private val mailBodies = mapOf(
        "/api/mail/threads/$THREAD" to """{"threadId":"$THREAD","itemId":"$MAIL_ITEM","subject":"Mail"}""",
        "/api/mail/messages/$MAIL_ITEM/content" to """{"emailId":"$MAIL_ITEM","body":"Mail text"}""",
    )

    private fun mailServer() = LeavingServer(LeavingKind.TASK).also(servers::add).apply { answers = mailBodies }

    /** A list of the space that is not mail and names none of it. */
    private val otherList = ApiRequest(HttpMethod.Post, "/api/databases/db-task/query", body = "{}")

    private suspend fun LeavingDevice.keepMail(vararg spaces: String) {
        for (space in spaces) (mailReads + otherList).forEach { at(space).send(it) }
    }

    /** Without the server, whether each mail read of [space] answers, and whether its other list does. */
    private suspend fun LeavingDevice.answered(server: LeavingServer, space: String): Pair<List<Boolean>, Boolean> {
        server.down = true
        return mailReads.map { !at(space).send(it).unavailable() } to !at(space).send(otherList).unavailable()
    }

    private val kept = listOf(true, true, true) to true
    private val dropped = listOf(false, false, false) to true

    private suspend fun DefaultWebSocketServerSession.spaces(server: LeavingServer) {
        send(Frame.Text("""{"type":"spaces"}"""))
        delay(SETTLED_MILLIS)
        server.settled()
    }

    @Test fun `a spaces frame drops the mail of the space that was reset and no other`() = runBlocking<Unit> {
        val server = mailServer()
        val (device, session) = connectedDevice(server) { it.keepMail(SPACE_A, SPACE_B) }
        try {
            server.resetSpaces = setOf(SPACE_A)
            session.spaces(server)
            device.socket.stopAndJoin()

            assertEquals(dropped, device.answered(server, SPACE_A))
            assertEquals(kept, device.answered(server, SPACE_B))
        } finally {
            device.end()
        }
    }

    @Test fun `a frame whose read of the changes fails drops nothing and the next connect does`() = runBlocking<Unit> {
        val server = mailServer()
        val (device, session) = connectedDevice(server) { it.keepMail(SPACE_A, SPACE_B) }
        try {
            server.resetSpaces = setOf(SPACE_A)
            server.changesDown = true
            session.spaces(server)
            server.down = true
            mailReads.forEach { assertTrue(!device.at(SPACE_A).send(it).unavailable(), it.path) }
            server.down = false

            server.since.clear()
            server.reset = true
            val current = server.reconnect(session)
            assertTrue("$SPACE_A:5" in server.since.single(), "${server.since}")
            device.socket.stopAndJoin()
            assertEquals(dropped, device.answered(server, SPACE_A))
            current.close()
        } finally {
            device.end()
        }
    }

    @Test fun `no space reset drops nothing and the next connect asks from the frame's cursor`() = runBlocking<Unit> {
        val server = mailServer()
        val (device, session) = connectedDevice(server) { it.keepMail(SPACE_A, SPACE_B) }
        try {
            session.spaces(server)
            server.since.clear()
            val current = server.reconnect(session)
            val asked = server.since.single()
            assertTrue("$SPACE_A:7" in asked && "$SPACE_B:7" in asked, asked)
            device.socket.stopAndJoin()
            assertEquals(kept, device.answered(server, SPACE_A))
            server.down = false
            assertEquals(kept, device.answered(server, SPACE_B))
            current.close()
        } finally {
            device.end()
        }
    }

    @Test fun `a space without a cursor loses its mail at the first frame and keeps what is read after it`() =
        runBlocking<Unit> {
            val server = mailServer().apply { connectedSpaces = listOf(SPACE_A) }
            val (device, session) = connectedDevice(server) { it.keepMail(SPACE_B) }
            try {
                session.spaces(server)
                server.down = true
                mailReads.forEach { assertTrue(device.at(SPACE_B).send(it).unavailable(), "first frame: ${it.path}") }
                server.down = false

                device.keepMail(SPACE_B)
                session.spaces(server)
                device.socket.stopAndJoin()
                assertEquals(kept, device.answered(server, SPACE_B))
            } finally {
                device.end()
            }
        }

    @Test fun `a device that keeps no mail reads no changes for a frame`() = runBlocking<Unit> {
        val server = mailServer()
        val (device, session) = connectedDevice(server) { kept ->
            listOf(SPACE_A, SPACE_B).forEach { kept.at(it).send(otherList) }
        }
        try {
            server.requests.clear()
            val told = device.scope.async(start = CoroutineStart.UNDISPATCHED) {
                device.layer.keptMayHaveChanged.first()
            }
            session.send(Frame.Text("""{"type":"spaces"}"""))
            withTimeout(WAIT_MILLIS) { told.await() }
            assertTrue(server.requests.any { it == "GET /api/spaces" }, "${server.requests}")
            assertTrue(server.requests.none { "sync/changes" in it }, "${server.requests}")
        } finally {
            device.end()
        }
    }

    @Test fun `a first read of mail under way when the frame comes is not kept`() = runBlocking<Unit> {
        val server = mailServer()
        val (device, session) = connectedDevice(server) {}
        try {
            val gate = CompletableDeferred<Unit>()
            server.mailGate = gate
            val read = device.scope.async { device.at(SPACE_A).send(mailReads.first()) }
            eventually { server.requests.any { "mail/threads" in it } }
            session.send(Frame.Text("""{"type":"spaces"}"""))
            eventually { server.requests.count { it == "GET /api/spaces" } > 0 }
            server.settled()
            gate.complete(Unit)
            assertTrue(!read.await().unavailable())
            device.socket.stopAndJoin()
            server.down = true
            assertTrue(device.at(SPACE_A).send(mailReads.first()).unavailable())
        } finally {
            device.end()
        }
    }

    @Test fun `two spaces whose changes get no answer hold the frame for one time limit`() = runBlocking<Unit> {
        val server = mailServer()
        val limit = 3_000L
        val (device, session) = connectedDevice(server, limit) { it.keepMail(SPACE_A, SPACE_B) }
        val gate = CompletableDeferred<Unit>()
        try {
            server.changesGate = gate
            val told = device.scope.async(start = CoroutineStart.UNDISPATCHED) {
                device.layer.keptMayHaveChanged.first()
            }
            val started = System.nanoTime()
            session.send(Frame.Text("""{"type":"spaces"}"""))
            withTimeout(WAIT_MILLIS) { told.await() }
            val took = (System.nanoTime() - started) / 1_000_000
            assertTrue(took in limit / 2 until 2 * limit, "$took ms")
        } finally {
            gate.complete(Unit)
            device.end()
        }
    }

    private val recordsList = ApiRequest(HttpMethod.Post, RECORDS_QUERY, body = "{}")
    /** A search of a list is a query of its database. */
    private val search = ApiRequest(HttpMethod.Post, RECORDS_QUERY, body = """{"search":"Secret"}""")
    private val recordFile = ApiRequest(HttpMethod.Get, "/api/items/$RECORD_FILE")

    /** A server that shows the health record [ITEM] with one file in both spaces, until [takeOut]. */
    private fun recordServer() = LeavingServer(LeavingKind.TASK).also(servers::add).apply {
        answers = listOf(SPACE_A, SPACE_B).flatMap { space -> recordAnswers.map { "$space${it.key}" to it.value } }
            .toMap()
    }

    private val recordAnswers = mapOf(
        RECORDS_QUERY to recordList(record(ITEM)),
        "/api/items/$ITEM" to record(ITEM),
        "/api/items/$RECORD_FILE" to
            """{"id":"$RECORD_FILE","databaseId":"db-files","relations":{"record":[{"id":"$ITEM"}]}}""",
    )

    /** Nothing shows the record in [SPACE_A] any more, and no read of an item there says so either. */
    private fun LeavingServer.takeOut() {
        answers = answers.filterKeys { !it.startsWith(SPACE_A) } +
            ("$SPACE_A$RECORDS_QUERY" to recordList())
        fate = LeavingFate.MOVED_OUT
        itemsDown = true
    }

    private suspend fun LeavingDevice.keepRecord(vararg spaces: String) {
        for (space in spaces) {
            listOf(recordsList, search, ownRead, recordFile).forEach { at(space).send(it) }
        }
        layer.pages.read(ITEM, SPACE_A)
    }

    private fun LeavingDevice.account() = accountKey(checkNotNull(api.session()))

    private suspend fun LeavingDevice.namingAnswers(space: String, id: String = ITEM) =
        layer.store.answersOf(account(), space).filter { (key, body) -> id in key || id in body }.map { it.first }

    private suspend fun LeavingDevice.assertRecordGone() {
        assertEquals(emptyList(), namingAnswers(SPACE_A), "kept answers that show the record")
        assertEquals(null, layer.store.pages.page(account(), ITEM, SPACE_A), "the page of the record")
        val texts = File(directory).walkTopDown()
            .filter { it.isFile && "Secret text" in it.readText() }.map { it.name }.toList()
        assertEquals(emptyList(), texts, "files with the page text")
    }

    private suspend fun LeavingDevice.assertRecordKept(space: String = SPACE_A) {
        assertEquals(4, namingAnswers(space).size, "kept answers of $space: ${namingAnswers(space)}")
        if (space == SPACE_A) assertTrue(layer.store.pages.page(account(), ITEM, SPACE_A) != null, "the page")
    }

    private fun LeavingServer.changesReads(space: String) =
        requests.count { it == "GET /api/spaces/$space/api/sync/changes" }

    @Test fun `a spaces frame drops the health records and the mail of a space that was reset`() =
        runBlocking<Unit> {
            val failed = mutableListOf<String>()
            for ((keepsRecord, keepsMail) in listOf(true to false, false to true, true to true, false to false)) {
                val row = "record=$keepsRecord mail=$keepsMail"
                val server = recordServer()
                server.answers += mailBodies
                val (device, session) = connectedDevice(server) {
                    if (keepsRecord) it.keepRecord(SPACE_A)
                    listOf(recordsList, search, ownRead, recordFile).forEach { read -> it.at(SPACE_B).send(read) }
                    if (keepsMail) it.keepMail(SPACE_A)
                    it.keepMail(SPACE_B)
                }
                try {
                    server.takeOut()
                    server.resetSpaces = setOf(SPACE_A)
                    server.requests.clear()
                    session.spaces(server)
                    device.socket.stopAndJoin()

                    if (keepsRecord) device.assertRecordGone()
                    if (!keepsRecord && !keepsMail) assertEquals(0, server.changesReads(SPACE_A), row)
                    device.assertRecordKept(SPACE_B)
                    if (keepsMail) assertEquals(dropped, device.answered(server, SPACE_A), row)
                    assertEquals(kept, device.answered(server, SPACE_B), row)
                } catch (error: AssertionError) {
                    failed += "$row: ${error.message}"
                } finally {
                    device.end()
                }
            }
            assertTrue(failed.isEmpty(), failed.joinToString("\n"))
        }

    @Test fun `each answer that alone keeps a health record has the changes of its space read`() =
        runBlocking<Unit> {
            val relation = """{"id":"$NAMING","databaseId":"db-children",""" +
                """"relations":{"parent":[{"id":"$ITEM","title":"t","sharedRecord":{"userId":"u1"}}]},"links":{}}"""
            val alone = mapOf(
                "a list" to recordsList,
                "the item" to ownRead,
                "a relation" to ApiRequest(HttpMethod.Get, "/api/items/$NAMING"),
            )
            val failed = mutableListOf<String>()
            for ((row, read) in alone) {
                val server = recordServer()
                server.answers += "$SPACE_A/api/items/$NAMING" to relation
                val (device, session) = connectedDevice(server) {
                    it.at(SPACE_A).send(read)
                    it.layer.pages.read(ITEM, SPACE_A)
                }
                try {
                    server.takeOut()
                    server.resetSpaces = setOf(SPACE_A)
                    session.spaces(server)
                    device.socket.stopAndJoin()

                    device.assertRecordGone()
                } catch (error: AssertionError) {
                    failed += "$row: ${error.message}"
                } finally {
                    device.end()
                }
            }
            assertTrue(failed.isEmpty(), failed.joinToString("\n"))
        }

    @Test fun `changes that name a health record drop it`() = namedChanges(ITEM) { it.assertRecordGone() }

    @Test fun `changes that name another item leave a health record`() =
        namedChanges(OTHER) { it.assertRecordKept() }

    private fun namedChanges(named: String, expected: suspend (LeavingDevice) -> Unit) = runBlocking<Unit> {
        val server = recordServer()
        val (device, session) = connectedDevice(server) { it.keepRecord(SPACE_A) }
        try {
            // The lists keep what they answered: only the read of the changes can take the record off.
            server.answers = server.answers.filterKeys { "/api/items/" !in it }
            server.itemsDown = true
            server.spaceChanges =
                mapOf(SPACE_A to """{"scope":"item","databaseId":"db-records","itemId":"$named"}""")
            session.spaces(server)
            device.socket.stopAndJoin()

            expected(device)
        } finally {
            device.end()
        }
    }

    @Test fun `a health record taken out without a connection is gone after the connect`() = runBlocking<Unit> {
        for (noConnect in listOf(false, true)) {
            val server = recordServer().apply { this.noConnect = noConnect }
            val (device, session) = connectedDevice(server) { it.keepRecord(SPACE_A) }
            try {
                server.takeOut()
                server.resetSpaces = setOf(SPACE_A)
                server.reconnect(session)
                device.socket.stopAndJoin()

                device.assertRecordGone()
            } finally {
                device.end()
            }
        }
    }

    @Test fun `a first read of a health record under way when the frame comes is not kept`() = runBlocking<Unit> {
        val server = recordServer()
        val (device, session) = connectedDevice(server) {}
        try {
            val gate = CompletableDeferred<Unit>()
            server.gates = mapOf(RECORDS_QUERY to gate)
            val read = device.scope.async { device.at(SPACE_A).send(recordsList) }
            eventually { server.requests.any { RECORDS_QUERY in it } }
            session.send(Frame.Text(SPACES_FRAME))
            eventually { server.requests.count { it == "GET /api/spaces" } > 0 }
            server.settled()
            gate.complete(Unit)
            assertTrue(!read.await().unavailable())
            device.socket.stopAndJoin()

            assertEquals(emptyList(), device.namingAnswers(SPACE_A))
        } finally {
            device.end()
        }
    }

    @Test fun `a frame whose read of the changes fails keeps a health record for the next one`() =
        runBlocking<Unit> {
            val failed = mutableListOf<String>()
            for (next in CaughtUpBy.entries) {
                val server = recordServer()
                val (device, session) = connectedDevice(server) { it.keepRecord(SPACE_A) }
                try {
                    server.takeOut()
                    server.resetSpaces = setOf(SPACE_A)
                    server.changesDown = true
                    session.spaces(server)
                    assertEquals(listOf("$SPACE_A 5"), server.changesSince.toList(), "the failed read")
                    device.assertRecordKeptButLists()

                    server.changesDown = false
                    server.changesSince.clear()
                    server.since.clear()
                    val current = when (next) {
                        CaughtUpBy.FRAME -> session.also { it.spaces(server) }
                        CaughtUpBy.CONNECT -> server.reconnect(session)
                    }
                    if (next == CaughtUpBy.FRAME) {
                        assertEquals(listOf("$SPACE_A 5"), server.changesSince.toList(), "the next read")
                    } else {
                        assertTrue("$SPACE_A:5" in server.since.single(), "${server.since}")
                    }
                    device.socket.stopAndJoin()
                    device.assertRecordGone()
                    current.close()
                } catch (error: AssertionError) {
                    failed += "$next: ${error.message}"
                } finally {
                    device.end()
                }
            }
            assertTrue(failed.isEmpty(), failed.joinToString("\n"))
        }

    /** The list is read again behind the frame and shows nothing; what no list is stays. */
    private suspend fun LeavingDevice.assertRecordKeptButLists() {
        val naming = namingAnswers(SPACE_A)
        assertTrue(listOf(ownRead, recordFile).all { read -> naming.any { read.path in it } }, "$naming")
        assertTrue(layer.store.pages.page(account(), ITEM, SPACE_A) != null, "the page")
    }

    private fun LeavingServer.keptList(listed: Listed, limit: Boolean) = ApiRequest(
        HttpMethod.Post,
        "/api/databases/db-${listed.database}/query",
        body = if (limit) """{"limit":5}""" else "{}",
    )

    /**
     * A round of the sweep that waits for the list of [SPACE_B] while a screen reads one of two kept lists of
     * [SPACE_A] again. With [gone] the item left the project before [by] told so.
     */
    private suspend fun listReadMidRound(listed: Listed, by: CaughtUpBy, gone: Boolean) {
        val server = LeavingServer(listed.kind).also(servers::add)
        val elsewhere = """{"items":[{"id":"$ELSEWHERE","databaseId":"db-elsewhere","properties":{},""" +
            """"relations":{},"links":{}}],"nextCursor":null}"""
        val record = listed == Listed.HEALTH_RECORD
        server.answers = mapOf(ELSEWHERE_QUERY to elsewhere) + if (record) {
            mapOf(RECORDS_QUERY to recordList(record(ITEM)))
        } else {
            emptyMap()
        }
        val lists = listOf(server.keptList(listed, false), server.keptList(listed, true))
        val (device, session) = connectedDevice(server) { kept ->
            lists.forEach { kept.at(SPACE_A).send(it) }
            kept.at(SPACE_B).send(HttpMethod.Post, ELSEWHERE_QUERY, body = "{}")
        }
        val gate = CompletableDeferred<Unit>()
        try {
            if (gone) {
                server.fate = LeavingFate.MOVED_OUT
                server.answers = mapOf(ELSEWHERE_QUERY to elsewhere) +
                    if (record) mapOf(RECORDS_QUERY to recordList()) else emptyMap()
            }
            server.resetSpaces = setOf(SPACE_A, SPACE_B)
            server.gates = mapOf(ELSEWHERE_QUERY to gate)
            server.requests.clear()
            when (by) {
                CaughtUpBy.FRAME -> session.send(Frame.Text(SPACES_FRAME))
                CaughtUpBy.CONNECT -> session.close().also { server.connected() }
            }
            eventually { "POST /api/spaces/$SPACE_B$ELSEWHERE_QUERY" in server.requests }
            val mine = "POST /api/spaces/$SPACE_A${lists.first().path}"
            assertTrue(mine !in server.requests, "the sweep asked about this space first: ${server.requests}")
            val screen = lists.last()
            device.at(SPACE_A).readKept(screen.path, screen.method, screen.query, screen.body)
            gate.complete(Unit)
            server.settled()
            device.socket.stopAndJoin()

            if (gone) {
                assertEquals(emptyList(), device.namingAnswers(SPACE_A), "${server.requests}")
            } else {
                assertEquals(0, server.reads(), "${server.requests}")
            }
        } finally {
            gate.complete(Unit)
            device.end()
        }
    }

    @Test fun `an item that no list read during a round shows leaves every kept answer`() = runBlocking<Unit> {
        val failed = mutableListOf<String>()
        for (listed in Listed.entries) {
            for (by in CaughtUpBy.entries) {
                try {
                    withTimeout(2 * WAIT_MILLIS) { listReadMidRound(listed, by, gone = true) }
                } catch (error: AssertionError) {
                    failed += "$listed x $by: ${error.message}"
                } catch (error: TimeoutCancellationException) {
                    failed += "$listed x $by: ${error.message}"
                }
            }
        }
        assertTrue(failed.isEmpty(), failed.joinToString("\n"))
    }

    @Test fun `an item that a list read during a round still shows is not asked about on its own`() =
        runBlocking<Unit> { listReadMidRound(Listed.TASK, CaughtUpBy.FRAME, gone = false) }

    /** The kept mail answers carrying [fields], and one item answer that names every one of them. */
    private fun mailAnswers(fields: List<MailAnswerId>): Map<String, String> {
        val id = fields.associate { it.field to it.id }
        fun of(field: String) = "\"${id.getValue(field)}\""
        val message = """{"emailId":${of("messages[].emailId")},"attachments":[{""" +
            """"fileItemId":${of("messages[].attachments[].fileItemId")},""" +
            """"project":{"id":${of("messages[].attachments[].project.id")}}}]}"""
        val task = """{"id":${of("tasks[].id")},"project":{"id":${of("tasks[].project.id")}},""" +
            """"people":[{"id":${of("tasks[].people[].id")}}]}"""
        val source = """{"kind":"item","itemId":${of("links.company.sources[].itemId")}}"""
        val conversation = """{"threadId":${of("threadId")},"itemId":${of("itemId")},""" +
            """"messages":[$message],"tasks":[$task],"projects":[{"id":${of("projects[].id")}}],""" +
            """"project":{"id":${of("project.id")}},"company":{"id":${of("company.id")}},""" +
            """"senderPerson":{"id":${of("senderPerson.id")}},""" +
            """"lastSender":{"personId":${of("lastSender.personId")}},""" +
            """"links":{"company":{"sources":[$source]}},""" +
            """"spaceProjects":[{"projectId":${of("spaceProjects[].projectId")}}],""" +
            """"suggestedProject":{"projectId":${of("suggestedProject.projectId")}},""" +
            """"mailboxes":[{"id":${of("mailboxes[].id")}}]}"""
        val references = fields.joinToString(",") { """{"id":"${it.id}","title":"t"}""" }
        return mapOf(
            "/api/mail/threads" to """{"threads":[{"threadId":${of("threads[].threadId")}}]}""",
            "/api/mail/threads/$THREAD" to conversation,
            "/api/mail/messages/$MAIL_ITEM/content" to """{"emailId":${of("emailId")}}""",
            "/api/mail/threads/facets" to """{"projects":[{"id":${of("facets projects[].id")}}]}""",
            "/api/items/$NAMING" to
                """{"id":"$NAMING","databaseId":"db-children","relations":{"parent":[$references]}}""",
        )
    }

    /** Every field of the server's mail answers that carries the id of an item or of a conversation. */
    @Test fun `of the ids a kept mail answer carries, only those of the mail itself are not asked about`() =
        runBlocking<Unit> {
            val fields = listOf(
                "threads[].threadId" to false,
                "threadId" to false,
                "itemId" to false,
                "messages[].emailId" to false,
                "emailId" to false,
                "tasks[].id" to true,
                "tasks[].project.id" to true,
                "tasks[].people[].id" to true,
                "projects[].id" to true,
                "project.id" to true,
                "company.id" to true,
                "senderPerson.id" to true,
                "lastSender.personId" to true,
                "links.company.sources[].itemId" to true,
                "messages[].attachments[].fileItemId" to true,
                "messages[].attachments[].project.id" to true,
                "spaceProjects[].projectId" to true,
                "suggestedProject.projectId" to true,
                "mailboxes[].id" to true,
                "facets projects[].id" to true,
            ).mapIndexed { number, (field, asked) -> MailAnswerId(field, asked, number) }
            val server = LeavingServer(LeavingKind.TASK).also(servers::add)
            server.answers = mailAnswers(fields)
            val (device, session) = connectedDevice(server) { kept ->
                server.answers.keys.forEach { kept.at(SPACE_A).send(HttpMethod.Get, it) }
            }
            try {
                server.requests.clear()
                session.send(Frame.Text("""{"type":"spaces"}"""))
                server.settled()

                assertEquals(
                    fields.associate { it.field to it.asked },
                    fields.associate { it.field to (server.reads(it.id) > 0) },
                    "${server.requests}",
                )
            } finally {
                device.end()
            }
        }

    @Test fun `an id in the arguments of a kept approval is not asked about`() = runBlocking<Unit> {
        val server = LeavingServer(LeavingKind.TASK).also(servers::add)
        val approval = "/api/approval-requests/$NAMING"
        server.answers = mapOf(
            approval to """{"id":"$NAMING","arguments":{"itemId":"$OTHER"},"breaksLinks":[{"itemId":"$ITEM"}]}""",
        )
        val (device, session) = connectedDevice(server) { it.at(SPACE_A).send(HttpMethod.Get, approval) }
        try {
            server.requests.clear()
            session.send(Frame.Text("""{"type":"spaces"}"""))
            server.settled()

            assertEquals(1, server.reads(), "${server.requests}")
            assertEquals(0, server.reads(OTHER), "${server.requests}")
        } finally {
            device.end()
        }
    }

    @Test fun `an id the device made up is not asked about, before and after its item is created`() =
        runBlocking<Unit> {
            for (created in listOf(false, true)) {
                val server = LeavingServer(LeavingKind.TASK).also(servers::add)
                val (device, session) = connectedDevice(server) { }
                try {
                    server.down = true
                    server.writesDown = true
                    val create = suspend {
                        device.at(SPACE_A).send(
                            HttpMethod.Post,
                            "/api/databases/db-tasks/items",
                            body = """{"properties":{"name":"Made"}}""",
                        )
                    }
                    val made = checkNotNull(parseJsonObject((create() as ApiResponse.Success).body)?.text("id"))
                    device.layer.pages.write(made, "Typed", "", "", SPACE_A)
                    // The second create gets no answer, so the replay stops with the page still under the made id.
                    create()
                    if (created) server.createsAs = CREATED
                    server.down = false
                    server.itemsDown = true
                    server.reset = true
                    val current = server.reconnect(session)
                    server.reconnect(current)
                    eventually { server.createsAs == null }
                    server.settled()

                    assertEquals(0, server.reads(made), "created=$created ${server.requests}")
                    assertEquals(null, server.createsAs, "the create was not sent")
                } finally {
                    device.end()
                }
            }
        }

    @Test fun `an id whose create was refused is not asked about and its typed text stays listed`() =
        runBlocking<Unit> {
            val server = LeavingServer(LeavingKind.TASK).also(servers::add)
            val (device, session) = connectedDevice(server) { }
            try {
                server.down = true
                server.writesDown = true
                val created = device.at(SPACE_A).send(
                    HttpMethod.Post,
                    "/api/databases/db-tasks/items",
                    body = """{"properties":{"name":"Made"}}""",
                )
                val made = checkNotNull(parseJsonObject((created as ApiResponse.Success).body)?.text("id"))
                device.layer.pages.write(made, UNSENT, "", "", SPACE_A)
                device.socket.keepsNamesOf(setOf(SpaceItem(SPACE_A, made)))
                server.refusesCreates = true
                server.down = false
                server.reset = true
                val account = accountKey(checkNotNull(device.api.session()))
                val queue = suspend { checkNotNull(device.layer.store.queue.state(account)) }
                val current = server.reconnect(session)
                eventually { queue().writes.isEmpty() }
                server.reconnect(current)

                assertEquals(0, server.reads(made), "${server.requests}")
                assertEquals(1, queue().failures.count { UNSENT in it.writtenText().orEmpty() }, "refused texts")
            } finally {
                device.end()
            }
        }

    private fun repeatingTask(id: String, assignee: String) =
        """{"id":"$id","databaseId":"db-tasks","properties":{"name":"Water the plants","state":"open",""" +
            """"seriesId":"$SERIES","assignee":"$assignee"},"relations":{},"links":{}}"""

    @Test fun `a repeating task stays in the offline lists after another item left the project`() =
        runBlocking<Unit> {
            val server = LeavingServer(LeavingKind.TASK).also(servers::add)
            val mine = repeatingTask(CHILD, "me")
            val others = repeatingTask(NAMING, "somebody-else")
            val query = listsOf(LeavingKind.TASK).first()
            server.answers = mapOf(
                query.path to """{"items":[$mine,$others],"nextCursor":null}""",
                "/api/items/$CHILD" to mine,
                "/api/items/$NAMING" to others,
            )
            val (device, session) = connectedDevice(server) { kept ->
                kept.at(SPACE_A).send(query)
                listOf(CHILD, NAMING).forEach { kept.at(SPACE_A).send(HttpMethod.Get, "/api/items/$it") }
                kept.at(SPACE_A).send(ownRead)
            }
            try {
                server.fate = LeavingFate.MOVED_OUT
                server.reset = true
                server.reconnect(session)
                device.dropped()
                server.settled()
                device.socket.stopAndJoin()
                server.down = true

                assertEquals(0, server.reads(SERIES), "${server.requests}")
                val space = device.at(SPACE_A)
                assertEquals(server.answers.getValue(query.path), space.send(query).text())
                assertEquals(mine, space.send(HttpMethod.Get, "/api/items/$CHILD").text())
                assertEquals(others, space.send(HttpMethod.Get, "/api/items/$NAMING").text())
            } finally {
                device.end()
            }
        }

    @Test fun `a deleted repeating event leaves with its days and its changed day stays`() = runBlocking<Unit> {
        val server = LeavingServer(LeavingKind.EVENT).also(servers::add)
        val changed = """{"id":"$CHILD","databaseId":"db-events","properties":{"name":"Moved standup",""" +
            """"seriesId":"$ITEM"},"relations":{},"links":{}}"""
        val repeating = """{"id":"$ITEM","databaseId":"db-events","properties":{"name":"Standup"},""" +
            """"relations":{},"links":{}}"""
        val query = listsOf(LeavingKind.EVENT).first()
        val timeline = listsOf(LeavingKind.EVENT).last()
        val entry = { id: String, title: String ->
            """{"kind":"event","id":"$id","seriesId":"$ITEM","title":"$title"}"""
        }
        server.answers = mapOf(
            query.path to """{"items":[$repeating,$changed],"nextCursor":null}""",
            timeline.path to
                """{"items":[${entry("$ITEM@2026-12-01", "Standup")},${entry(CHILD, "Moved standup")}]}""",
            "/api/items/$CHILD" to changed,
        )
        val (device, session) = connectedDevice(server) { kept ->
            val space = kept.at(SPACE_A)
            space.send(query)
            space.send(timeline)
            space.send(ownRead)
            space.send(HttpMethod.Get, "/api/items/$CHILD")
        }
        try {
            server.fate = LeavingFate.DELETED
            session.send(Frame.Text(frameOf(LeavingKind.EVENT, LeavingFate.DELETED)))
            device.dropped()
            server.settled()
            device.socket.stopAndJoin()
            server.down = true

            val space = device.at(SPACE_A)
            assertEquals("""{"items":[$changed],"nextCursor":null}""", space.send(query).text())
            assertEquals("""{"items":[]}""", space.send(timeline).text())
            assertTrue(space.send(ownRead).unavailable())
            assertEquals(changed, space.send(HttpMethod.Get, "/api/items/$CHILD").text())
        } finally {
            device.end()
        }
    }

    private fun frameOf(kind: LeavingKind, fate: LeavingFate): String = if (fate == LeavingFate.DELETED) {
        """{"spaceId":"$SPACE_A","type":"invalidate","scope":"item","databaseId":"db-${kind.database}",""" +
            """"itemId":"$ITEM","op":"delete","updatedAt":"2026-12-29T10:00:00Z"}"""
    } else {
        """{"type":"spaces"}"""
    }

    private fun ApiResponse.unavailable(): Boolean =
        this is ApiResponse.Failure && kind.name in setOf("NOT_FOUND", "UNAVAILABLE")

    private fun ApiResponse.text(): String = (this as? ApiResponse.Success)?.body.orEmpty()

    private suspend fun gone(device: LeavingDevice, kind: LeavingKind, unsent: Boolean) {
        val space = device.at(SPACE_A)
        val title = "Secret ${kind.name}"
        for (path in listOf("/api/items/$ITEM", "/api/items/$ITEM/related")) {
            val answer = space.send(HttpMethod.Get, path)
            assertTrue(answer.unavailable(), "$path is answered ${answer.text()}")
        }
        val page = device.layer.pages.read(ITEM, SPACE_A)
        assertTrue(page !is RepositoryResult.Content, "the page is answered")
        listsOf(kind).forEach { list ->
            val body = space.send(list).text()
            val stays = if (list.path == "/api/databases/db-children/query") "Child" else "Other"
            assertTrue(stays in body && title !in body, "${list.path} is answered $body")
        }
        val account = accountKey(checkNotNull(device.api.session()))
        val queue = checkNotNull(device.layer.store.queue.state(account))
        val holding = File(device.directory).walkTopDown().filter { it.isFile && !it.name.startsWith("queue") }
            .filter { file -> file.readText().let { title in it || "Secret text" in it || UNSENT in it } }
            .map { it.name }.toList()
        assertEquals(emptyList(), holding, "files holding the item")
        val listed = queue.failures.count { UNSENT in it.writtenText().orEmpty() }
        assertEquals(if (unsent) 1 else 0, listed, "refused texts")
    }

    private suspend fun moved(device: LeavingDevice, unsent: Boolean) {
        val there = device.at(SPACE_B).send(HttpMethod.Get, "/api/items/$ITEM")
        assertTrue("Secret" in there.text(), "the item does not answer in the new space")
        val page = device.layer.pages.read(ITEM, SPACE_B)
        val text = (page as? RepositoryResult.Content)?.value?.markdown.orEmpty()
        assertTrue("Secret text" in text, "the page does not answer in the new space: $page")
        assertEquals(unsent, UNSENT in text, "the unsent text in the new space")
        val here = device.at(SPACE_A).send(HttpMethod.Get, "/api/items/$ITEM")
        assertTrue(here.unavailable(), "the item still answers in the old space: ${here.text()}")
    }
}
