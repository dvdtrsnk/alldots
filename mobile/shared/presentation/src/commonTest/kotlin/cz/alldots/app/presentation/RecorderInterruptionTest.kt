package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private val INTERRUPTED = RecorderState(interrupted = true)

/** What becomes of a recording the device ends by itself. */
@OptIn(ExperimentalCoroutinesApi::class)
class RecorderInterruptionTest : MainDispatcherTest() {
    private val ok: suspend () -> RepositoryResult<Unit> = { RepositoryResult.Content(Unit) }
    private val off: suspend () -> RepositoryResult<Unit> = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

    private val windows = mutableListOf<Window>()

    /** Runs [test] and closes its recorders: the clock of a running recording would keep a failed test from ending. */
    private fun closing(test: suspend TestScope.() -> Unit) = runTest(dispatcher) {
        try {
            test()
        } finally {
            windows.forEach { it.screen.close() }
        }
    }

    /** A recorder of a shared project over [device], the microphone another window can share. */
    private inner class Window(
        val device: LoggedRecorder = LoggedRecorder(),
        val microphone: Microphone = Microphone(device),
        answer: suspend () -> RepositoryResult<Unit> = ok,
    ) {
        var role = SpaceRole.EDITOR
        val access = SpaceAccess { role }
        val takes = NamedTakes()
        val server = AccountedRecordings(answer)
        val screen = RecorderViewModel(
            "ev-1", microphone, server, { RepositoryResult.Content("page") }, TestDevice::signIn, access, takes,
        )
        val state get() = screen.state.value

        init {
            windows += this
        }

        fun act(vararg actions: RecorderAction) = actions.forEach(screen::onAction)
    }

    private fun TestScope.record(window: Window, paused: Boolean = false) {
        runCurrent()
        window.act(RecorderAction.Start)
        if (paused) window.act(RecorderAction.Pause)
        runCurrent()
    }

    @Test fun `a recording the device ends is sent once and says so until the next action`() = closing {
        for (paused in listOf(false, true)) {
            val sent = CompletableDeferred<Unit>()
            val window = Window {
                sent.await()
                ok()
            }
            val other = Window(window.device, window.microphone)
            record(window, paused)
            window.device.ends.single()()
            runCurrent()
            assertEquals(RecorderPhase.UPLOADING to true, window.state.phase to window.state.interrupted, "$paused")
            assertEquals(1, window.device.log.count { it == "stop" }, "$paused")

            other.act(RecorderAction.Start)
            assertEquals(RecorderPhase.RECORDING, other.state.phase, "the microphone is free, paused=$paused")
            window.device.ends.first()()
            runCurrent()
            assertEquals(RecorderPhase.RECORDING, other.state.phase, "an end of an earlier recording, $paused")
            assertEquals(RecorderPhase.UPLOADING, window.state.phase, "$paused")
            other.act(RecorderAction.Discard)

            sent.complete(Unit)
            runCurrent()
            assertEquals(INTERRUPTED, window.state, "$paused")
            assertEquals(listOf("me page"), window.server.sent, "$paused")
            assertEquals(listOf("keep:me", "drop"), window.takes.log, "$paused")
            window.act(RecorderAction.Start)
            assertEquals(RecorderState(RecorderPhase.RECORDING), window.state, "$paused")
            window.act(RecorderAction.Discard)
        }
    }

    @Test fun `the end of a recording the person stopped is no interruption`() = closing {
        val window = Window()
        record(window)
        window.act(RecorderAction.Stop)
        window.device.ends.single()()
        runCurrent()
        assertEquals(RecorderState(), window.state)
        assertEquals(listOf("me page"), window.server.sent)
    }

    @Test fun `a recording the device ends without a file fails as one that is stopped`() = closing {
        for (paused in listOf(false, true)) {
            val window = Window(LoggedRecorder(stopped = null))
            record(window, paused)
            window.device.ends.single()()
            runCurrent()
            val failed = RecorderState(RecorderPhase.FAILED, problem = RecorderProblem.CAPTURE_FAILED)
            assertEquals(failed, window.state, "$paused")
            assertEquals(emptyList<String>(), window.server.sent, "$paused")
        }
    }

    private enum class End(val state: RecorderState) {
        FAILED_UPLOAD(
            RecorderState(
                RecorderPhase.FAILED, TAKE_SECONDS, problem = RecorderProblem.UPLOAD_FAILED,
                failure = FailureKind.UNAVAILABLE, interrupted = true,
            ),
        ),
        OWN_PLACE(RecorderState(ownPlace = true, interrupted = true)),
        KEPT_FOR_ITS_PERSON(RecorderState(keptForItsPerson = true, interrupted = true)),
        LEFT(INTERRUPTED),
    }

    @Test fun `the interruption is said with whatever becomes of the recording`() = closing {
        for (end in End.entries) {
            TestDevice.signedIn = "me"
            val window = Window(answer = off)
            record(window)
            if (end == End.OWN_PLACE) window.role = SpaceRole.VIEWER
            if (end == End.KEPT_FOR_ITS_PERSON) TestDevice.signedIn = "other"
            window.device.ends.single()()
            runCurrent()
            if (end == End.LEFT) window.act(RecorderAction.Leave)
            assertEquals(end.state, window.state, "$end")
            window.act(RecorderAction.Discard)
            assertEquals(RecorderState(), window.state, "$end")
        }
    }

    private companion object {
        const val TAKE_SECONDS = 42
    }
}
