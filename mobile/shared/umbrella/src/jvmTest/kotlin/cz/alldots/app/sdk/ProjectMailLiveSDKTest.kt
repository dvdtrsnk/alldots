package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.data.OfflineLayer
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.Tenant
import cz.alldots.app.presentation.ProjectMailPhase
import cz.alldots.app.presentation.ProjectMailThreadPhase
import cz.alldots.app.presentation.ProjectMailThreadViewModel
import cz.alldots.app.presentation.ScreenViewModel
import cz.alldots.app.presentation.SessionPhase
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import io.ktor.server.websocket.DefaultWebSocketServerSession
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.Frame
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
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val MAIL_SPACE = "dddddddd-3333-4333-8333-dddddddddddd"
private const val MAIL_PROJECT = "30000000-0000-4000-8000-000000000001"
private const val THREAD = "40000000-0000-4000-8000-000000000001"
private const val EMAIL = "40000000-0000-4000-8000-000000000002"
private const val MAIL_WAIT_MILLIS = 12_000L
private val SECRETS = listOf("SECRET-SUBJECT", "SECRET-TEXT", "SECRET-PLAN.pdf")
private const val PERSONAL_SECRET = "PERSONAL-SECRET"
private val MAIL_SPACE_ROUTE = Regex("^/api/spaces/$MAIL_SPACE(/api/.*)$")

private const val ATTACHMENT = """{"attachmentId":"a1","filename":"SECRET-PLAN.pdf",
    "contentType":"application/pdf","size":3,"status":"stored","blobId":"b1"}"""

/** A server with one shared project whose mail holds one conversation, and a personal mail nobody asks for. */
private class ProjectMailServer {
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
        val match = MAIL_SPACE_ROUTE.matchEntire(request.path())
        val path = match?.groupValues?.get(1) ?: request.path()
        val body = if (match == null) personal(path) else shared(path)
        if (body == null) {
            json("""{"error":{"code":"not_found","message":"No"}}""", HttpStatusCode.NotFound)
        } else {
            json(body)
        }
    }

    private fun personal(path: String): String? = when {
        path == "/api/auth/session" ->
            """{"user":{"id":"me","email":"me@example.com","locale":"en","role":"member"}}"""
        path == "/api/spaces" -> if (left) {
            """{"spaces":[]}"""
        } else {
            """{"spaces":[{"id":"$MAIL_SPACE","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                """"project":{"id":"$MAIL_PROJECT","name":"Cottage"}}]}"""
        }
        path == "/api/sync/changes" -> """{"cursor":"1","reset":false,"changes":[]}"""
        path.startsWith("/api/mail/") -> """{"threads":[{"threadId":"x","subject":"$PERSONAL_SECRET"}]}"""
        else -> null
    }

    private fun shared(path: String): String? = when {
        left -> null
        path == "/api/schema" || path == "/api/databases" ->
            """{"tenant":{"timezone":"UTC","today":"2026-12-25"},"databases":[{"databaseId":"db-threads",""" +
                """"id":"db-threads","key":"threads","name":"Threads","properties":[]},{"databaseId":"db-emails",""" +
                """"id":"db-emails","key":"emails","name":"Emails","properties":[]}]}"""
        path == "/api/sync/changes" -> {
            val gone = if (takenOut) """{"scope":"mailThread","threadId":"$THREAD"}""" else ""
            """{"cursor":"2","reset":false,"changes":[$gone]}"""
        }
        path == "/api/mail/threads" -> """{"threads":[${if (takenOut) "" else row()}],"nextCursor":null}"""
        takenOut -> null
        path == "/api/mail/threads/$THREAD" ->
            """{"threadId":"$THREAD","itemId":"item-1","subject":"SECRET-SUBJECT",""" +
                """"projects":[{"id":"$MAIL_PROJECT","name":"Cottage"}],"canRemove":true,""" +
                """"messages":[{"emailId":"$EMAIL","contentState":"remote","attachments":[$ATTACHMENT]}]}"""
        path == "/api/mail/messages/$EMAIL/content" ->
            """{"emailId":"$EMAIL","contentState":"cached","bodyText":"SECRET-TEXT","attachments":[$ATTACHMENT]}"""
        else -> null
    }

    private fun row() = """{"threadId":"$THREAD","subject":"SECRET-SUBJECT",""" +
        """"lastMessageAt":"2026-12-20T10:00:00Z","lastSender":{"name":"Jan","address":"jan@example.com"}}"""

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)
}

/** The mail of a shared project over a real server, with kept data: what of it leaves the device and when. */
@OptIn(ExperimentalCoroutinesApi::class)
class ProjectMailLiveSDKTest {
    private val server = ProjectMailServer()
    private val storage = InMemorySessionStorage().apply { save(StoredSession(server.url, "tok")) }
    private val directory = Files.createTempDirectory("project-mail-live").toFile()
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
        HomeSDK(sessionStorage = storage, dataDirectory = data.path)
            .also { sdk ->
                sdks += sdk
                activeDirectories += data
            }

    private fun <T : ScreenViewModel<*, *, *>> T.owned(): T = also { screen -> closers += { screen.closeAndJoin() } }

    private suspend fun until(what: String, condition: () -> Boolean) {
        val met = runCatching { withTimeout(MAIL_WAIT_MILLIS) { while (!condition()) delay(20) } }
        check(met.isSuccess) { "never: $what ${server.requests}" }
    }

    private fun File.holds(text: String) = walk().any { it.isFile && text in it.readText() }

    /**
     * Signs in and reads the project's list and its conversation; with [connected] the socket runs, which also has the
     * window read the person's own mail ahead of its screens.
     */
    private suspend fun HomeSDK.readMail(connected: Boolean = true): ProjectMailThreadViewModel {
        val session = sessionViewModel().owned()
        withTimeout(MAIL_WAIT_MILLIS) { session.state.first { it.phase == SessionPhase.SIGNED_IN } }
        if (connected) connect()
        val list = space(MAIL_SPACE).projectMailViewModel(MAIL_PROJECT).owned()
        withTimeout(MAIL_WAIT_MILLIS) { list.state.first { it.phase == ProjectMailPhase.CONTENT } }
        val thread = space(MAIL_SPACE).projectMailThreadViewModel(THREAD).owned()
        withTimeout(MAIL_WAIT_MILLIS) { thread.state.first { it.phase == ProjectMailThreadPhase.CONTENT } }
        SECRETS.forEach { secret -> until("$secret is kept") { directory.holds(secret) } }
        return thread
    }

    private suspend fun HomeSDK.connect() = coroutineScope {
        val caught = async(start = CoroutineStart.UNDISPATCHED) {
            syncChanges.changes(SyncTopic.ITEMS, Tenant.Space(MAIL_SPACE)).first()
        }
        sync.start()
        val socket = withTimeout(MAIL_WAIT_MILLIS) { server.sockets.receive() }
        server.sockets.send(socket)
        withTimeout(MAIL_WAIT_MILLIS) { caught.await() }
    }

    private suspend fun frame(text: String) {
        val socket = withTimeout(MAIL_WAIT_MILLIS) { server.sockets.receive() }
        socket.send(Frame.Text(text))
        server.sockets.send(socket)
    }

    private suspend fun deleted(databaseId: String, itemId: String) = frame(
        """{"spaceId":"$MAIL_SPACE","type":"invalidate","scope":"item","databaseId":"$databaseId",""" +
            """"itemId":"$itemId","op":"delete","updatedAt":"2026-12-25T10:00:00Z"}""",
    )

    private suspend fun nothingKeptOfTheMail(data: File = directory) = SECRETS.forEach { secret ->
        until("$secret is gone") { !data.holds(secret) }
    }

    @Test fun `reading the mail of a project asks no personal mail and marks nothing read`() = runBlocking<Unit> {
        sdk().readMail(connected = false)

        assertEquals(emptyList(), server.requests.filter { " /api/mail" in it })
        assertEquals(emptyList(), server.requests.filter { "/api/mail/" in it && !it.startsWith("GET ") })
        assertTrue(!directory.holds(PERSONAL_SECRET))
    }

    @Test fun `a conversation taken out while the app is open leaves the device`() = runBlocking<Unit> {
        val thread = sdk().readMail()

        server.takenOut = true
        frame("""{"spaceId":"$MAIL_SPACE","type":"invalidate","scope":"mailThread","threadId":"$THREAD"}""")
        deleted("db-emails", EMAIL)
        deleted("db-threads", "item-1")

        nothingKeptOfTheMail()
        withTimeout(MAIL_WAIT_MILLIS) { thread.state.first { it.subject.isEmpty() && it.messages.isEmpty() } }
    }

    @Test fun `a conversation taken out while the app is closed leaves the device on the next launch`() =
        runBlocking<Unit> {
            val first = sdk()
            first.readMail()
            shutDown()
            server.takenOut = true
            val relaunched = File("${directory.path}-relaunched").also {
                directory.copyRecursively(it)
                copies += it
            }

            sdk(relaunched).sync.start()

            nothingKeptOfTheMail(relaunched)
        }

    @Test fun `the mail of a project that is left or no longer shared leaves the device`() = runBlocking<Unit> {
        sdk().readMail()

        server.left = true
        frame("""{"type":"spaces"}""")

        nothingKeptOfTheMail()
    }
}
