package cz.alldots.app.sdk

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.SessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.presentation.Microphone
import cz.alldots.app.presentation.RecorderAction
import cz.alldots.app.presentation.RecorderPhase
import cz.alldots.app.presentation.RecorderProblem
import cz.alldots.app.presentation.RecorderState
import cz.alldots.app.presentation.RecorderViewModel
import cz.alldots.app.presentation.SessionPhase
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val WAIT_MILLIS = 15_000L
private const val SETTLE_MILLIS = 200L
private const val ANN = "ann-0"

private val REFUSED = RecorderState(RecorderPhase.FAILED, problem = RecorderProblem.ANOTHER_RECORDING)

/** Where a recorder is, and with it where its recording belongs; [page] is the event the server sees. */
private enum class Place(val event: String?, val inProject: Boolean, val page: String?) {
    OWN(null, false, null),
    PROJECT(null, true, null),
    EVENT("ev-1", false, EVENT_PAGE),
    OTHER_EVENT("ev-2", false, OTHER_EVENT_PAGE),
    ;

    fun holds(bytes: String) = Arrived(ANN, inProject, page, bytes)
}

/** A way the first recording ends; the project can be [LOST] only to a recorder of it. */
private enum class End { STOP, DISCARD, NO_FILE, CLOSED, LOST }

/** What is done with a recorder that holds no recording. */
private enum class Control { PAUSE, RESUME, STOP, DISCARD, CLOSED, LOST }

/** How a recorder gives up its question for the microphone. */
private enum class Withdrawal { CLOSED, DISCARD, IMPORT }

/** The session of a device, which cannot be read while [readable] is `false`. */
private class FickleStorage(url: String) : SessionStorage {
    private val stored = InMemorySessionStorage().apply { save(StoredSession(url, ANN)) }

    @Volatile var readable = true

    override fun load(): StoredSession? = stored.load().takeIf { readable }

    override fun save(session: StoredSession?) = stored.save(session)
}

private suspend fun <T> main(block: () -> T): T = withContext(Dispatchers.Main) { block() }

private suspend fun until(what: () -> String, condition: () -> Boolean) {
    val met = withTimeoutOrNull(WAIT_MILLIS) {
        while (!condition()) delay(10)
        true
    }
    check(met == true) { "never: ${what()}" }
}

/** Recorders of several places and windows over the one microphone of the process, each the real one. */
@OptIn(ExperimentalCoroutinesApi::class)
class OneMicrophoneLiveSDKTest {
    private val closers = CopyOnWriteArrayList<suspend () -> Unit>()

    @BeforeTest fun installMain() = Dispatchers.setMain(Dispatchers.Default.limitedParallelism(1))

    @AfterTest fun tearDown() {
        runBlocking { closers.reversed().forEach { it() } }
        Dispatchers.resetMain()
    }

    /** A device with `ann` signed in and two windows, which share its microphone. */
    private inner class Device(keepsNames: Boolean = true) {
        val server = PeopleServer().also { server -> closers += { server.stop() } }
        val storage = FickleStorage(server.url)
        val recorder = FileRecorder(Files.createTempDirectory("alldots-takes").toFile())
        private val data: File = Files.createTempDirectory("alldots-data").toFile()
        private val microphone = Microphone(recorder)
        private val windows = List(2) {
            HomeSDK(storage, microphone = microphone, dataDirectory = data.path.takeIf { keepsNames })
        }

        /** The app opens, which reads who is signed in and with it the name the device keeps recordings under. */
        suspend fun opens() {
            val session = main { windows[0].sessionViewModel() }
            until({ "signed in ${session.state.value}" }) { session.state.value.phase == SessionPhase.SIGNED_IN }
            main { session.close() }
        }

        suspend fun recorder(place: Place, window: Int = 0): RecorderViewModel {
            val sdk = windows[window]
            return main {
                if (place.inProject) {
                    sdk.space(PROJECT_SPACE).recorderViewModel(place.event)
                } else {
                    sdk.recordings.recorderViewModel(place.event)
                }
            }.also { screen -> closers += { main { screen.close() } } }
        }

        /**
         * The person is no member of the project any more, which a list of it finds out. It returns once the recorders
         * made before were told: they listen to the same flow on the same thread, and were there first.
         */
        suspend fun losesProject() = coroutineScope {
            val space = main { windows[0].space(PROJECT_SPACE) }
            val told = launch(Dispatchers.Main, start = CoroutineStart.UNDISPATCHED) { space.lost.first() }
            server.projectGone = true
            val list = main { space.recordingsViewModel() }
            until({ "told that the project is lost" }) { told.isCompleted }
            main { list.close() }
        }

        /** [screen] sends a file, which in a project waits for what the device keeps a recording under. */
        suspend fun sendsFile(screen: RecorderViewModel, place: Place): Arrived {
            screen.send(RecorderAction.Import(file("memo").path))
            until({ "file sent ${screen.state.value}" }) { screen.state.value == RecorderState() }
            return place.holds("memo")
        }

        fun file(bytes: String): File =
            File(Files.createTempDirectory("alldots-import").toFile(), "memo.m4a").apply { writeText(bytes) }

        fun kept(): List<String> = File(data, "recordings").walkTopDown().filter { it.isFile }.map { it.name }.toList()

        /** Every upload the server got in the end, whatever order they came in. */
        suspend fun arrives(label: String, vararg expected: Arrived) {
            until({ "$label: arrived ${server.arrived} kept ${kept()}" }) { server.arrived.size >= expected.size }
            delay(SETTLE_MILLIS)
            assertEquals(expected.sortedBy { it.bytes }, server.arrived.sortedBy { it.bytes }, label)
        }
    }

    private suspend fun RecorderViewModel.send(vararg actions: RecorderAction): RecorderState = main {
        actions.forEach(::onAction)
        state.value
    }

    private fun onDevice(test: suspend Device.() -> Unit) = runBlocking {
        Device().run {
            opens()
            test()
        }
    }

    private val pairs = listOf(
        Place.OWN to Place.OWN,
        Place.OWN to Place.PROJECT,
        Place.PROJECT to Place.OWN,
        Place.EVENT to Place.OTHER_EVENT,
    )

    @Test fun `a second start is refused and the first recording reaches its own place once`() {
        for ((ours, theirs) in pairs) {
            for (paused in listOf(false, true)) {
                for (window in listOf(0, 1)) {
                    onDevice {
                        val label = "$ours $theirs paused=$paused window=$window"
                        val first = recorder(ours)
                        val second = recorder(theirs, window)
                        first.send(RecorderAction.Start)
                        if (paused) first.send(RecorderAction.Pause)
                        val running = main { first.state.value.phase }
                        val refused = second.send(RecorderAction.Start)
                        assertEquals(REFUSED, refused, label)
                        assertTrue(refused.canRetry && !refused.busy, label)
                        assertEquals(refused, second.send(RecorderAction.Retry), label)
                        assertEquals(running, main { first.state.value.phase }, label)
                        first.send(RecorderAction.Stop)
                        arrives(label, ours.holds("audio-1"))
                        assertEquals(1, recorder.opened, label)
                        assertEquals(refused, main { second.state.value }, label)
                        assertEquals(RecorderState(), second.send(RecorderAction.Discard), label)
                    }
                }
            }
        }
    }

    @Test fun `nothing done with the refused recorder reaches the recording that runs`() {
        for (control in Control.entries) {
            for (paused in listOf(false, true)) {
                onDevice {
                    val label = "$control paused=$paused"
                    val first = recorder(Place.OWN)
                    val second = recorder(Place.PROJECT)
                    first.send(RecorderAction.Start)
                    if (paused) first.send(RecorderAction.Pause)
                    val running = main { first.state.value.phase }
                    second.send(RecorderAction.Start)
                    when (control) {
                        Control.PAUSE -> second.send(RecorderAction.Pause)
                        Control.RESUME -> second.send(RecorderAction.Resume)
                        Control.STOP -> second.send(RecorderAction.Stop)
                        Control.DISCARD -> second.send(RecorderAction.Discard)
                        Control.CLOSED -> main { second.close() }
                        Control.LOST -> losesProject()
                    }
                    delay(SETTLE_MILLIS)
                    assertEquals(running, main { first.state.value.phase }, label)
                    assertEquals(emptyList(), server.arrived.toList(), label)
                    assertEquals(emptyList(), kept(), label)
                    first.send(RecorderAction.Stop)
                    arrives(label, Place.OWN.holds("audio-1"))
                }
            }
        }
    }

    @Test fun `the microphone is free after each way the first recording ends`() {
        for (ours in listOf(Place.OWN, Place.PROJECT)) {
            for (end in End.entries.filter { it != End.LOST || ours.inProject }) {
                onDevice {
                    val label = "$ours $end"
                    val first = recorder(ours)
                    val second = recorder(Place.EVENT)
                    // A screen that goes before the name of the person was read has nobody to keep the recording for.
                    val memo = sendsFile(first, ours)
                    first.send(RecorderAction.Start)
                    assertEquals(REFUSED, second.send(RecorderAction.Start), label)
                    val ofTheFirst = when (end) {
                        End.STOP -> ours.holds("audio-2").also { first.send(RecorderAction.Stop) }
                        End.DISCARD -> null.also { first.send(RecorderAction.Discard) }
                        End.NO_FILE -> {
                            recorder.leavesFile = false
                            assertEquals(RecorderProblem.CAPTURE_FAILED, first.send(RecorderAction.Stop).problem)
                            recorder.leavesFile = true
                            null
                        }
                        End.CLOSED -> {
                            main { first.close() }
                            Place.OWN.holds("audio-2").takeIf { ours.inProject }
                        }
                        End.LOST -> {
                            losesProject()
                            until({ "$label ended" }) { first.state.value.phase != RecorderPhase.RECORDING }
                            Place.OWN.holds("audio-2")
                        }
                    }
                    assertEquals(RecorderPhase.RECORDING, second.send(RecorderAction.Retry).phase, label)
                    second.send(RecorderAction.Stop)
                    arrives(label, *listOfNotNull(memo, ofTheFirst, Place.EVENT.holds("audio-3")).toTypedArray())
                }
            }
        }
    }

    @Test fun `a start that fails leaves the microphone free`() {
        for (isAllowed in listOf(false, true)) {
            onDevice {
                val first = recorder(Place.OWN)
                val second = recorder(Place.EVENT)
                recorder.allowed = isAllowed
                recorder.starts = false
                val problem = if (isAllowed) RecorderProblem.START_FAILED else RecorderProblem.PERMISSION_DENIED
                assertEquals(problem, first.send(RecorderAction.Start).problem)
                recorder.allowed = true
                recorder.starts = true
                assertEquals(RecorderPhase.RECORDING, second.send(RecorderAction.Start).phase)
                assertEquals(REFUSED, first.send(RecorderAction.Retry))
                second.send(RecorderAction.Stop)
                arrives("allowed=$isAllowed", Place.EVENT.holds("audio-1"))
            }
        }
    }

    @Test fun `a file on its way or one that failed does not hold the microphone`() {
        for (fails in listOf(false, true)) {
            onDevice {
                val first = recorder(Place.PROJECT)
                val second = recorder(Place.OWN)
                val answer = CompletableDeferred<Unit>()
                server.upload = {
                    if (!fails) answer.await()
                    if (fails) HttpStatusCode.InternalServerError else HttpStatusCode.Created
                }
                first.send(RecorderAction.Start, RecorderAction.Stop)
                val phase = if (fails) RecorderPhase.FAILED else RecorderPhase.UPLOADING
                until({ "$phase ${first.state.value}" }) {
                    server.arrived.size == 1 && first.state.value.phase == phase
                }
                assertEquals(RecorderPhase.RECORDING, second.send(RecorderAction.Start).phase)
                second.send(RecorderAction.Stop)
                arrives("fails=$fails", Place.PROJECT.holds("audio-1"), Place.OWN.holds("audio-2"))
                assertEquals(phase, main { first.state.value.phase })
                answer.complete(Unit)
            }
        }
    }

    @Test fun `of two recorders that wait for the permission the first one answered records`() {
        for (order in listOf(listOf(0, 1), listOf(1, 0))) {
            onDevice {
                recorder.answers = false
                val screens = listOf(recorder(Place.OWN), recorder(Place.EVENT, window = 1))
                screens.forEach { it.send(RecorderAction.Start) }
                order.forEach { main { recorder.waiting[it](true) } }
                val (winner, other) = order.map { screens[it] }
                assertEquals(RecorderPhase.RECORDING, main { winner.state.value.phase }, "$order")
                assertEquals(REFUSED, main { other.state.value }, "$order")
                winner.send(RecorderAction.Stop)
                arrives("$order", listOf(Place.OWN, Place.EVENT)[order[0]].holds("audio-1"))
            }
        }
    }

    @Test fun `a recorder that gave up its question opens nothing when it is answered`() {
        for (withdrawal in Withdrawal.entries) {
            onDevice {
                recorder.answers = false
                val gone = recorder(Place.EVENT)
                val other = recorder(Place.OWN)
                listOf(gone, other).forEach { it.send(RecorderAction.Start) }
                when (withdrawal) {
                    Withdrawal.CLOSED -> main { gone.close() }
                    Withdrawal.DISCARD -> gone.send(RecorderAction.Discard)
                    Withdrawal.IMPORT -> gone.send(RecorderAction.Import(file("memo").path))
                }
                main { recorder.waiting[0](true) }
                assertEquals(0, recorder.opened, "$withdrawal")
                main { recorder.waiting[1](true) }
                assertEquals(RecorderPhase.RECORDING, main { other.state.value.phase }, "$withdrawal")
                other.send(RecorderAction.Stop)
                val isImported = withdrawal == Withdrawal.IMPORT
                val recorded = Place.OWN.holds(if (isImported) "audio-2" else "audio-1")
                val files = listOfNotNull(recorded, Place.EVENT.holds("memo").takeIf { isImported })
                arrives("$withdrawal", *files.toTypedArray())
            }
        }
    }

    @Test fun `a file imported beside a recording and the recording each reach their own place`() {
        for ((ours, theirs) in pairs) {
            onDevice {
                val first = recorder(ours)
                val second = recorder(theirs)
                first.send(RecorderAction.Start)
                second.send(RecorderAction.Import(file("memo").path))
                arrives("$ours $theirs", theirs.holds("memo"))
                assertEquals(RecorderPhase.RECORDING, main { first.state.value.phase }, "$ours $theirs")
                first.send(RecorderAction.Stop)
                arrives("$ours $theirs", theirs.holds("memo"), ours.holds("audio-1"))
            }
        }
    }

    @Test fun `nothing is recorded or taken while nobody can be read as signed in`() {
        for (place in listOf(Place.OWN, Place.PROJECT)) {
            for (isSignedOut in listOf(false, true)) {
                for (imports in listOf(false, true)) {
                    onDevice {
                        val label = "$place signedOut=$isSignedOut imports=$imports"
                        val screen = recorder(place)
                        val source = file("memo")
                        if (isSignedOut) storage.save(null) else storage.readable = false
                        val start = if (imports) RecorderAction.Import(source.path) else RecorderAction.Start
                        val problem = if (imports) RecorderProblem.IMPORT_FAILED else RecorderProblem.START_FAILED
                        assertEquals(problem, screen.send(start).problem, label)
                        assertEquals(0 to 0, recorder.opened to recorder.imported, label)
                        assertEquals("memo", source.readText(), label)

                        storage.readable = true
                        if (isSignedOut) storage.save(StoredSession(server.url, ANN))
                        if (imports) {
                            screen.send(RecorderAction.Discard, start)
                        } else {
                            assertEquals(RecorderPhase.RECORDING, screen.send(RecorderAction.Retry).phase, label)
                            screen.send(RecorderAction.Stop)
                        }
                        arrives(label, place.holds(if (imports) "memo" else "audio-1"))
                    }
                }
            }
        }
    }

    @Test fun `a person the device knows no name for records`() = runBlocking {
        Device(keepsNames = false).run {
            val screen = recorder(Place.EVENT)
            screen.send(RecorderAction.Start, RecorderAction.Stop)
            arrives("no name", Place.EVENT.holds("audio-1"))
        }
    }
}
