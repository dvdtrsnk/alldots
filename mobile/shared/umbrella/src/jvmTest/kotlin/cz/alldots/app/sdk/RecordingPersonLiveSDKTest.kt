package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.presentation.LoginAction
import cz.alldots.app.presentation.Microphone
import cz.alldots.app.presentation.RecorderAction
import cz.alldots.app.presentation.RecorderPhase
import cz.alldots.app.presentation.RecorderProblem
import cz.alldots.app.presentation.RecorderState
import cz.alldots.app.presentation.RecorderViewModel
import cz.alldots.app.presentation.SessionAction
import cz.alldots.app.presentation.SessionPhase
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receive
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

internal const val PROJECT_SPACE = "bbbbbbbb-2222-4222-8222-222222222222"
private const val ROOT_PROJECT = "cccccccc-3333-4333-8333-333333333333"
internal const val EVENT_PAGE = "dddddddd-4444-4444-8444-444444444444"

/** The page of the event `ev-2`; every other event has [EVENT_PAGE]. */
internal const val OTHER_EVENT_PAGE = "eeeeeeee-5555-4555-8555-555555555555"
private const val WAIT_MILLIS = 15_000L
private const val SETTLE_MILLIS = 200L

/** An upload as the server got it: with whose session, to the shared project or not, and at which event. */
internal data class Arrived(val session: String, val inProject: Boolean, val event: String?, val bytes: String)

private val CREATED: suspend () -> HttpStatusCode = { HttpStatusCode.Created }

/** A shared project `ann` and `bob` may write in, and the own things of each. Each sign-in makes a new token. */
internal class PeopleServer {
    val arrived = CopyOnWriteArrayList<Arrived>()
    val roles = ConcurrentHashMap(mapOf("ann" to "editor", "bob" to "editor"))
    private val tokens = AtomicInteger()
    private val ended = ConcurrentHashMap.newKeySet<String>()

    /** What an upload is answered, once it arrived. */
    @Volatile var upload = CREATED

    /** Whether the list of spaces cannot be read. */
    @Volatile var spacesFail = false

    /** Whether the person is no member of the shared project any more. */
    @Volatile var projectGone = false

    /** Whether the events are gone: their pages are not found, and neither is an upload to one. */
    @Volatile var eventsGone = false

    /** Runs before the page of an event is answered. */
    @Volatile var page: suspend () -> Unit = {}

    private val server = embeddedServer(CIO, port = 0, host = "127.0.0.1") {
        routing { route("{...}") { handle { call.answer() } } }
    }.start(wait = false)

    val url = "http://127.0.0.1:${runBlocking { server.engine.resolvedConnectors().first().port }}"

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)

    /** The server no longer knows [token]. */
    fun end(token: String) {
        ended += token
    }

    private fun user(person: String) =
        """{"id":"id-$person","email":"$person@example.com","locale":"en","role":"member","createdAt":"2026-01-01"}"""

    private suspend fun ApplicationCall.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respondText(body, ContentType.Application.Json, status)

    private suspend fun ApplicationCall.answerUpload(isReadOnly: Boolean) {
        val body = if (isReadOnly) """{"error":{"code":"space_read_only"}}""" else "{}"
        val isGone = eventsGone && request.headers["X-Event-Id"] != null
        json(body, if (isReadOnly) HttpStatusCode.Forbidden else if (isGone) HttpStatusCode.NotFound else upload())
    }

    private suspend fun ApplicationCall.answerSpaces(person: String) {
        val space = """{"id":"$PROJECT_SPACE","role":"${roles[person]}","timezone":"UTC","locale":"en",""" +
            """"project":{"id":"$ROOT_PROJECT","name":"Root"}}"""
        val spaces = if (projectGone) "" else space
        if (spacesFail) json("{}", HttpStatusCode.InternalServerError) else json("""{"spaces":[$spaces]}""")
    }

    private suspend fun ApplicationCall.answerPage(path: String) {
        page()
        val page = if (path.endsWith("ev-2")) OTHER_EVENT_PAGE else EVENT_PAGE
        if (eventsGone) json("{}", HttpStatusCode.NotFound) else json("""{"eventId":"$page"}""")
    }

    private suspend fun ApplicationCall.answer() {
        val asked = request.path()
        val path = asked.removePrefix("/api/spaces/$PROJECT_SPACE")
        val token = request.headers[HttpHeaders.Authorization]?.removePrefix("Bearer ").orEmpty()
        val person = token.substringBefore('-')
        val bytes = if (request.httpMethod.value == "GET") "" else receive<ByteArray>().decodeToString()
        when {
            path == "/api/auth/login" -> {
                val who = bytes.substringAfter("\"email\":\"").substringBefore('@')
                json("""{"token":"$who-${tokens.incrementAndGet()}","user":${user(who)}}""")
            }
            token in ended -> json("{}", HttpStatusCode.Unauthorized)
            path == "/api/auth/session" -> json("""{"user":${user(person)}}""")
            path == "/api/auth/logout" -> json("{}")
            path == "/api/spaces" -> answerSpaces(person)
            projectGone && path != asked -> json("{}", HttpStatusCode.NotFound)
            path.startsWith("/api/events/pages/") -> answerPage(path)
            path == "/api/recordings" -> {
                arrived += Arrived(token, path != asked, request.headers["X-Event-Id"], bytes)
                answerUpload(isReadOnly = path != asked && roles[person] == "viewer")
            }
            else -> json("{}", HttpStatusCode.NotFound)
        }
    }
}

private suspend fun <T> main(block: () -> T): T = withContext(Dispatchers.Main) { block() }

private suspend fun until(what: () -> String, condition: () -> Boolean) {
    val met = withTimeoutOrNull(WAIT_MILLIS) {
        while (!condition()) delay(10)
        true
    }
    check(met == true) { "never: ${what()}" }
}

/** Where a recording is made: among the person's own things, at an event of theirs, or at one of the shared project. */
internal enum class MadeAt(val event: String?, val inProject: Boolean) {
    OWN(null, false),
    AT_EVENT("ev-1", false),
    IN_PROJECT("ev-1", true),
}

/** A device with two windows over one directory: the person changes in one, and the other holds the recorder. */
internal class RecordingDevice(private val closers: MutableList<suspend () -> Unit>) {
    val server = PeopleServer().also { server -> closers += { server.stop() } }
    val storage = InMemorySessionStorage()
    val data: File = Files.createTempDirectory("alldots-data").toFile()
    private val takes: File = Files.createTempDirectory("alldots-takes").toFile()
    val recorder = FileRecorder(takes)
    private val microphone = Microphone(recorder)
    private val front = window()
    private val behind = window()
    private val session = front.sessionViewModel().also { closers += { main { it.close() } } }

    val token: String get() = checkNotNull(storage.load()).token

    private fun window() = HomeSDK(
        sessionStorage = storage,
        microphone = microphone,
        dataDirectory = data.path,
        previewServerUrl = { server.url },
    )

    /** Signs [person] in, whoever was signed in before, and returns the token of the new session. */
    suspend fun signIn(person: String): String {
        if (storage.load() != null) signOut()
        val login = main { front.loginViewModel() }
        main { login.onAction(LoginAction.SignIn("$person@example.com", "secret")) }
        until({ "$person signed in: ${login.state.value}" }) { session.state.value.phase == SessionPhase.SIGNED_IN }
        main { login.close() }
        return token
    }

    suspend fun signOut() {
        main { session.onAction(SessionAction.SignOut) }
        until({ "signed out" }) { session.state.value.phase == SessionPhase.SIGNED_OUT && storage.load() == null }
    }

    /** The server refuses the session, which the window in front learns from a request of its own. */
    suspend fun sessionRefused() {
        server.end(token)
        val list = main { front.recordings.recordingsViewModel() }
        until({ "refused" }) { storage.load() == null }
        main { list.close() }
    }

    suspend fun recorder(made: MadeAt, inFront: Boolean = false): RecorderViewModel {
        val window = if (inFront) front else behind
        val screen = main {
            val space = if (made.inProject) window.space(PROJECT_SPACE) else null
            space?.recorderViewModel(made.event) ?: window.recordings.recorderViewModel(made.event)
        }
        closers += { main { screen.close() } }
        // The role is read before anything is recorded.
        delay(SETTLE_MILLIS)
        return screen
    }

    fun kept(): List<String> = File(data, "recordings").walkTopDown().filter { it.isFile }.map { it.name }.toList()

    /** The files the microphone wrote that are still there. */
    fun recorded(): List<String> = takes.list().orEmpty().toList()

    suspend fun RecorderViewModel.start() {
        main { onAction(RecorderAction.Start) }
        // The name is read from the files of the device.
        delay(SETTLE_MILLIS)
    }

    /** A recording of the person signed in that is sent, so that the recorder has made requests for them. */
    suspend fun RecorderViewModel.sentOnce() {
        start()
        main { onAction(RecorderAction.Stop) }
        until({ "sent once ${state.value}" }) { state.value == RecorderState() }
        server.arrived.clear()
    }

    suspend fun RecorderViewModel.saysItIsKept(label: String) {
        until({ "$label: said, but ${state.value}, ${server.arrived}" }) { state.value.keptForItsPerson }
        assertEquals(RecorderState(keptForItsPerson = true), state.value, label)
    }

    /** Kept until `ann` is back and a window is connected, and then sent once, as her own unless [inProject]. */
    suspend fun reachesAnn(
        label: String,
        bytes: String = "audio-1",
        inProject: Boolean = false,
        event: String? = null,
    ) {
        assertEquals(2, kept().size, "$label: kept for ann")
        server.arrived.clear()
        val ann = signIn("ann")
        window()
        until({ "$label: sent ${kept()}" }) { kept().isEmpty() }
        delay(SETTLE_MILLIS)
        assertEquals(listOf(Arrived(ann, inProject, event, bytes)), server.arrived.toList(), label)
    }
}

/** Whose a recording is when the person changes in one window of the iPad while another holds the recorder. */
@OptIn(ExperimentalCoroutinesApi::class)
class RecordingPersonLiveSDKTest {
    private val closers = CopyOnWriteArrayList<suspend () -> Unit>()

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        runBlocking { closers.reversed().forEach { it() } }
        Dispatchers.resetMain()
    }

    private fun each(
        places: List<MadeAt> = MadeAt.entries,
        test: suspend RecordingDevice.(MadeAt) -> Unit,
    ) = runBlocking<Unit> {
        for (made in places) RecordingDevice(closers).test(made)
    }

    @Test fun `a recording stopped after another person signed in is kept for the one who started it`() = each { made ->
        signIn("ann")
        val screen = recorder(made)
        screen.start()
        signIn("bob")
        main { screen.onAction(RecorderAction.Stop) }
        screen.saysItIsKept("$made")
        delay(SETTLE_MILLIS)
        assertEquals(emptyList(), server.arrived.toList(), "$made")
        reachesAnn("$made")
    }

    @Test fun `the next person waits for the recording of the one before and each has their own`() = each { made ->
        signIn("ann")
        val first = recorder(made)
        first.start()
        val bob = signIn("bob")
        val others = listOf(recorder(MadeAt.AT_EVENT), recorder(MadeAt.AT_EVENT, inFront = true))
        for (other in others) {
            other.start()
            assertEquals(RecorderProblem.ANOTHER_RECORDING, other.state.value.problem, "$made")
            assertEquals(RecorderPhase.RECORDING, first.state.value.phase, "$made")
        }
        main { first.onAction(RecorderAction.Stop) }
        first.saysItIsKept("$made")
        for (other in others) {
            main { other.onAction(RecorderAction.Retry) }
            assertEquals(RecorderPhase.RECORDING, other.state.value.phase, "$made")
            main { other.onAction(RecorderAction.Stop) }
            until({ "$made sent ${other.state.value}" }) { other.state.value == RecorderState() }
        }
        val sent = listOf("audio-2", "audio-3").map { Arrived(bob, false, EVENT_PAGE, it) }
        assertEquals(sent, server.arrived.toList(), "$made")
        reachesAnn("$made")
    }

    @Test fun `nothing goes out for the next person while the page of the event is asked for`() =
        each(listOf(MadeAt.AT_EVENT, MadeAt.IN_PROJECT)) { made ->
            signIn("ann")
            val screen = recorder(made)
            val asked = CompletableDeferred<Unit>()
            val answer = CompletableDeferred<Unit>()
            server.page = {
                asked.complete(Unit)
                answer.await()
            }
            screen.start()
            main { screen.onAction(RecorderAction.Stop) }
            asked.await()
            signIn("bob")
            answer.complete(Unit)
            screen.saysItIsKept("$made")
            assertEquals(emptyList(), server.arrived.toList(), "$made")
            reachesAnn("$made")
        }

    @Test fun `an upload under way when the person changes is done when it succeeds and kept when it fails`() {
        for (status in listOf(HttpStatusCode.Created, HttpStatusCode.InternalServerError)) {
            each { made ->
                val ann = signIn("ann")
                val screen = recorder(made)
                val answer = CompletableDeferred<Unit>()
                server.upload = {
                    answer.await()
                    status
                }
                screen.start()
                main { screen.onAction(RecorderAction.Stop) }
                until({ "$made arrived" }) { server.arrived.size == 1 }
                signIn("bob")
                answer.complete(Unit)
                if (status == HttpStatusCode.Created) {
                    until({ "$made done ${screen.state.value}" }) { screen.state.value == RecorderState() }
                    assertEquals(emptyList(), kept(), "$made")
                } else {
                    screen.saysItIsKept("$made")
                }
                assertEquals(listOf(ann), server.arrived.map { it.session }, "$made")
                server.upload = CREATED
                if (status != HttpStatusCode.Created) reachesAnn("$made")
            }
        }
    }

    @Test fun `a retry after the person changed sends nothing`() {
        for (imported in listOf(false, true)) {
            each { made ->
                signIn("ann")
                val screen = recorder(made)
                server.upload = { HttpStatusCode.InternalServerError }
                if (imported) {
                    val file = File(Files.createTempDirectory("alldots-import").toFile(), "a.m4a")
                    file.writeText("file")
                    main { screen.onAction(RecorderAction.Import(file.path)) }
                } else {
                    screen.start()
                    main { screen.onAction(RecorderAction.Stop) }
                }
                until({ "failed ${screen.state.value}" }) { screen.state.value.phase == RecorderPhase.FAILED }
                server.upload = CREATED
                signIn("bob")
                main { screen.onAction(RecorderAction.Retry) }
                screen.saysItIsKept("$made imported=$imported")
                assertEquals(1, server.arrived.size, "$made imported=$imported")
                reachesAnn("$made imported=$imported", if (imported) "file" else "audio-1")
            }
        }
    }

    @Test fun `the same person signed in anew has the recording where it was made`() {
        for (requested in listOf(false, true)) {
            each { made ->
                signIn("ann")
                val screen = recorder(made)
                if (requested) screen.sentOnce()
                screen.start()
                val again = signIn("ann")
                main { screen.onAction(RecorderAction.Stop) }
                until({ "$made arrived, ${screen.state.value}" }) { screen.state.value == RecorderState() }
                delay(SETTLE_MILLIS)
                val seen = server.arrived.map { Triple(it.session, it.inProject, it.event) }
                val page = made.event?.let { EVENT_PAGE }
                assertEquals(listOf(Triple(again, made.inProject, page)), seen, "$made requested=$requested")
                assertEquals(emptyList(), kept(), "$made requested=$requested")
            }
        }
    }

    @Test fun `a recording the next person starts in the window left open is sent for them`() {
        for (requested in listOf(false, true)) {
            each { made ->
                signIn("ann")
                val screen = recorder(made)
                if (requested) screen.sentOnce()
                val bob = signIn("bob")
                screen.start()
                main { screen.onAction(RecorderAction.Stop) }
                until({ "$made arrived, ${screen.state.value}" }) { screen.state.value == RecorderState() }
                val seen = server.arrived.map { it.session to it.inProject }
                assertEquals(listOf(bob to made.inProject), seen, "$made requested=$requested")
            }
        }
    }

    @Test fun `a recording the next person may not add to the project becomes their own`() {
        for (next in listOf("bob", "ann")) {
            for (roleIsRead in listOf(true, false)) {
                each(listOf(MadeAt.IN_PROJECT)) { made ->
                    signIn("ann")
                    val screen = recorder(made)
                    val session = signIn(next)
                    screen.start()
                    server.roles[next] = "viewer"
                    // The refusal alone says it: the list of spaces that names the role may not be had.
                    server.spacesFail = !roleIsRead
                    main { screen.onAction(RecorderAction.Stop) }
                    until({ "$next own ${screen.state.value} ${kept()}" }) {
                        screen.state.value == RecorderState(ownPlace = true) && kept().isEmpty()
                    }
                    val seen = server.arrived.map { Triple(it.session, it.inProject, it.event) }
                    val sent = listOf(Triple(session, true, EVENT_PAGE), Triple(session, false, null))
                    assertEquals(sent, seen, "$next $roleIsRead")
                }
            }
        }
    }

    @Test fun `a recording of the project whose screen goes with the session is kept for its person`() {
        for (paused in listOf(false, true)) {
            for (refused in listOf(false, true)) {
                for (next in listOf(null, "bob")) {
                    each(listOf(MadeAt.IN_PROJECT)) { made ->
                        signIn("ann")
                        val screen = recorder(made)
                        screen.start()
                        if (paused) main { screen.onAction(RecorderAction.Pause) }
                        if (refused) sessionRefused() else signOut()
                        next?.let { signIn(it) }
                        main { screen.close() }
                        delay(SETTLE_MILLIS)
                        assertEquals(emptyList(), server.arrived.toList())
                        reachesAnn("paused=$paused refused=$refused next=$next")
                    }
                }
            }
        }
    }

    @Test fun `a file the device cannot write stays until it can`() = each { made ->
        signIn("ann")
        val screen = recorder(made)
        screen.start()
        signIn("bob")
        // A file where the directory of the recordings would be keeps the device from writing one.
        val blocked = File(data, "recordings").apply { writeText("") }
        main { screen.onAction(RecorderAction.Stop) }
        until({ "failed ${screen.state.value}" }) { screen.state.value.phase == RecorderPhase.FAILED }
        main { screen.onAction(RecorderAction.Retry) }
        delay(SETTLE_MILLIS)
        assertEquals(RecorderPhase.FAILED, screen.state.value.phase, "$made")
        check(blocked.delete())
        main { screen.onAction(RecorderAction.Retry) }
        screen.saysItIsKept("$made")
        assertEquals(emptyList(), server.arrived.toList(), "$made")
        reachesAnn("$made")
    }
}
