package cz.alldots.app.sdk

import cz.alldots.app.core.AudioRecorder
import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.Microphone
import cz.alldots.app.presentation.RecorderAction
import cz.alldots.app.presentation.RecorderPhase
import cz.alldots.app.presentation.RecorderState
import cz.alldots.app.presentation.RecorderViewModel
import cz.alldots.app.presentation.RecordingsViewModel
import cz.alldots.app.presentation.SessionPhase
import cz.alldots.app.presentation.SessionViewModel
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.response.respondText
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.io.File
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val SPACE = "bbbbbbbb-2222-4222-8222-222222222222"
private const val ROOT = "cccccccc-3333-4333-8333-333333333333"
private const val PAGE = "dddddddd-4444-4444-8444-444444444444"
private const val WAIT_MILLIS = 15_000L
private const val SETTLE_MILLIS = 400L
private const val RECORDED_AT = "2026-10-16T10:00:00+02:00"
private const val TOKEN = "tok"
private const val OTHER_TOKEN = "other"

/** Where the event of the recorder went: nowhere, out of the person's sight, or where they can only read it. */
private enum class EventMove { NONE, UNREADABLE, READ_ONLY }

private const val OTHER_SPACE = "eeeeeeee-5555-4555-8555-555555555555"

private data class Post(val bytes: String, val fileName: String?, val recordedAt: String?, val eventId: String?)

/** One space with its role, the routes a lost or returned space answers, and both recording routes. */
private class SurvivalServer {
    @Volatile var role: String? = "editor"
    @Volatile var listed = true
    @Volatile var spacesStatus = HttpStatusCode.OK
    @Volatile var itemStatus = HttpStatusCode.NotFound
    @Volatile var returned = false
    @Volatile var eventMove = EventMove.NONE

    /** The posts with an event a space took. */
    val spaceTaken = CopyOnWriteArrayList<Post>()

    /** Whether a request was told that the shared project came back. */
    @Volatile var toldReturned = false
    @Volatile var spaceUpload: suspend () -> Pair<HttpStatusCode, String> = { HttpStatusCode.Created to "{}" }
    @Volatile var personalStatus = HttpStatusCode.Created
    val spacePosts = CopyOnWriteArrayList<Post>()
    val personalPosts = CopyOnWriteArrayList<Post>()

    /** How often the list of spaces was read. */
    val listReads = AtomicInteger()

    /** What the personal tenant holds: it takes the same bytes once. */
    val taken = java.util.Collections.synchronizedSet(mutableSetOf<String>())

    private val port = ServerSocket(0).use { it.localPort }
    val url = "http://127.0.0.1:$port"

    private suspend fun ApplicationCall.json(status: HttpStatusCode, body: String) =
        respondText(body, ContentType.Application.Json, status)

    private suspend fun ApplicationCall.post(): Post = Post(
        receive<ByteArray>().decodeToString(),
        request.headers["X-Filename"],
        request.headers["X-Recorded-At"],
        request.headers["X-Event-Id"],
    )

    private val server: EmbeddedServer<*, *> = embeddedServer(CIO, port = port, host = "127.0.0.1") {
        routing {
            get("/api/auth/session") {
                val other = call.request.headers["Authorization"]?.endsWith(OTHER_TOKEN) == true
                val id = if (other) "u2" else "u1"
                call.json(
                    HttpStatusCode.OK,
                    """{"user":{"id":"$id","email":"$id@example.com","locale":"en","role":"member"}}""",
                )
            }
            get("/api/spaces") {
                listReads.incrementAndGet()
                val entry = """{"id":"$SPACE","role":"$role","timezone":"UTC","locale":"en",""" +
                    """"project":{"id":"$ROOT","name":"Root"}}"""
                call.json(spacesStatus, """{"spaces":[${if (listed) entry else ""}]}""")
            }
            get("/api/spaces/{space}/api/items/{id}") {
                if (returned) {
                    toldReturned = true
                    call.json(
                        HttpStatusCode.Gone,
                        """{"error":{"code":"item_moved","details":{"itemId":"$ROOT","spaceId":null}}}""",
                    )
                } else {
                    call.respond(itemStatus)
                }
            }
            get("/api/spaces/{space}/api/transcripts") { call.respond(HttpStatusCode.NotFound) }
            post("/api/spaces/{space}/api/events/pages/{ref}") {
                if (listed && !returned && eventMove == EventMove.NONE) {
                    call.json(HttpStatusCode.OK, """{"eventId":"$PAGE"}""")
                } else {
                    call.respond(HttpStatusCode.NotFound)
                }
            }
            post("/api/events/pages/{ref}") {
                if (returned) call.json(HttpStatusCode.OK, """{"eventId":"$PAGE"}""")
                else call.respond(HttpStatusCode.NotFound)
            }
            post("/api/spaces/{space}/api/recordings") {
                val received = call.post()
                spacePosts += received
                when (eventMove) {
                    EventMove.UNREADABLE -> call.respond(HttpStatusCode.NotFound)
                    EventMove.READ_ONLY -> {
                        call.response.headers.append("X-Alldots-Space", OTHER_SPACE)
                        call.json(HttpStatusCode.Forbidden, """{"error":{"code":"space_read_only"}}""")
                    }
                    EventMove.NONE -> {
                        val (status, body) = spaceUpload()
                        if (status == HttpStatusCode.Created) spaceTaken += received
                        call.json(status, body)
                    }
                }
            }
            post("/api/recordings") {
                val received = call.post()
                personalPosts += received
                if (personalStatus == HttpStatusCode.Created) {
                    val fresh = taken.add(received.bytes)
                    call.json(if (fresh) HttpStatusCode.Created else HttpStatusCode.OK, "{}")
                } else {
                    call.respond(personalStatus)
                }
            }
        }
    }.start(wait = false)

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)

    fun lose() {
        listed = false
    }

    fun makeViewer() {
        role = "viewer"
    }
}

/** A microphone that writes real files into [folder], each with its own bytes; the `var`s script what it answers. */
internal class FileRecorder(private val folder: File) : AudioRecorder {
    private var open: File? = null
    private var takes = 0

    /** Whether the person answers at once, with [allowed]; the questions that wait are in [waiting]. */
    var answers = true
    var allowed = true
    val waiting = mutableListOf<(Boolean) -> Unit>()

    var starts = true
    var leavesFile = true

    /** How often the microphone was opened, and how many files were taken from outside. */
    var opened = 0
        private set
    var imported = 0
        private set

    private fun newFile(): File = File(folder, "take-${++takes}.m4a").apply { writeText("audio-$takes") }

    private fun captured(file: File) = CapturedAudio(file.path, file.name, "audio/mp4", RECORDED_AT, 3)

    override fun requestPermission(answer: (Boolean) -> Unit) {
        if (answers) answer(allowed) else waiting += answer
    }

    override fun start(onStopped: () -> Unit): Boolean {
        if (!starts || open != null) return false
        opened += 1
        open = newFile()
        return true
    }

    override fun pause() = Unit

    override fun resume() = Unit

    override fun stop(): CapturedAudio? = open?.let { file ->
        open = null
        captured(file).takeIf { leavesFile }
    }

    override fun cancel() {
        open?.delete()
        open = null
    }

    override fun delete(audio: CapturedAudio) {
        File(audio.path).delete()
    }

    override fun elapsedSeconds(): Double = 3.0

    override fun level(): Float = 0f

    override fun importFile(path: String): CapturedAudio? {
        imported += 1
        val copy = newFile()
        File(path).copyTo(copy, overwrite = true)
        return captured(copy)
    }
}

/** One run of the app: a window over the data directory [data]. */
private class App(
    server: SurvivalServer,
    val data: File,
    val takes: File,
    val storage: InMemorySessionStorage =
        InMemorySessionStorage().apply { save(StoredSession(server.url, TOKEN)) },
) {
    val recorder = FileRecorder(takes)
    val sdk = HomeSDK(sessionStorage = storage, microphone = Microphone(recorder), dataDirectory = data.path)
    lateinit var session: SessionViewModel

    suspend fun signIn(): App {
        session = onMain { sdk.sessionViewModel() }
        until({ "L201" }) { session.state.value.phase == SessionPhase.SIGNED_IN }
        return this
    }

    suspend fun recorderScreen(eventId: String? = null): RecorderViewModel {
        val screen = onMain { sdk.space(SPACE).recorderViewModel(eventId) }
        // The role and the person of the device are read before anything is recorded.
        delay(SETTLE_MILLIS)
        return screen
    }

    /** A list of the space that is answered `404`, after which the spaces are read again. */
    suspend fun learnsOfTheSpaces(): RecordingsViewModel = onMain { sdk.space(SPACE).recordingsViewModel() }

    fun kept(): List<File> = File(data, "recordings").walkTopDown().filter { it.isFile }.toList()
}

private suspend fun <T> onMain(block: () -> T): T = withContext(Dispatchers.Main) { block() }

private suspend fun until(what: () -> String = { "" }, condition: () -> Boolean) {
    val line = Throwable().stackTrace.drop(1).firstOrNull { it.fileName?.startsWith("RecordingSurvival") == true }
    try {
        withTimeout(WAIT_MILLIS) { while (!condition()) delay(20) }
    } catch (timeout: kotlinx.coroutines.TimeoutCancellationException) {
        throw AssertionError("timed out at ${line?.lineNumber} ${what()}", timeout)
    }
}

private enum class Take { RUNNING, PAUSED, UPLOADING, FAILED, IMPORTED }

private enum class Cause { LOST_OPEN, DEAD_THEN_LOST, VIEWER_OPEN, DEAD_THEN_VIEWER }

private enum class Reach { NOW, LATER }

/** What becomes of a recording made in a shared project, over a real [HomeSDK], real files and a loopback server. */
@OptIn(ExperimentalCoroutinesApi::class)
class RecordingSurvivalLiveSDKTest {
    private val servers = mutableListOf<SurvivalServer>()

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        Dispatchers.resetMain()
        servers.forEach { it.stop() }
    }

    private fun server() = SurvivalServer().also { servers += it }

    private fun folder(name: String): File = Files.createTempDirectory("alldots-$name").toFile()

    private suspend fun app(server: SurvivalServer, data: File = folder("data")) =
        App(server, data, folder("takes")).signIn()

    /** Brings the recorder of [screen] to the state [take]; an upload hangs or fails as [server] answers. */
    private suspend fun reach(
        take: Take,
        server: SurvivalServer,
        screen: RecorderViewModel,
        release: CompletableDeferred<Unit>,
    ) {
        server.spaceUpload = {
            if (take == Take.FAILED) {
                HttpStatusCode.InternalServerError to "{}"
            } else {
                release.await()
                HttpStatusCode.Forbidden to """{"error":{"code":"space_read_only"}}"""
            }
        }
        if (take == Take.IMPORTED) {
            val file = File(folder("import"), "memo.m4a").apply { writeText("audio-imported") }
            onMain { screen.onAction(RecorderAction.Import(file.path)) }
        } else {
            onMain { screen.onAction(RecorderAction.Start) }
        }
        if (take == Take.PAUSED) onMain { screen.onAction(RecorderAction.Pause) }
        if (take == Take.UPLOADING || take == Take.FAILED) onMain { screen.onAction(RecorderAction.Stop) }
        when (take) {
            Take.RUNNING -> until({ "L278" }) { screen.state.value.phase == RecorderPhase.RECORDING }
            Take.PAUSED -> until({ "L279" }) { screen.state.value.phase == RecorderPhase.PAUSED }
            Take.UPLOADING, Take.IMPORTED -> until({ "L280" }) { server.spacePosts.size == 1 }
            Take.FAILED -> until({ "L281" }) { screen.state.value.phase == RecorderPhase.FAILED }
        }
    }

    private suspend fun row(take: Take, cause: Cause, later: Reach) {
        val server = server()
        val app = app(server)
        val screen = app.recorderScreen()
        val release = CompletableDeferred<Unit>()
        reach(take, server, screen, release)
        if (later == Reach.LATER) server.personalStatus = HttpStatusCode.InternalServerError
        var run = app
        when (cause) {
            Cause.LOST_OPEN -> {
                server.lose()
                app.learnsOfTheSpaces()
                until({ "L297" }) { screen.state.value == RecorderState() }
                onMain { screen.close() }
            }
            Cause.VIEWER_OPEN -> {
                server.makeViewer()
                // A write of the space is refused, which is how the open screen learns of the role.
                onMain { app.sdk.space(SPACE).api.spaceAccess(SPACE).writeRefused() }
                if (take == Take.RUNNING || take == Take.PAUSED) {
                    delay(SETTLE_MILLIS)
                    assertTrue(server.personalPosts.isEmpty())
                    onMain { screen.onAction(RecorderAction.Stop) }
                }
                release.complete(Unit)
                until({ "L310" }) { screen.state.value == RecorderState(ownPlace = true) }
                onMain { screen.onAction(RecorderAction.Discard) }
                onMain { screen.close() }
            }
            Cause.DEAD_THEN_LOST, Cause.DEAD_THEN_VIEWER -> {
                if (cause == Cause.DEAD_THEN_LOST) server.lose() else server.makeViewer()
                val copy = folder("data")
                app.data.copyRecursively(copy, overwrite = true)
                run = app(server, copy)
            }
        }
        if (later == Reach.LATER) {
            until({ "$take $cause: first try" }) { server.personalPosts.isNotEmpty() }
            delay(SETTLE_MILLIS)
            assertEquals(1, run.kept().count { it.extension == "json" }, "$take $cause: kept until success")
            server.personalStatus = HttpStatusCode.Created
            server.personalPosts.clear()
            App(server, run.data, run.takes, run.storage)
        }
        val label = "$take $cause $later"
        until({ "$label ${server.personalPosts.size} ${run.kept()}" }) {
            run.kept().isEmpty() && server.personalPosts.isNotEmpty()
        }
        delay(SETTLE_MILLIS)
        assertEquals(1, server.personalPosts.size, label)
        val expected = if (take == Take.IMPORTED) "audio-imported" else "audio-1"
        assertEquals(Post(expected, "take-1.m4a", RECORDED_AT, null), server.personalPosts.single(), label)
        if (run === app) assertEquals(emptyList<String>(), app.takes.list()?.toList(), "$label: temporary files")
        release.complete(Unit)
    }

    @Test fun `a take of a lost or read-only project reaches the person's own recordings exactly once`() =
        runBlocking<Unit> {
            for (take in Take.entries) {
                for (cause in Cause.entries) {
                    // A take the app was still writing when it died has no complete file.
                    val dead = cause == Cause.DEAD_THEN_LOST || cause == Cause.DEAD_THEN_VIEWER
                    if (dead && (take == Take.RUNNING || take == Take.PAUSED)) continue
                    for (reach in Reach.entries) row(take, cause, reach)
                }
            }
        }

    /** A data directory with the person kept and one take written by hand, as a run that died would leave it. */
    private suspend fun leftBehind(server: SurvivalServer, note: String?, bytes: Boolean = true): File {
        val data = folder("data")
        val listed = server.listed
        server.listed = true
        // The device knows the space and its project, as after any run that recorded in it.
        app(server, data).learnsOfTheSpaces()
        delay(SETTLE_MILLIS)
        server.listed = listed
        val owner = hex(sha1("${server.url}\nu1"))
        val directory = File(data, "recordings/$owner").apply { mkdirs() }
        // The bytes carry the note the take was made with, which is one of the space.
        if (bytes) File(directory, "n1.bin").writeText(note(SPACE) + "\n" + "audio-1")
        note?.let { File(directory, "n1.json").writeText(it) }
        return data
    }

    private fun note(space: String?, id: String = "n1", project: String? = null) = """{"version":1,"id":"$id",""" +
        (project?.let { """"projectId":"$it",""" } ?: "") +
        (space?.let { """"space":"$it",""" } ?: "") +
        """"fileName":"take-1.m4a","mimeType":"audio/mp4","recordedAt":"$RECORDED_AT"}"""

    private fun sha1(text: String) = java.security.MessageDigest.getInstance("SHA-1").digest(text.encodeToByteArray())

    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

    @Test fun `an app that died after a step of the hand-over ends with one recording`() = runBlocking<Unit> {
        // The bytes written and the note not: they say themselves which space they were made in.
        val early = server().apply { lose() }
        val unnoted = leftBehind(early, null)
        val restarted = app(early, unnoted)
        until({ "bytes alone ${restarted.kept()}" }) { restarted.kept().isEmpty() }
        assertEquals(listOf(Post("audio-1", "take-1.m4a", RECORDED_AT, null)), early.personalPosts.toList())

        // The bytes deleted and the note not: the take was sent or thrown away, so nothing goes.
        val late = server().apply { lose() }
        val bare = leftBehind(late, note(null), bytes = false)
        val again = app(late, bare)
        until({ "note alone ${again.kept()}" }) { again.kept().isEmpty() }
        assertEquals(emptyList<Post>(), late.personalPosts.toList())

        // The note written, then changed: a lost space hands it over, a note with no space is sent.
        for (space in listOf(SPACE, null)) {
            val server = server().apply { lose() }
            val data = leftBehind(server, note(space))
            val app = app(server, data)
            until({ "L388" }) { app.kept().isEmpty() }
            assertEquals(1, server.personalPosts.size, "note with space $space")
        }

        // The answer arrived and the file stayed: the same bytes are sent again and taken once.
        val server = server()
        val data = leftBehind(server, note(null))
        server.taken += "audio-1"
        val app = app(server, data)
        until({ "L397" }) { app.kept().isEmpty() }
        assertEquals(1, server.personalPosts.size)
        assertEquals(1, server.taken.size)
    }

    @Test fun `a note stays while the spaces or this one cannot be told and the answer then decides`() =
        runBlocking<Unit> {
            for (unanswered in listOf("list", "space")) {
                val server = server().apply {
                    lose()
                    if (unanswered == "list") spacesStatus = HttpStatusCode.InternalServerError
                    else itemStatus = HttpStatusCode.InternalServerError
                }
                val data = leftBehind(server, note(SPACE))
                ownTake(server, data)
                val app = app(server, data)
                until({ "a round with $unanswered unanswered" }) {
                    server.personalPosts.isNotEmpty() && app.kept().size == 2
                }
                delay(SETTLE_MILLIS)
                assertEquals(2, app.kept().size, unanswered)
                assertEquals(listOf("audio-marker"), server.personalPosts.map { it.bytes }, unanswered)
                server.personalPosts.clear()
                server.spacesStatus = HttpStatusCode.OK
                server.itemStatus = HttpStatusCode.NotFound
                App(server, app.data, app.takes, app.storage)
                until({ "L418" }) { server.personalPosts.size == 1 && app.kept().isEmpty() }
            }
        }

    @Test fun `a note of a space the person may write in is sent there and one they only read is handed over`() =
        runBlocking<Unit> {
            for ((role, sent) in listOf("editor" to (1 to 0), "viewer" to (0 to 1))) {
                val server = server().also { it.role = role }
                val data = leftBehind(server, note(SPACE))
                val app = app(server, data)
                until({ "L428" }) { app.kept().isEmpty() }
                delay(SETTLE_MILLIS)
                assertEquals(sent, server.spaceTaken.size to server.personalPosts.size, role)
            }
        }

    /** A take of the person's own in [data]: its sending shows that a round ran, which decides before it sends. */
    private fun ownTake(server: SurvivalServer, data: File, id: String = "n2") {
        val directory = File(data, "recordings/${hex(sha1("${server.url}\nu1"))}").apply { mkdirs() }
        File(directory, "$id.bin").writeText(note(null, id) + "\n" + "audio-marker")
    }

    @Test fun `a second window leaves alone the note of the first one's upload`() = runBlocking<Unit> {
        val server = server()
        val app = app(server)
        val screen = app.recorderScreen()
        val release = CompletableDeferred<Unit>()
        reach(Take.UPLOADING, server, screen, release)
        ownTake(server, app.data)
        App(server, app.data, app.takes, app.storage)
        until({ "the second window's round" }) { server.personalPosts.isNotEmpty() && app.kept().size == 2 }
        delay(SETTLE_MILLIS)
        assertEquals(listOf("audio-marker"), server.personalPosts.map { it.bytes })
        release.complete(Unit)
    }

    @Test fun `a note of a project that came back to an earlier run is sent to the person's own recordings`() =
        runBlocking<Unit> {
            // The device knows nothing of the space, as after a run that moved what it kept of it.
            val server = server().apply {
                lose()
                returned = true
            }
            val data = folder("data")
            app(server, data).learnsOfTheSpaces()
            delay(SETTLE_MILLIS)
            val directory = File(data, "recordings/${hex(sha1("${server.url}\nu1"))}").apply { mkdirs() }
            File(directory, "n1.bin").writeText(note(SPACE, project = ROOT) + "\n" + "audio-1")
            ownTake(server, data)
            val app = app(server, data)
            until({ "returned ${app.kept()}" }) { app.kept().isEmpty() }
            assertEquals(setOf("audio-marker", "audio-1"), server.personalPosts.map { it.bytes }.toSet())
            assertEquals(2, server.personalPosts.size)
        }

    @Test fun `a note stays while the project it names cannot be told and the answer then decides`() =
        runBlocking<Unit> {
            // The device knows nothing of the space, so only the project the note names can be asked about.
            val server = server().apply {
                lose()
                itemStatus = HttpStatusCode.InternalServerError
            }
            val data = folder("data")
            app(server, data).learnsOfTheSpaces()
            delay(SETTLE_MILLIS)
            val directory = File(data, "recordings/${hex(sha1("${server.url}\nu1"))}").apply { mkdirs() }
            File(directory, "n1.bin").writeText(note(SPACE, project = ROOT) + "\n" + "audio-1")
            ownTake(server, data)
            val app = app(server, data)
            until({ "undecided ${app.kept()}" }) { server.personalPosts.isNotEmpty() && app.kept().size == 2 }
            delay(SETTLE_MILLIS)
            assertEquals(2, app.kept().size)
            assertEquals(listOf("audio-marker"), server.personalPosts.map { it.bytes })
            // Nothing changes meanwhile, so no round follows another.
            val reads = server.listReads.get()
            delay(SETTLE_MILLIS)
            assertEquals(reads, server.listReads.get())

            server.itemStatus = HttpStatusCode.NotFound
            App(server, app.data, app.takes, app.storage)
            until({ "decided ${app.kept()}" }) { app.kept().isEmpty() }
            assertEquals(listOf("audio-marker", "audio-1"), server.personalPosts.map { it.bytes })
        }

    @Test fun `an upload that succeeded and a take thrown away send nothing more`() =
        runBlocking<Unit> {
            for (end in listOf("success", "discard")) {
                val server = server()
                val app = app(server)
                val screen = app.recorderScreen()
                server.spaceUpload = {
                    if (end == "success") HttpStatusCode.Created to "{}" else HttpStatusCode.InternalServerError to "{}"
                }
                onMain { screen.onAction(RecorderAction.Start) }
                onMain { screen.onAction(RecorderAction.Stop) }
                val phase = if (end == "success") RecorderPhase.IDLE else RecorderPhase.FAILED
                until({ "L459" }) { server.spacePosts.size == 1 && screen.state.value.phase == phase }
                if (end == "discard") onMain { screen.onAction(RecorderAction.Discard) }
                onMain { screen.close() }
                delay(SETTLE_MILLIS)
                assertEquals(1 to 0, server.spacePosts.size to server.personalPosts.size, end)
                assertEquals(emptyList<File>(), app.kept(), end)
                assertEquals(emptyList<String>(), app.takes.list()?.toList(), end)
            }
        }

    @Test fun `a refusal keeps the file for the next time and another person sends nothing of it`() =
        runBlocking<Unit> {
            for (status in listOf(HttpStatusCode.InternalServerError, HttpStatusCode.BadRequest)) {
                val server = server().apply { personalStatus = status }
                val data = leftBehind(server, note(null))
                val app = app(server, data)
                until({ "L475" }) { server.personalPosts.size >= 1 }
                delay(SETTLE_MILLIS)
                // A refusal is kept with the time it waits for, and an unavailable server is no refusal.
                val kept = setOf("bin", "json") + if (status == HttpStatusCode.BadRequest) setOf("wait") else emptySet()
                assertEquals(kept, app.kept().map { it.extension }.toSet(), "$status")

                val other = InMemorySessionStorage().apply { save(StoredSession(server.url, OTHER_TOKEN)) }
                server.personalPosts.clear()
                server.personalStatus = HttpStatusCode.Created
                // The other person has a take of their own, so that their round is seen to run.
                val theirs = File(app.data, "recordings/${hex(sha1("${server.url}\nu2"))}").apply { mkdirs() }
                File(theirs, "n2.bin").writeText(note(null, "n2") + "\n" + "audio-other")
                App(server, app.data, app.takes, other).signIn()
                App(server, app.data, app.takes, other)
                until({ "the other person's round" }) { server.personalPosts.isNotEmpty() }
                delay(SETTLE_MILLIS)
                assertEquals(listOf("audio-other"), server.personalPosts.map { it.bytes }, "$status")
                server.personalPosts.clear()

                App(server, app.data, app.takes, app.storage).signIn()
                // A window that starts, now that the device knows the person again.
                App(server, app.data, app.takes, app.storage)
                if (status == HttpStatusCode.BadRequest) {
                    // The server refused it, so it waits for longer than a server that is unavailable.
                    delay(SETTLE_MILLIS)
                    assertEquals(0 to kept.size, server.personalPosts.size to app.kept().size, "$status")
                } else {
                    until({ "back" }) { app.kept().none { it.name.startsWith("n1") } }
                    assertEquals(1, server.personalPosts.size, "$status")
                }
            }
        }

    @Test fun `a shared project that came back gets the recording at its event once`() = runBlocking<Unit> {
        val server = server()
        val app = app(server)
        val screen = app.recorderScreen("event-1")
        onMain { screen.onAction(RecorderAction.Start) }
        server.returned = true
        server.lose()
        app.learnsOfTheSpaces()
        until({ "the return is told" }) { server.toldReturned }
        delay(SETTLE_MILLIS * 2)
        assertEquals(RecorderPhase.RECORDING, screen.state.value.phase)
        server.spaceUpload = { HttpStatusCode.Created to "{}" }
        onMain { screen.onAction(RecorderAction.Stop) }
        until({ "L507 ${screen.state.value}" }) { screen.state.value == RecorderState() }
        delay(SETTLE_MILLIS)
        val taken = server.spaceTaken + server.personalPosts
        assertEquals(listOf("event-1"), taken.map { it.eventId })
        assertEquals(emptyList<File>(), app.kept())
    }

    @Test fun `an event moved where the person cannot write it leaves one recording of their own`() =
        runBlocking<Unit> {
            for (move in listOf(EventMove.UNREADABLE, EventMove.READ_ONLY)) {
                val server = server()
                val app = app(server)
                val screen = app.recorderScreen("event-1")
                onMain { screen.onAction(RecorderAction.Start) }
                server.eventMove = move
                onMain { screen.onAction(RecorderAction.Stop) }
                until({ "$move ${screen.state.value} ${app.kept()}" }) {
                    screen.state.value == RecorderState() && app.kept().isEmpty() && server.personalPosts.size == 1
                }
                delay(SETTLE_MILLIS)
                assertEquals(listOf(Post("audio-1", "take-1.m4a", RECORDED_AT, null)), server.personalPosts.toList())
                assertEquals(emptyList<Post>(), server.spaceTaken.toList(), "$move")
                assertEquals(listOf("event-1"), server.spacePosts.map { it.eventId }, "$move")
                onMain { screen.close() }
            }
        }

    @Test fun `a take an editor closes the screen on is handed over once`() = runBlocking<Unit> {
        val server = server()
        val app = app(server)
        val screen = app.recorderScreen()
        onMain { screen.onAction(RecorderAction.Start) }
        onMain { screen.close() }
        until({ "handed over ${app.kept()}" }) { app.kept().isEmpty() && server.personalPosts.isNotEmpty() }
        delay(SETTLE_MILLIS)
        assertEquals(listOf("audio-1"), server.personalPosts.map { it.bytes })
        assertEquals(emptyList<Post>(), server.spacePosts.toList())
    }
}
