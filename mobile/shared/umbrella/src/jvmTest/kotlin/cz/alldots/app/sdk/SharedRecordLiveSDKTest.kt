package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.data.OfflineLayer
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.Tenant
import cz.alldots.app.presentation.ItemAction
import cz.alldots.app.presentation.ItemPhase
import cz.alldots.app.presentation.ItemViewModel
import cz.alldots.app.presentation.PageStatus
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
import io.ktor.server.response.header
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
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

private const val SPACE = "eeeeeeee-4444-4444-8444-eeeeeeeeeeee"
private const val PROJECT = "50000000-0000-4000-8000-000000000001"
private const val RECORD = "50000000-0000-4000-8000-000000000002"
private const val SCAN = "50000000-0000-4000-8000-000000000003"
private const val WAIT_MILLIS = 12_000L
private val RECORD_SECRETS = listOf("SECRET-DIAGNOSIS", "SECRET-NOTE", "SECRET-SCAN.pdf", "SECRET-PAGE")
private val SPACE_ROUTE = Regex("^/api/spaces/$SPACE(/api/.*)$")

private const val RECORD_MARK = """"sharedRecord":{"userId":"u2","displayName":"Eva","mine":false,"canRemove":true}"""

private fun property(key: String, type: String, target: String? = null) =
    """{"id":"id-$key","key":"$key","name":"$key","type":"$type","config":""" +
        (target?.let { """{"targetDatabaseId":"$it"}""" } ?: "{}") + "}"

private fun database(id: String, key: String, vararg properties: String) =
    """{"databaseId":"$id","key":"$key","name":"$key","properties":[${properties.joinToString(",")}]}"""

private val SCHEMA = """{"tenant":{"timezone":"UTC","today":"2026-12-25"},"databases":[""" + listOf(
    database("db-projects", "projects", property("name", "title")),
    database(
        "db-health",
        "healthRecords",
        property("name", "title"),
        property("note", "longText"),
        property("projects", "relation", "db-projects"),
    ),
    database("db-files", "files", property("name", "title"), property("file", "file")),
).joinToString(",") + "]}"

private val RECORD_BODY = """{"id":"$RECORD","databaseId":"db-health","version":"v1",""" +
    """"properties":{"name":"SECRET-DIAGNOSIS","note":"SECRET-NOTE"},""" +
    """"relations":{"projects":[{"id":"$PROJECT","databaseKey":"projects","title":"Cottage"}]},$RECORD_MARK}"""

private val SCAN_BODY = """{"id":"$SCAN","databaseId":"db-files","version":"v1",""" +
    """"properties":{"name":"SECRET-SCAN.pdf"},""" +
    """"blobs":{"file":{"blobId":"b1","byteSize":3,"mimeType":"application/pdf","filename":"SECRET-SCAN.pdf"}},""" +
    """$RECORD_MARK}"""

/** A server with one shared project that shows one health record of another member, with a file. */
private class SharedRecordServer {
    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"
    val sockets = Channel<DefaultWebSocketServerSession>(Channel.UNLIMITED)
    val requests = CopyOnWriteArrayList<String>()

    @Volatile var takenOut = false

    @Volatile var left = false

    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        install(WebSockets)
        routing {
            webSocket("/api/sync") {
                sockets.send(this)
                for (ignored in incoming) Unit
            }
            route("{...}") { handle { call.answer() } }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)

    private suspend fun ApplicationCall.answer() {
        requests += "${request.httpMethod.value} ${request.path()}"
        val match = SPACE_ROUTE.matchEntire(request.path())
        val path = match?.groupValues?.get(1) ?: request.path()
        if (match != null && request.httpMethod.value == "DELETE") {
            takenOut = true
            return json("{}")
        }
        if (path.endsWith("/page.md") && !takenOut && !left) {
            response.header(HttpHeaders.ETag, "\"e1\"")
            val record = RECORD in path || SCAN in path
            return respondText(if (record) "SECRET-PAGE" else "Cottage", ContentType.Text.Plain)
        }
        val body = if (match == null) personal(path) else shared(path)
        if (body == null) {
            json("""{"error":{"code":"not_found","message":"No"}}""", HttpStatusCode.NotFound)
        } else {
            json(body)
        }
    }

    private fun personal(path: String): String? = when (path) {
        "/api/auth/session" -> """{"user":{"id":"me","email":"me@example.com","locale":"en","role":"member"}}"""
        "/api/spaces" -> if (left) {
            """{"spaces":[]}"""
        } else {
            """{"spaces":[{"id":"$SPACE","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                """"project":{"id":"$PROJECT","name":"Cottage"}}]}"""
        }
        "/api/schema" -> SCHEMA
        "/api/sync/changes" -> """{"cursor":"1","reset":false,"changes":[]}"""
        "/api/shared-projects/copies" -> """{"copies":[]}"""
        else -> null
    }

    private fun shared(path: String): String? = when {
        left -> null
        path == "/api/schema" -> SCHEMA
        // What the server logs for a record taken out names no item: a catch-up is told to read everything again.
        path == "/api/sync/changes" -> """{"cursor":"2","reset":$takenOut,"changes":[]}"""
        takenOut -> null
        path == "/api/items/$RECORD" -> RECORD_BODY
        path == "/api/items/$SCAN" -> SCAN_BODY
        path.endsWith("/related") -> "[]"
        else -> null
    }

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)
}

/** A health record a shared project shows, over a real server with kept data: when it leaves the device. */
@OptIn(ExperimentalCoroutinesApi::class)
class SharedRecordLiveSDKTest {
    private val server = SharedRecordServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val directory = Files.createTempDirectory("shared-record-live").toFile()
    private val copies = mutableListOf<File>()
    private val closers = mutableListOf<() -> Unit>()
    private val sdks = mutableListOf<HomeSDK>()
    private val activeDirectories = mutableSetOf<File>()

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        shutDown()
        Dispatchers.resetMain()
        server.stop()
        directory.deleteRecursively()
        copies.forEach { it.deleteRecursively() }
    }

    private fun shutDown() {
        runBlocking { sdks.forEach { it.sync.stopAndJoin() } }
        closers.forEach { it() }
        runBlocking { activeDirectories.forEach { OfflineLayer.shared(it.path).closeForTesting() } }
        sdks.clear()
        closers.clear()
        activeDirectories.clear()
    }

    private fun sdk(data: File = directory) =
        HomeSDK(sessionStorage = storage, dataDirectory = data.path, offersSpaces = true)
            .also { sdk ->
                sdks += sdk
                activeDirectories += data
            }

    private suspend fun until(what: String, condition: () -> Boolean) {
        val met = runCatching { withTimeout(WAIT_MILLIS) { while (!condition()) delay(20) } }
        check(met.isSuccess) { "never: $what ${server.requests}" }
    }

    private fun File.holds(text: String) = walk().any { it.isFile && text in it.readText() }

    private suspend fun HomeSDK.open(id: String, databaseKey: String): ItemViewModel {
        val page = space(SPACE).collections.itemViewModel(id, databaseKey)
            .also { screen -> closers += { screen.closeAndJoin() } }
        withTimeout(WAIT_MILLIS) {
            page.state.first { it.phase == ItemPhase.CONTENT && it.page.status == PageStatus.READY }
        }
        return page
    }

    /** Signs in and opens the record and its file, which the device keeps from then on. */
    private suspend fun HomeSDK.readRecord(connected: Boolean = true): ItemViewModel {
        val session = sessionViewModel().also { screen -> closers += { screen.closeAndJoin() } }
        withTimeout(WAIT_MILLIS) { session.state.first { it.phase == SessionPhase.SIGNED_IN } }
        if (connected) connect()
        open(SCAN, "files")
        val record = open(RECORD, "healthRecords")
        RECORD_SECRETS.forEach { secret -> until("$secret is kept") { directory.holds(secret) } }
        return record
    }

    private suspend fun HomeSDK.connect() = coroutineScope {
        val caught = async(start = CoroutineStart.UNDISPATCHED) {
            syncChanges.changes(SyncTopic.ITEMS, Tenant.Space(SPACE)).first()
        }
        sync.start()
        val socket = withTimeout(WAIT_MILLIS) { server.sockets.receive() }
        server.sockets.send(socket)
        withTimeout(WAIT_MILLIS) { caught.await() }
    }

    private suspend fun nothingKeptOfTheRecord(data: File = directory) = RECORD_SECRETS.forEach { secret ->
        until("$secret is gone") { !data.holds(secret) }
    }

    @Test fun `a record taken out on this device leaves it`() = runBlocking<Unit> {
        val record = sdk().readRecord()

        record.onAction(ItemAction.Edit.RemoveTarget("projects", PROJECT))
        withTimeout(WAIT_MILLIS) { record.state.first { it.question != null } }
        record.onAction(ItemAction.ConfirmTakeOut)

        nothingKeptOfTheRecord()
    }

    @Test fun `a record taken out while the app is closed leaves the device on the next launch`() =
        runBlocking<Unit> {
            val first = sdk()
            first.readRecord()
            shutDown()
            server.takenOut = true
            val relaunched = File("${directory.path}-relaunched").also {
                directory.copyRecursively(it)
                copies += it
            }

            sdk(relaunched).sync.start()

            nothingKeptOfTheRecord(relaunched)
        }

    // What another member takes out is pushed to no socket: the next catch-up answers that all is to be read again.
    @Test fun `a record taken out by another member leaves the device when the socket connects again`() =
        runBlocking<Unit> {
            sdk().readRecord()

            server.takenOut = true
            withTimeout(WAIT_MILLIS) { server.sockets.receive() }.close()

            nothingKeptOfTheRecord()
        }

    @Test fun `a record that is gone when a screen reads it again leaves the device`() = runBlocking<Unit> {
        sdk().readRecord()

        server.takenOut = true
        withTimeout(WAIT_MILLIS) { server.sockets.receive() }.send(
            Frame.Text(
                """{"type":"invalidate","spaceId":"$SPACE","scope":"item","databaseId":"db-health",""" +
                    """"itemId":"$RECORD","op":"update","updatedAt":"2026-12-25T10:00:00Z"}""",
            ),
        )

        nothingKeptOfTheRecord()
    }

    @Test fun `the records of a project that is left or no longer shared leave the device`() = runBlocking<Unit> {
        sdk().readRecord()

        server.left = true
        withTimeout(WAIT_MILLIS) { server.sockets.receive() }.send(Frame.Text("""{"type":"spaces"}"""))

        nothingKeptOfTheRecord()
    }
}
