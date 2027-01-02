package cz.alldots.app.presentation

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.KeptTake
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SignedInPerson
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceTakes
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private val KEPT = RecorderState(keptForItsPerson = true)

/** A device that logs for whom it keeps a take and what becomes of it. */
internal class NamedTakes : SpaceTakes {
    val log = mutableListOf<String>()

    /** The event each kept take was made at. */
    val events = mutableListOf<String?>()
    var gone = false
    var keeps = true
    var writes = true
    override val lost = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    override val changed = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    override fun isLost(): Boolean = gone

    override suspend fun prepare() = Unit

    override fun keep(audio: CapturedAudio, eventId: String?, person: String): KeptTake? {
        if (!keeps) return null
        log += "keep:$person"
        events += eventId
        return object : KeptTake {
            override fun drop() {
                log += "drop"
            }

            override fun leave() {
                log += "leave"
            }

            override fun handOver(): Boolean {
                log += "handOver"
                return writes
            }

            override fun handOverLater() {
                log += "handOverLater"
            }
        }
    }
}

/** What goes out, with the account it went out for; [answer] is given to each upload after its request went out. */
internal class AccountedRecordings(var answer: suspend () -> RepositoryResult<Unit>) : RecordingsRepository {
    val sent = mutableListOf<String>()

    override suspend fun list(eventId: String?) = error("not used")

    override suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        sent += "${TestDevice.signedIn} $eventId"
        return answer()
    }
}

/** Whose a recording is when the person signed in is not the one who started it. */
@OptIn(ExperimentalCoroutinesApi::class)
class RecorderPersonTest : MainDispatcherTest() {
    private enum class Place { OWN, SPACE }

    private val ok: suspend () -> RepositoryResult<Unit> = { RepositoryResult.Content(Unit) }
    private val off: suspend () -> RepositoryResult<Unit> = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

    private inner class Window(place: Place, event: String? = "ev-1", answer: suspend () -> RepositoryResult<Unit>) {
        var role = SpaceRole.EDITOR
        val asked = mutableListOf<String?>()
        val access = SpaceAccess {
            if (heldBack() == null) role.also { asked += TestDevice.signedIn } else null
        }
        val takes = NamedTakes()
        val server = AccountedRecordings(answer)
        val recorder = LoggedRecorder()
        var page: suspend () -> RepositoryResult<String> = { RepositoryResult.Content("page") }
        val screen = RecorderViewModel(
            event, Microphone(recorder), server, { heldBack() ?: page() }, TestDevice::signIn,
            access = access.takeIf { place == Place.SPACE },
            takes = takes.takeIf { place == Place.SPACE },
            ownKeeper = takes.takeIf { place == Place.OWN },
        )
        val state get() = screen.state.value
        val fileDeleted get() = "delete:take.m4a" in recorder.log

        fun act(vararg actions: RecorderAction) = actions.forEach(screen::onAction)
    }

    private fun TestScope.window(
        place: Place,
        event: String? = "ev-1",
        answer: suspend () -> RepositoryResult<Unit> = ok,
    ) = Window(place, event, answer).also { runCurrent() }

    private fun eachPlace(test: suspend TestScope.(Place) -> Unit) = runTest(dispatcher) {
        for (place in Place.entries) {
            TestDevice.signedIn = "me"
            TestDevice.names = KNOWN_PEOPLE
            test(place)
        }
    }

    @Test fun `a recording is kept for its person when another one or nobody is signed in at the stop`() =
        eachPlace { place ->
            for (next in listOf("other", null)) {
                TestDevice.signedIn = "me"
                val window = window(place)
                window.act(RecorderAction.Start)
                runCurrent()
                TestDevice.signedIn = next
                window.act(RecorderAction.Stop)
                runCurrent()
                assertEquals(emptyList<String>(), window.server.sent, "$place $next")
                assertEquals(listOf("keep:me", "handOver"), window.takes.log, "$place $next")
                assertEquals(KEPT, window.state, "$place $next")
                assertTrue(window.fileDeleted, "$place $next")
                window.screen.close()
                runCurrent()
                assertEquals(listOf("keep:me", "handOver"), window.takes.log, "$place $next")
            }
        }

    @Test fun `nothing more goes out once the person changed while the page was asked for`() = eachPlace { place ->
        for (page in listOf(RepositoryResult.Content("page"), RepositoryResult.Failure(FailureKind.NOT_FOUND))) {
            TestDevice.signedIn = "me"
            val window = window(place)
            val gate = CompletableDeferred<Unit>()
            window.page = {
                gate.await()
                page
            }
            window.act(RecorderAction.Start, RecorderAction.Stop)
            runCurrent()
            TestDevice.signedIn = "other"
            gate.complete(Unit)
            runCurrent()
            assertEquals(emptyList<String>(), window.server.sent, "$place $page")
            assertEquals(KEPT, window.state, "$place $page")
            assertEquals(listOf("keep:me", "handOver"), window.takes.log, "$place $page")
            window.screen.close()
        }
    }

    @Test fun `an upload under way is waited for and kept for its person only when it fails`() = eachPlace { place ->
        for (succeeds in listOf(true, false)) {
            TestDevice.signedIn = "me"
            val gate = CompletableDeferred<Unit>()
            val window = window(place) {
                gate.await()
                if (succeeds) ok() else off()
            }
            window.act(RecorderAction.Start, RecorderAction.Stop)
            runCurrent()
            TestDevice.signedIn = "other"
            // The next person is no member of the space, which says nothing of the recording.
            window.takes.gone = true
            window.takes.lost.emit(Unit)
            runCurrent()
            assertEquals(RecorderPhase.UPLOADING, window.state.phase, "$place")
            gate.complete(Unit)
            runCurrent()
            assertEquals(listOf("me page"), window.server.sent, "$place")
            assertEquals(if (succeeds) RecorderState() else KEPT, window.state, "$place $succeeds")
            val end = if (succeeds) "drop" else "handOver"
            assertEquals(listOf("keep:me", end), window.takes.log, "$place $succeeds")
            window.screen.close()
        }
    }

    @Test fun `a retry after the person changed sends nothing and keeps the file`() = eachPlace { place ->
        for (start in listOf(RecorderAction.Start, RecorderAction.Import("/tmp/a.m4a"))) {
            TestDevice.signedIn = "me"
            val window = window(place, answer = off)
            window.act(start, RecorderAction.Stop)
            runCurrent()
            assertEquals(RecorderPhase.FAILED, window.state.phase, "$place $start")
            TestDevice.signedIn = "other"
            window.act(RecorderAction.Retry)
            runCurrent()
            assertEquals(listOf("me page"), window.server.sent, "$place $start")
            assertEquals(KEPT, window.state, "$place $start")
            assertEquals(listOf("keep:me", "handOver"), window.takes.log, "$place $start")
            window.screen.close()
        }
    }

    @Test fun `the same person signed in anew sends the recording with the new session`() = eachPlace { place ->
        for (before in listOf(false, true)) {
            TestDevice.signedIn = "me"
            val window = window(place)
            if (before) window.act(RecorderAction.Import("/tmp/a.m4a"))
            runCurrent()
            window.server.sent.clear()
            window.act(RecorderAction.Start)
            runCurrent()
            TestDevice.signedIn = "me-again"
            window.act(RecorderAction.Stop)
            runCurrent()
            assertEquals(listOf("me-again page"), window.server.sent, "$place $before")
            assertEquals(RecorderState(), window.state, "$place $before")
            window.screen.close()
        }
    }

    @Test fun `a person signed in anew while the page was asked for has a failed upload that a retry sends`() =
        eachPlace { place ->
            val window = window(place)
            val gate = CompletableDeferred<Unit>()
            window.page = {
                gate.await()
                RepositoryResult.Failure(FailureKind.NOT_FOUND)
            }
            window.act(RecorderAction.Start, RecorderAction.Stop)
            runCurrent()
            TestDevice.signedIn = "me-again"
            gate.complete(Unit)
            runCurrent()
            assertEquals(RecorderPhase.FAILED, window.state.phase, "$place")
            assertTrue("handOver" !in window.takes.log, "$place: an upload held back does not say the event is gone")
            window.page = { RepositoryResult.Content("page") }
            window.act(RecorderAction.Retry)
            runCurrent()
            assertEquals(listOf("me-again page"), window.server.sent, "$place")
            assertEquals(RecorderState(), window.state, "$place")
            window.screen.close()
        }

    @Test fun `a recording the next person starts in the window left open is theirs`() = eachPlace { place ->
        val window = window(place)
        window.act(RecorderAction.Import("/tmp/a.m4a"))
        runCurrent()
        TestDevice.signedIn = "other"
        window.takes.log.clear()
        window.act(RecorderAction.Start, RecorderAction.Stop)
        runCurrent()
        assertEquals(listOf("me page", "other page"), window.server.sent, "$place")
        assertEquals(RecorderState(), window.state, "$place")
        assertEquals(listOf("keep:other", "drop"), window.takes.log, "$place")
        window.screen.close()
    }

    @Test fun `a recording of the next person who can only read the space becomes theirs`() = runTest(dispatcher) {
        val window = window(Place.SPACE, answer = { RepositoryResult.Failure(FailureKind.UNAUTHORIZED) })
        TestDevice.signedIn = "other"
        window.asked.clear()
        window.act(RecorderAction.Start)
        window.role = SpaceRole.VIEWER
        window.act(RecorderAction.Stop)
        runCurrent()
        assertEquals(listOf("other page"), window.server.sent)
        assertEquals(listOf<String?>("other"), window.asked)
        assertEquals(RecorderState(ownPlace = true), window.state)
        assertEquals(listOf("keep:other", "handOver"), window.takes.log)
        window.screen.close()
    }

    @Test fun `what the next person may do in the space decides nothing about the recording`() = runTest(dispatcher) {
        for (cause in listOf("viewer", "lost", "reached")) {
            TestDevice.signedIn = "me"
            val window = window(Place.SPACE, answer = off)
            window.act(RecorderAction.Start)
            runCurrent()
            val asked = window.asked.size
            suspend fun happens() {
                when (cause) {
                    "viewer" -> window.access.writeRefused()
                    "lost" -> {
                        window.takes.gone = true
                        window.takes.lost.emit(Unit)
                    }
                    else -> window.takes.changed.emit(Unit)
                }
                runCurrent()
            }
            TestDevice.signedIn = "other"
            happens()
            assertEquals(RecorderPhase.RECORDING, window.state.phase, cause)
            window.act(RecorderAction.Stop)
            runCurrent()
            assertEquals(KEPT, window.state, cause)
            window.screen.close()

            TestDevice.signedIn = "me"
            val failed = window(Place.SPACE, answer = off)
            failed.act(RecorderAction.Start, RecorderAction.Stop)
            runCurrent()
            val known = failed.asked.size
            TestDevice.signedIn = "other"
            if (cause == "viewer") failed.access.writeRefused()
            if (cause == "lost") {
                failed.takes.gone = true
                failed.takes.lost.emit(Unit)
            }
            if (cause == "reached") failed.takes.changed.emit(Unit)
            runCurrent()
            assertEquals(KEPT, failed.state, "failed, $cause")
            assertEquals(listOf("keep:me", "handOver"), failed.takes.log, "failed, $cause")
            assertEquals(asked to known, window.asked.size to failed.asked.size, cause)
            failed.screen.close()
        }
    }

    @Test fun `a file the device cannot keep stays and a retry keeps it, also for a member who can only read`() =
        eachPlace { place ->
            for (readOnly in listOf(false, true)) {
                for (cause in listOf("cannot keep", "cannot write")) {
                    val label = "$place $readOnly $cause"
                    TestDevice.signedIn = "me"
                    val window = window(place)
                    window.takes.keeps = cause != "cannot keep"
                    window.takes.writes = cause != "cannot write"
                    window.act(RecorderAction.Start)
                    runCurrent()
                    TestDevice.signedIn = "other"
                    if (readOnly) window.access.writeRefused()
                    window.act(RecorderAction.Stop)
                    runCurrent()
                    assertEquals(RecorderPhase.FAILED, window.state.phase, label)
                    assertEquals(RecorderProblem.UPLOAD_FAILED, window.state.problem, label)
                    assertTrue(window.state.canRetry && !window.fileDeleted, label)

                    window.takes.keeps = true
                    window.takes.writes = true
                    window.act(RecorderAction.Retry)
                    runCurrent()
                    assertEquals(KEPT, window.state, label)
                    assertEquals(1, window.takes.log.count { it == "keep:me" }, label)
                    assertEquals(emptyList<String>(), window.server.sent, label)
                    window.screen.close()
                }
            }
        }

    @Test fun `a retry keeps the file of a viewer whose person changed after the failure`() = runTest(dispatcher) {
        val window = window(Place.SPACE, answer = off)
        window.takes.keeps = false
        window.act(RecorderAction.Start)
        window.role = SpaceRole.VIEWER
        window.access.writeRefused()
        window.act(RecorderAction.Stop)
        runCurrent()
        assertEquals(RecorderPhase.FAILED, window.state.phase)
        window.server.sent.clear()
        window.act(RecorderAction.Retry)
        runCurrent()
        assertEquals(emptyList<String>(), window.server.sent, "a viewer retries nothing of their own")

        TestDevice.signedIn = "other"
        window.takes.keeps = true
        window.act(RecorderAction.Retry)
        runCurrent()
        assertEquals(KEPT, window.state)
        assertEquals(listOf("keep:me", "handOver"), window.takes.log)
        window.screen.close()
    }

    @Test fun `a person who is back has the file handed over once the server is reached`() = runTest(dispatcher) {
        for (lost in listOf(false, true)) {
            TestDevice.signedIn = "me"
            val window = window(Place.SPACE)
            window.takes.keeps = false
            window.act(RecorderAction.Start)
            runCurrent()
            TestDevice.signedIn = "other"
            window.act(RecorderAction.Stop)
            runCurrent()
            assertEquals(RecorderPhase.FAILED, window.state.phase, "$lost")
            window.role = SpaceRole.VIEWER
            window.access.writeRefused()
            window.takes.gone = lost
            runCurrent()
            window.takes.keeps = true
            TestDevice.signedIn = "me-again"
            window.takes.changed.emit(Unit)
            runCurrent()
            assertEquals(RecorderState(ownPlace = !lost), window.state, "$lost")
            assertEquals(listOf("keep:me", "handOver"), window.takes.log, "$lost")
            window.screen.close()
        }
    }

    @Test fun `a copy whose note cannot be written is left to the outbox when the screen goes`() =
        runTest(dispatcher) {
            val window = window(Place.SPACE)
            window.takes.writes = false
            window.act(RecorderAction.Start)
            runCurrent()
            TestDevice.signedIn = "other"
            window.act(RecorderAction.Stop)
            runCurrent()
            window.screen.close()
            runCurrent()
            assertEquals(listOf("keep:me", "handOver", "handOver", "handOverLater"), window.takes.log)
            assertTrue(window.fileDeleted)
        }

    @Test fun `a person the device has no name for is known by their session alone`() = eachPlace { place ->
        TestDevice.names = mapOf("other" to "other")
        val window = window(place)
        window.act(RecorderAction.Start, RecorderAction.Stop)
        runCurrent()
        assertEquals(listOf("me page"), window.server.sent, "$place")
        assertEquals(RecorderState(), window.state, "$place")
        assertEquals(emptyList<String>(), window.takes.log, "$place")

        for (next in listOf("other", "me-again", null)) {
            TestDevice.signedIn = "me"
            window.act(RecorderAction.Start)
            runCurrent()
            TestDevice.signedIn = next
            window.act(RecorderAction.Stop)
            runCurrent()
            assertEquals(RecorderPhase.FAILED, window.state.phase, "$place $next")
            assertEquals(listOf("me page"), window.server.sent, "$place $next")
            window.act(RecorderAction.Discard)
        }
        window.screen.close()
    }

    @Test fun `with nobody signed in no recording begins and no file is taken`() = eachPlace { place ->
        TestDevice.signedIn = null
        val window = window(place)
        try {
            window.act(RecorderAction.Start)
            assertEquals(listOf("permission"), window.recorder.log, "$place")
            assertEquals(RecorderProblem.START_FAILED, window.state.problem, "$place")
            window.act(RecorderAction.Discard, RecorderAction.Import("/tmp/a.m4a"))
            assertEquals(listOf("permission"), window.recorder.log, "$place")
            assertEquals(RecorderProblem.IMPORT_FAILED, window.state.problem, "$place")
            window.recorder.allowed = false
            window.act(RecorderAction.Discard, RecorderAction.Start)
            assertEquals(RecorderProblem.PERMISSION_DENIED, window.state.problem, "$place: asked before the person")

            window.recorder.allowed = true
            TestDevice.signedIn = "me"
            window.act(RecorderAction.Retry, RecorderAction.Stop)
            runCurrent()
            assertEquals(listOf("me page"), window.server.sent, "$place")
        } finally {
            // The clock of a recording that began would keep a failed test from ending.
            window.screen.close()
        }
    }

    /** Where a recording is as its screen goes or is told to leave it. */
    private enum class At { RECORDING, PAUSED, UPLOADING, FAILED }

    /** A window whose recording of `me` is at [at]. */
    private fun TestScope.windowAt(place: Place, at: At): Window {
        TestDevice.signedIn = "me"
        val window = window(place, answer = { if (at == At.FAILED) off() else awaitCancellation() })
        window.act(RecorderAction.Start)
        runCurrent()
        if (at == At.PAUSED) window.act(RecorderAction.Pause)
        if (at == At.UPLOADING || at == At.FAILED) window.act(RecorderAction.Stop)
        runCurrent()
        return window
    }

    /** What the device is told of a take left at [at]: only a space's whose microphone was open becomes the own one. */
    private fun left(place: Place, at: At): List<String> {
        val isRunning = at == At.RECORDING || at == At.PAUSED
        return listOf("keep:me", if (place == Place.SPACE && isRunning) "handOver" else "leave")
    }

    @Test fun `a screen that goes leaves its recording to the device and nothing of it is deleted`() =
        eachPlace { place ->
            for (at in At.entries) {
                for (next in listOf("me", "me-again", "other", null)) {
                    val window = windowAt(place, at)
                    TestDevice.signedIn = next
                    window.screen.close()
                    runCurrent()
                    assertEquals(left(place, at), window.takes.log, "$place $at $next")
                    assertEquals(listOf<String?>("ev-1"), window.takes.events, "$place $at $next")
                    assertTrue(window.fileDeleted && "cancel" !in window.recorder.log, "$place $at $next")
                }
            }
        }

    @Test fun `a recording the person throws away is not left to the device`() = eachPlace { place ->
        for (at in At.entries) {
            val window = windowAt(place, at)
            window.act(RecorderAction.Discard)
            window.screen.close()
            runCurrent()
            val isRunning = at == At.RECORDING || at == At.PAUSED
            assertEquals(if (isRunning) emptyList() else listOf("keep:me", "drop"), window.takes.log, "$place $at")
        }
    }

    @Test fun `a recorder told to leave closes the microphone and says who the device keeps it for`() =
        eachPlace { place ->
            for (at in At.entries) {
                for (next in listOf("me", "me-again", "other", null)) {
                    val label = "$place $at $next"
                    val window = windowAt(place, at)
                    TestDevice.signedIn = next
                    window.act(RecorderAction.Leave)
                    assertEquals(RecorderState(keptForItsPerson = next != "me"), window.state, label)
                    assertEquals(left(place, at), window.takes.log, label)
                    assertTrue("stop" in window.recorder.log && window.fileDeleted, label)
                    val told = window.recorder.log.size
                    window.act(RecorderAction.Leave)
                    window.screen.close()
                    runCurrent()
                    assertEquals(left(place, at), window.takes.log, label)
                    assertEquals(told, window.recorder.log.size, label)
                }
            }
        }

    @Test fun `a recorder told to leave keeps what the device cannot as a failed upload`() = eachPlace { place ->
        for (at in At.entries) {
            val window = windowAt(place, At.RECORDING)
            window.takes.keeps = false
            if (at == At.FAILED) window.server.answer = off
            if (at == At.PAUSED) window.act(RecorderAction.Pause)
            if (at == At.UPLOADING || at == At.FAILED) window.act(RecorderAction.Stop)
            runCurrent()
            TestDevice.signedIn = null
            window.act(RecorderAction.Leave)
            runCurrent()
            assertEquals(RecorderPhase.FAILED, window.state.phase, "$place $at")
            assertEquals(RecorderProblem.UPLOAD_FAILED, window.state.problem, "$place $at")
            assertTrue(!window.fileDeleted && "stop" in window.recorder.log, "$place $at")
            window.screen.close()
            runCurrent()
            assertTrue(window.fileDeleted, "$place $at: it goes with its screen")
        }
    }

    @Test fun `leaving without a recording changes nothing but ends the question for the microphone`() =
        eachPlace { place ->
            val window = window(place)
            window.recorder.answers = false
            window.act(RecorderAction.Start, RecorderAction.Leave)
            window.recorder.waiting.single()(true)
            assertEquals(RecorderState(), window.state, "$place")
            assertEquals(listOf("permission"), window.recorder.log, "$place")

            window.act(RecorderAction.Start)
            window.recorder.waiting.last()(false)
            val refused = window.state
            assertEquals(RecorderProblem.PERMISSION_DENIED, refused.problem, "$place")
            window.act(RecorderAction.Leave)
            assertEquals(refused, window.state, "$place")
            window.screen.close()
        }

    @Test fun `a microphone that left no file as the recorder leaves is a capture problem`() = eachPlace { place ->
        val window = windowAt(place, At.RECORDING)
        window.recorder.stopped = null
        TestDevice.signedIn = null
        window.act(RecorderAction.Leave)
        assertEquals(RecorderState(RecorderPhase.FAILED, problem = RecorderProblem.CAPTURE_FAILED), window.state)
        assertEquals(emptyList<String>(), window.takes.log, "$place")
        window.screen.close()
    }

    @Test fun `what the next person may do in the space says nothing of a recording whose screen goes`() =
        runTest(dispatcher) {
            for (next in listOf("me", "other")) {
                val window = windowAt(Place.SPACE, At.UPLOADING)
                TestDevice.signedIn = next
                window.takes.gone = true
                window.screen.close()
                runCurrent()
                val end = if (next == "me") "handOver" else "leave"
                assertEquals(listOf("keep:me", end), window.takes.log, next)
            }
        }

    @Test fun `a running recording of a space whose screen goes is kept for its person whoever is signed in`() =
        runTest(dispatcher) {
            for (next in listOf("me", "me-again", "other", null)) {
                for (paused in listOf(false, true)) {
                    TestDevice.signedIn = "me"
                    val window = window(Place.SPACE)
                    window.act(RecorderAction.Start)
                    if (paused) window.act(RecorderAction.Pause)
                    runCurrent()
                    TestDevice.signedIn = next
                    window.screen.close()
                    runCurrent()
                    assertEquals(listOf("keep:me", "handOver"), window.takes.log, "$next $paused")
                }
            }
        }

    @Test fun `a name the screen has read is there from the start of a recording in the same session only`() =
        runTest(dispatcher) {
            for (next in listOf("me", "other")) {
                var session = "me"
                var reads = true
                val takes = NamedTakes()
                val screen = RecorderViewModel(
                    null, Microphone(LoggedRecorder()), AccountedRecordings(ok), { error("not used") },
                    {
                        val account = session
                        SignedInPerson(account) { if (reads) account else awaitCancellation() }
                    },
                    takes = takes,
                )
                runCurrent()
                reads = false
                session = next
                screen.onAction(RecorderAction.Start)
                screen.close()
                runCurrent()
                val expected = if (next == "me") listOf("keep:me", "handOver") else emptyList()
                assertEquals(expected, takes.log, next)
            }
        }

    @Test fun `a file of a space waits for the name before it is sent`() = runTest(dispatcher) {
        val ready = CompletableDeferred<Unit>()
        val server = AccountedRecordings(ok)
        val takes = NamedTakes()
        val screen = RecorderViewModel(
            null, Microphone(LoggedRecorder()), server, { error("not used") },
            {
                SignedInPerson("me") {
                    ready.await()
                    "me"
                }
            },
            takes = takes,
        )
        screen.onAction(RecorderAction.Start)
        screen.onAction(RecorderAction.Stop)
        runCurrent()
        assertEquals(RecorderPhase.UPLOADING, screen.state.value.phase)
        assertEquals(emptyList<String>(), server.sent)
        ready.complete(Unit)
        runCurrent()
        assertEquals(listOf("me null"), server.sent)
        assertEquals(listOf("keep:me", "drop"), takes.log)
        screen.close()
    }
}
