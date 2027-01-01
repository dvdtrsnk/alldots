package cz.alldots.app.sdk

import cz.alldots.app.presentation.RecorderAction
import cz.alldots.app.presentation.RecorderPhase
import cz.alldots.app.presentation.RecorderProblem
import cz.alldots.app.presentation.RecorderState
import cz.alldots.app.presentation.RecorderViewModel
import io.ktor.http.HttpStatusCode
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
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals

private const val WAIT_MILLIS = 15_000L
private const val SETTLE_MILLIS = 200L

private suspend fun <T> onMain(block: () -> T): T = withContext(Dispatchers.Main) { block() }

private suspend fun until(what: () -> String, condition: () -> Boolean) {
    val met = withTimeoutOrNull(WAIT_MILLIS) {
        while (!condition()) delay(10)
        true
    }
    check(met == true) { "never: ${what()}" }
}

/** Where a recording is when its screen goes. */
private enum class Phase(val isRunning: Boolean) { RECORDING(true), PAUSED(true), UPLOADING(false), FAILED(false) }

/**
 * What becomes of a recording whose screen goes without the person having thrown it away, whatever closed the screen:
 * a notification, a page opened from the Semp chat, a merged event or the end of the session.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class RecordingLeftLiveSDKTest {
    private val closers = CopyOnWriteArrayList<suspend () -> Unit>()
    private val answers = CopyOnWriteArrayList<CompletableDeferred<Unit>>()

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        answers.forEach { it.complete(Unit) }
        runBlocking { closers.reversed().forEach { it() } }
        Dispatchers.resetMain()
    }

    private fun each(
        places: List<MadeAt> = listOf(MadeAt.AT_EVENT, MadeAt.IN_PROJECT),
        phases: List<Phase> = Phase.entries,
        test: suspend RecordingDevice.(MadeAt, Phase, String) -> Unit,
    ) = runBlocking<Unit> {
        for (made in places) {
            for (phase in phases) RecordingDevice(closers).test(made, phase, "$made $phase")
        }
    }

    /** A recording of the person signed in at [phase]. From then on the server takes every upload. */
    private suspend fun RecordingDevice.recording(made: MadeAt, phase: Phase): RecorderViewModel {
        val screen = recorder(made)
        val held = CompletableDeferred<Unit>().also { answers += it }
        server.upload = {
            if (phase == Phase.UPLOADING) held.await()
            HttpStatusCode.InternalServerError
        }
        screen.start()
        when (phase) {
            Phase.RECORDING -> Unit
            Phase.PAUSED -> onMain { screen.onAction(RecorderAction.Pause) }
            Phase.UPLOADING, Phase.FAILED -> {
                onMain { screen.onAction(RecorderAction.Stop) }
                until({ "$phase" }) { server.arrived.size == 1 }
                if (phase == Phase.FAILED) until({ "failed" }) { screen.state.value.phase == RecorderPhase.FAILED }
            }
        }
        server.upload = { HttpStatusCode.Created }
        return screen
    }

    private suspend fun RecordingDevice.sentOnce(expected: Arrived, label: String) {
        until({ "$label: sent, but ${server.arrived} ${kept()}" }) { server.arrived.isNotEmpty() && kept().isEmpty() }
        delay(SETTLE_MILLIS)
        assertEquals(listOf(expected), server.arrived.toList(), label)
        assertEquals(emptyList(), recorded(), label)
    }

    @Test fun `a recording whose screen goes is sent once`() = each { made, phase, label ->
        val ann = signIn("ann")
        val screen = recording(made, phase)
        val before = server.arrived.toList()
        server.arrived.clear()
        onMain { screen.close() }
        // Only a recording of the project whose microphone was open becomes the person's own.
        val inProject = made.inProject && !phase.isRunning
        val event = EVENT_PAGE.takeIf { inProject || !made.inProject }
        val expected = Arrived(ann, inProject, event, "audio-1")
        sentOnce(expected, label)
        // What was sent before goes to the same place with the same bytes, where the server takes them once.
        assertEquals(if (phase.isRunning) emptyList() else listOf(expected), before, label)
    }

    @Test fun `a recording of the person's own at an event that was merged is theirs without it`() =
        each(listOf(MadeAt.AT_EVENT), listOf(Phase.RECORDING, Phase.UPLOADING)) { made, phase, label ->
            val ann = signIn("ann")
            val screen = recording(made, phase)
            server.arrived.clear()
            server.eventsGone = true
            onMain { screen.close() }
            until({ "$label: sent ${kept()}" }) { kept().isEmpty() && server.arrived.size == 2 }
            delay(SETTLE_MILLIS)
            // The event itself is asked first, as it may have moved.
            val sent = listOf("ev-1", null).map { Arrived(ann, false, it, "audio-1") }
            assertEquals(sent, server.arrived.toList(), label)
        }

    @Test fun `a recording the person throws away leaves no file and sends nothing later`() =
        each { made, phase, label ->
            signIn("ann")
            val screen = recording(made, phase)
            server.arrived.clear()
            onMain { screen.onAction(RecorderAction.Discard) }
            onMain { screen.close() }
            signIn("ann")
            delay(SETTLE_MILLIS)
            assertEquals(emptyList(), server.arrived.toList(), label)
            assertEquals(emptyList(), kept() + recorded(), label)
        }

    @Test fun `a recording whose screen goes with the session is sent once its person is back`() {
        for (refused in listOf(false, true)) {
            each { made, phase, label ->
                signIn("ann")
                val screen = recording(made, phase)
                if (refused) sessionRefused() else signOut()
                onMain { screen.close() }
                delay(SETTLE_MILLIS)
                val inProject = made.inProject && !phase.isRunning
                val event = EVENT_PAGE.takeIf { inProject || !made.inProject }
                reachesAnn("$label refused=$refused", inProject = inProject, event = event)
                assertEquals(emptyList(), recorded(), label)
            }
        }
    }

    @Test fun `a recorder told to leave after a sign-out keeps the recording or says that it could not`() {
        for (canKeep in listOf(true, false)) {
            each { made, phase, label ->
                signIn("ann")
                // A file where the directory of the recordings would be keeps the device from writing one.
                val blocked = File(data, "recordings").takeIf { !canKeep }?.apply { writeText("") }
                val screen = recording(made, phase)
                signOut()
                onMain { screen.onAction(RecorderAction.Leave) }
                val state = screen.state.value
                if (canKeep) {
                    assertEquals(RecorderState(keptForItsPerson = true), state, label)
                    val inProject = made.inProject && !phase.isRunning
                    val event = EVENT_PAGE.takeIf { inProject || !made.inProject }
                    reachesAnn(label, inProject = inProject, event = event)
                } else {
                    assertEquals(RecorderProblem.UPLOAD_FAILED, state.problem, label)
                    check(blocked?.delete() == true)
                }
            }
        }
    }

    @Test fun `a recording the device cannot keep is uploaded all the same`() =
        each(phases = listOf(Phase.RECORDING)) { made, phase, label ->
            val ann = signIn("ann")
            File(data, "recordings").writeText("")
            val screen = recording(made, phase)
            onMain { screen.onAction(RecorderAction.Stop) }
            until({ "$label ${screen.state.value}" }) { screen.state.value == RecorderState() }
            assertEquals(listOf(Arrived(ann, made.inProject, EVENT_PAGE, "audio-1")), server.arrived.toList(), label)
        }
}
