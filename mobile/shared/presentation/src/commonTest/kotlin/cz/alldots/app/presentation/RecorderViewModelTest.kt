package cz.alldots.app.presentation

import cz.alldots.app.core.AudioRecorder
import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RecordingEntry
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private val TAKE = CapturedAudio("/tmp/take.m4a", "take.m4a", "audio/mp4", "2026-10-16T10:00:00+02:00", 42)

/** A device recorder that logs every call; [allowed] and [starts] script the microphone, [stopped] the file. */
internal class LoggedRecorder(
    var allowed: Boolean = true,
    var starts: Boolean = true,
    var stopped: CapturedAudio? = TAKE,
    var imported: CapturedAudio? = TAKE,
) : AudioRecorder {
    val log = mutableListOf<String>()
    var seconds = 0.0

    /** Whether the person answers at once; the questions that wait are in [waiting]. */
    var answers = true
    val waiting = mutableListOf<(Boolean) -> Unit>()

    override fun requestPermission(answer: (Boolean) -> Unit) {
        log += "permission"
        if (answers) answer(allowed) else waiting += answer
    }

    /** What each start gave to be told of a recording that ends by itself. */
    val ends = mutableListOf<() -> Unit>()

    override fun start(onStopped: () -> Unit): Boolean {
        log += "start"
        ends += onStopped
        return starts
    }

    override fun pause() {
        log += "pause"
    }

    override fun resume() {
        log += "resume"
    }

    override fun stop(): CapturedAudio? {
        log += "stop"
        return stopped
    }

    override fun cancel() {
        log += "cancel"
    }

    override fun delete(audio: CapturedAudio) {
        log += "delete:${audio.fileName}"
    }

    override fun elapsedSeconds(): Double = seconds

    override fun level(): Float = LEVEL

    override fun importFile(path: String): CapturedAudio? {
        log += "import:$path"
        return imported
    }

    private companion object {
        const val LEVEL = 0.5f
    }
}

internal class UploadingRecordings(private val uploads: List<ScriptedStep<Unit>>) : RecordingsRepository {
    val calls = CallScript(uploads)
    val sent = mutableListOf<Pair<String, String?>>()

    override suspend fun list(eventId: String?): RepositoryResult<List<RecordingEntry>> =
        heldBack() ?: RepositoryResult.Content(emptyList())

    override suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        sent += audio.fileName to eventId
        return calls.next()
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class RecorderViewModelTest : MainDispatcherTest() {
    private val ok: ScriptedStep<Unit> = { RepositoryResult.Content(Unit) }

    private fun viewModel(
        recorder: LoggedRecorder,
        vararg uploads: ScriptedStep<Unit>,
        eventId: String? = "event-1",
        pages: List<ScriptedStep<String>>? = null,
        microphone: Microphone = Microphone(recorder),
    ): Pair<RecorderViewModel, UploadingRecordings> {
        val repository = UploadingRecordings(uploads.toList().ifEmpty { listOf(ok) })
        val pageCalls = pages?.let { CallScript(it) }
        val pageOf: suspend (String) -> RepositoryResult<String> = { ref ->
            pageRefs += ref
            pageCalls?.next() ?: RepositoryResult.Content(ref)
        }
        return RecorderViewModel(eventId, microphone, repository, pageOf, TestDevice::signIn) to repository
    }

    private val pageRefs = mutableListOf<String>()

    private suspend fun TestScope.effectsAfter(vm: RecorderViewModel, block: suspend () -> Unit): List<RecorderEffect> {
        val received = mutableListOf<RecorderEffect>()
        val collector = launch { vm.effects.collect { received += it } }
        block()
        runCurrent()
        collector.cancel()
        return received
    }

    @Test fun `a start while another recorder records is refused until that recording ended`() = runTest(dispatcher) {
        for (paused in listOf(false, true)) {
            val recorder = LoggedRecorder()
            val microphone = Microphone(recorder)
            val (first, _) = viewModel(recorder, microphone = microphone)
            val (second, _) = viewModel(recorder, microphone = microphone)
            try {
                first.onAction(RecorderAction.Start)
                if (paused) first.onAction(RecorderAction.Pause)
                val running = first.state.value
                val before = recorder.log.toList()

                second.onAction(RecorderAction.Start)
                val refused = RecorderState(RecorderPhase.FAILED, problem = RecorderProblem.ANOTHER_RECORDING)
                assertEquals(refused, second.state.value, "paused=$paused")
                assertEquals(before + "permission", recorder.log, "paused=$paused")
                assertEquals(running, first.state.value, "paused=$paused")

                first.onAction(RecorderAction.Stop)
                second.onAction(RecorderAction.Retry)
                assertEquals(RecorderPhase.RECORDING, second.state.value.phase, "paused=$paused")
            } finally {
                // The clock of a running recording would keep the test from ending.
                first.close()
                second.close()
            }
        }
    }

    @Test fun `it starts idle and a start asks for the microphone then records`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder)
        assertEquals(RecorderState(), vm.state.value)
        vm.onAction(RecorderAction.Start)
        assertEquals(listOf("permission", "start"), recorder.log)
        assertEquals(RecorderPhase.RECORDING, vm.state.value.phase)
        vm.close()
    }

    @Test fun `a refused microphone is a permission problem and nothing starts`() = runTest(dispatcher) {
        val recorder = LoggedRecorder(allowed = false)
        val (vm, _) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        assertEquals(RecorderState(RecorderPhase.FAILED, problem = RecorderProblem.PERMISSION_DENIED), vm.state.value)
        assertEquals(listOf("permission"), recorder.log)
        vm.close()
    }

    @Test fun `a microphone that does not start is a start problem and retry asks again`() = runTest(dispatcher) {
        val recorder = LoggedRecorder(starts = false)
        val (vm, _) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        assertEquals(RecorderProblem.START_FAILED, vm.state.value.problem)
        recorder.starts = true
        vm.onAction(RecorderAction.Retry)
        assertEquals(RecorderPhase.RECORDING, vm.state.value.phase)
        assertEquals(listOf("permission", "start", "permission", "start"), recorder.log)
        vm.close()
    }

    @Test fun `the clock and the level are read while recording and not while paused`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        recorder.seconds = 3.4
        advanceTimeBy(RECORDER_TICK_MILLIS)
        runCurrent()
        assertEquals(3, vm.state.value.elapsedSeconds)
        assertEquals(listOf(0.5f), vm.state.value.levels)

        vm.onAction(RecorderAction.Pause)
        assertEquals(RecorderPhase.PAUSED, vm.state.value.phase)
        recorder.seconds = 9.0
        advanceTimeBy(RECORDER_TICK_MILLIS * 5)
        runCurrent()
        assertEquals(3, vm.state.value.elapsedSeconds)

        vm.onAction(RecorderAction.Resume)
        assertEquals(RecorderPhase.RECORDING, vm.state.value.phase)
        advanceTimeBy(RECORDER_TICK_MILLIS)
        runCurrent()
        assertEquals(9, vm.state.value.elapsedSeconds)
        assertEquals(listOf("permission", "start", "pause", "resume"), recorder.log)
        vm.close()
    }

    @Test fun `the waveform keeps only the latest readings`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        advanceTimeBy(RECORDER_TICK_MILLIS * (RECORDER_LEVEL_COUNT + 10))
        runCurrent()
        assertEquals(RECORDER_LEVEL_COUNT, vm.state.value.levels.size)
        vm.close()
    }

    @Test fun `pause resume and stop do nothing when they do not fit the phase`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder)
        vm.onAction(RecorderAction.Pause)
        vm.onAction(RecorderAction.Resume)
        vm.onAction(RecorderAction.Stop)
        vm.onAction(RecorderAction.Discard)
        vm.onAction(RecorderAction.Retry)
        assertEquals(emptyList(), recorder.log)
        assertEquals(RecorderState(), vm.state.value)
        vm.close()
    }

    @Test fun `a second start while recording does nothing`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Start)
        assertEquals(listOf("permission", "start"), recorder.log)
        vm.close()
    }

    @Test fun `stopping uploads the file to the event then deletes it and tells the app`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, repository) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        val effects = effectsAfter(vm) { vm.onAction(RecorderAction.Stop) }
        assertEquals(listOf<Pair<String, String?>>(TAKE.fileName to "event-1"), repository.sent)
        assertEquals(listOf("permission", "start", "stop", "delete:take.m4a"), recorder.log)
        assertEquals(RecorderState(), vm.state.value)
        assertEquals(listOf<RecorderEffect>(RecorderEffect.Uploaded), effects)
        vm.close()
    }

    @Test fun `a recording without an event is uploaded without one and shows the upload phase meanwhile`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val recorder = LoggedRecorder()
            val upload = answersLate<Unit>(gate, RepositoryResult.Content(Unit))
            val (vm, repository) = viewModel(recorder, upload, eventId = null)
            vm.onAction(RecorderAction.Start)
            vm.onAction(RecorderAction.Stop)
            runCurrent()
            assertEquals(RecorderPhase.UPLOADING, vm.state.value.phase)
            assertTrue(vm.state.value.busy)
            gate.complete(Unit)
            runCurrent()
            assertEquals(listOf<Pair<String, String?>>(TAKE.fileName to null), repository.sent)
            assertEquals(RecorderPhase.IDLE, vm.state.value.phase)
            vm.close()
        }

    @Test fun `a take that left no file is a capture problem`() = runTest(dispatcher) {
        val recorder = LoggedRecorder(stopped = null)
        val (vm, repository) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Stop)
        assertEquals(RecorderProblem.CAPTURE_FAILED, vm.state.value.problem)
        assertEquals(0, repository.calls.calls)
        vm.close()
    }

    @Test fun `a failed upload keeps the file and retry sends it again`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, repository) = viewModel(recorder, { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }, ok)
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Stop)
        runCurrent()
        assertEquals(RecorderPhase.FAILED, vm.state.value.phase)
        assertEquals(RecorderProblem.UPLOAD_FAILED, vm.state.value.problem)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        assertTrue(recorder.log.none { it.startsWith("delete") })

        val effects = effectsAfter(vm) { vm.onAction(RecorderAction.Retry) }
        assertEquals(2, repository.calls.calls)
        assertEquals(RecorderState(), vm.state.value)
        assertEquals(listOf<RecorderEffect>(RecorderEffect.Uploaded), effects)
        assertEquals("delete:take.m4a", recorder.log.last())
        vm.close()
    }

    @Test fun `a start waits for a failed file and discarding it deletes the file`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder, { RepositoryResult.Failure(FailureKind.REJECTED) })
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Stop)
        runCurrent()
        vm.onAction(RecorderAction.Start)
        assertEquals(listOf("permission", "start", "stop"), recorder.log)
        vm.onAction(RecorderAction.Discard)
        assertEquals(RecorderState(), vm.state.value)
        assertEquals("delete:take.m4a", recorder.log.last())
        vm.close()
    }

    @Test fun `discarding a take in progress cancels the microphone`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, repository) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Discard)
        assertEquals(listOf("permission", "start", "cancel"), recorder.log)
        assertEquals(RecorderState(), vm.state.value)
        advanceTimeBy(RECORDER_TICK_MILLIS * 3)
        runCurrent()
        assertEquals(0, vm.state.value.elapsedSeconds)
        assertEquals(0, repository.calls.calls)
        vm.close()
        runCurrent()
        assertEquals(listOf("permission", "start", "cancel"), recorder.log)
    }

    @Test fun `discarding an upload stops it and deletes the file`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val gate = CompletableDeferred<Unit>()
        val (vm, _) = viewModel(recorder, answersLate(gate, RepositoryResult.Failure(FailureKind.UNAVAILABLE)))
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Stop)
        runCurrent()
        vm.onAction(RecorderAction.Discard)
        assertEquals(RecorderState(), vm.state.value)
        gate.complete(Unit)
        runCurrent()
        assertEquals(RecorderState(), vm.state.value)
        vm.close()
        runCurrent()
        assertEquals(listOf("permission", "start", "stop", "delete:take.m4a"), recorder.log)
    }

    @Test fun `an answer for the microphone that comes after a discard starts nothing`() = runTest(dispatcher) {
        val recorder = LoggedRecorder().apply { answers = false }
        val (vm, _) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Discard)
        vm.onAction(RecorderAction.Start)
        recorder.waiting[0](true)
        assertEquals(RecorderState(), vm.state.value)
        recorder.waiting[1](true)
        assertEquals(RecorderPhase.RECORDING, vm.state.value.phase)
        assertEquals(listOf("permission", "permission", "start"), recorder.log)
        vm.close()
    }

    @Test fun `an answer for the microphone that comes after a discarded retry or an import starts nothing`() =
        runTest(dispatcher) {
            val recorder = LoggedRecorder().apply { answers = false }
            val (vm, _) = viewModel(recorder)
            vm.onAction(RecorderAction.Start)
            recorder.waiting[0](false)
            vm.onAction(RecorderAction.Retry)
            assertEquals(RecorderPhase.FAILED, vm.state.value.phase)
            vm.onAction(RecorderAction.Discard)
            recorder.waiting[1](true)
            assertEquals(RecorderState(), vm.state.value)

            vm.onAction(RecorderAction.Start)
            vm.onAction(RecorderAction.Import("/files/a.m4a"))
            recorder.waiting[2](true)
            assertEquals(RecorderPhase.UPLOADING, vm.state.value.phase)
            assertFalse("start" in recorder.log)
            vm.close()
        }

    @Test fun `an imported file is uploaded and one that cannot be copied is an import problem`() =
        runTest(dispatcher) {
            val recorder = LoggedRecorder()
            val (vm, repository) = viewModel(recorder)
            vm.onAction(RecorderAction.Import("/files/a.m4a"))
            runCurrent()
            assertEquals(listOf("import:/files/a.m4a", "delete:take.m4a"), recorder.log)
            assertEquals(1, repository.calls.calls)

            recorder.imported = null
            vm.onAction(RecorderAction.Import("/files/b.m4a"))
            assertEquals(RecorderProblem.IMPORT_FAILED, vm.state.value.problem)
            assertFalse(vm.state.value.canRetry)
            vm.onAction(RecorderAction.Retry)
            assertEquals(RecorderPhase.FAILED, vm.state.value.phase)
            assertFalse("permission" in recorder.log, "a file that cannot be read does not open the microphone")
            assertEquals(1, repository.calls.calls)
            vm.close()
        }

    @Test fun `closing the screen during a take closes the microphone once`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        vm.close()
        runCurrent()
        vm.close()
        runCurrent()
        assertEquals(listOf("permission", "start", "stop", "delete:take.m4a"), recorder.log)
    }

    @Test fun `closing the screen while paused also closes the microphone`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder)
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Pause)
        vm.close()
        runCurrent()
        assertEquals(listOf("permission", "start", "pause", "stop", "delete:take.m4a"), recorder.log)
    }

    @Test fun `closing during the upload deletes the file without cancelling the microphone`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder, neverAnswers<Unit>())
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Stop)
        runCurrent()
        vm.close()
        runCurrent()
        assertEquals(listOf("permission", "start", "stop", "delete:take.m4a"), recorder.log)
    }

    @Test fun `closing after a failed upload deletes the kept file once`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder, { RepositoryResult.Failure(FailureKind.UNAVAILABLE) })
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Stop)
        runCurrent()
        assertEquals(RecorderPhase.FAILED, vm.state.value.phase)
        vm.close()
        runCurrent()
        vm.close()
        runCurrent()
        assertEquals(listOf("permission", "start", "stop", "delete:take.m4a"), recorder.log)
    }

    @Test fun `closing after the file was uploaded or discarded deletes nothing more`() = runTest(dispatcher) {
        val uploaded = LoggedRecorder()
        val (first, _) = viewModel(uploaded)
        first.onAction(RecorderAction.Start)
        first.onAction(RecorderAction.Stop)
        runCurrent()
        first.close()
        runCurrent()
        assertEquals(listOf("permission", "start", "stop", "delete:take.m4a"), uploaded.log)

        val discarded = LoggedRecorder()
        val (second, _) = viewModel(discarded, { RepositoryResult.Failure(FailureKind.REJECTED) })
        second.onAction(RecorderAction.Start)
        second.onAction(RecorderAction.Stop)
        runCurrent()
        second.onAction(RecorderAction.Discard)
        second.close()
        runCurrent()
        assertEquals(listOf("permission", "start", "stop", "delete:take.m4a"), discarded.log)
    }

    @Test fun `a recording of a calendar event goes to the page the server names and asks for it once`() =
        runTest(dispatcher) {
            val recorder = LoggedRecorder()
            val (vm, repository) = viewModel(
                recorder,
                ok,
                ok,
                eventId = "series-1@2026-10-16",
                pages = listOf({ RepositoryResult.Content("occ-1") }),
            )
            vm.onAction(RecorderAction.Import("/a.m4a"))
            runCurrent()
            vm.onAction(RecorderAction.Import("/b.m4a"))
            runCurrent()
            assertEquals(listOf("series-1@2026-10-16"), pageRefs)
            assertEquals(listOf<Pair<String, String?>>("take.m4a" to "occ-1", "take.m4a" to "occ-1"), repository.sent)
            vm.close()
        }

    @Test fun `a page that cannot be had keeps the file and retry asks for the page again`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, repository) = viewModel(
            recorder,
            ok,
            eventId = "series-1@2026-10-16",
            pages = listOf(
                { RepositoryResult.Failure(FailureKind.UNAVAILABLE) },
                { RepositoryResult.Content("occ-1") },
            ),
        )
        vm.onAction(RecorderAction.Import("/a.m4a"))
        runCurrent()
        assertEquals(RecorderPhase.FAILED, vm.state.value.phase)
        assertEquals(RecorderProblem.UPLOAD_FAILED, vm.state.value.problem)
        assertEquals(emptyList<Pair<String, String?>>(), repository.sent)
        assertTrue("delete:take.m4a" !in recorder.log)
        vm.onAction(RecorderAction.Retry)
        runCurrent()
        assertEquals(RecorderPhase.IDLE, vm.state.value.phase)
        assertEquals(listOf("series-1@2026-10-16", "series-1@2026-10-16"), pageRefs)
        assertEquals(listOf<Pair<String, String?>>("take.m4a" to "occ-1"), repository.sent)
        vm.close()
    }

    private data class Row(
        val page: FailureKind?,
        val event: String,
        val upload: FailureKind?,
        val sent: List<String?>,
        val failure: FailureKind?,
    )

    private fun failingWith(kind: FailureKind) = RepositoryResult.Failure(kind)

    private fun answering(kind: FailureKind?): ScriptedStep<Unit> =
        { kind?.let(::failingWith) ?: RepositoryResult.Content(Unit) }

    /** The first upload of each row answers [Row.upload]; any further one succeeds. */
    @Test fun `what is sent depends on the page the event and the answer to the upload`() = runTest(dispatcher) {
        val day = "series-1@2026-10-16"
        val off = FailureKind.UNAVAILABLE
        val notFound = FailureKind.NOT_FOUND
        val refused = FailureKind.UNAUTHORIZED
        val rows = buildList {
            for (event in listOf("ev-1", day)) {
                add(Row(null, event, null, listOf("occ-1"), null))
                add(Row(null, event, notFound, listOf("occ-1", null), null))
                add(Row(null, event, refused, listOf("occ-1"), refused))
                add(Row(null, event, off, listOf("occ-1"), off))
                for (upload in listOf(null, notFound, refused, off)) add(Row(off, event, upload, emptyList(), off))
            }
            add(Row(notFound, "ev-1", null, listOf("ev-1"), null))
            add(Row(notFound, "ev-1", notFound, listOf("ev-1", null), null))
            add(Row(notFound, "ev-1", refused, listOf("ev-1", null), null))
            add(Row(notFound, "ev-1", off, listOf("ev-1"), off))
            add(Row(notFound, day, null, listOf(null), null))
            for (upload in listOf(notFound, refused, off)) add(Row(notFound, day, upload, listOf(null), upload))
        }
        val failed = mutableListOf<String>()
        for (row in rows) {
            val recorder = LoggedRecorder()
            val (vm, repository) = viewModel(
                recorder,
                answering(row.upload),
                answering(null),
                eventId = row.event,
                pages = listOf({ row.page?.let(::failingWith) ?: RepositoryResult.Content("occ-1") }),
            )
            vm.onAction(RecorderAction.Start)
            vm.onAction(RecorderAction.Stop)
            runCurrent()
            val sent = repository.sent.map { it.second }
            val deleted = "delete:take.m4a" in recorder.log
            val state = vm.state.value
            val phase = if (row.failure == null) RecorderPhase.IDLE else RecorderPhase.FAILED
            val expected = listOf(row.sent, phase, row.failure, phase != RecorderPhase.FAILED)
            if (listOf(sent, state.phase, state.failure, deleted) != expected) {
                failed += "$row: $sent $state deleted=$deleted"
            }
            vm.close()
            runCurrent()
        }
        assertEquals(emptyList<String>(), failed)
    }

    @Test fun `the upload without the event is tried once and whatever it answers but success keeps the file`() =
        runTest(dispatcher) {
            for (second in listOf(FailureKind.NOT_FOUND, FailureKind.UNAUTHORIZED, FailureKind.UNAVAILABLE)) {
                val recorder = LoggedRecorder()
                val (vm, repository) = viewModel(
                    recorder,
                    answering(FailureKind.NOT_FOUND),
                    answering(second),
                    pages = listOf({ failingWith(FailureKind.NOT_FOUND) }),
                )
                vm.onAction(RecorderAction.Start)
                vm.onAction(RecorderAction.Stop)
                runCurrent()
                assertEquals(listOf("event-1", null), repository.sent.map { it.second }, "$second")
                assertEquals(RecorderPhase.FAILED, vm.state.value.phase, "$second")
                assertEquals(second, vm.state.value.failure, "$second")
                assertTrue("delete:take.m4a" !in recorder.log, "$second")
                vm.close()
                runCurrent()
            }
        }

    @Test fun `a page had before whose upload is refused asks the question again`() = runTest(dispatcher) {
        val refused = FailureKind.UNAUTHORIZED
        for ((again, sent) in listOf(
            null to listOf("occ-1", "occ-1"),
            FailureKind.NOT_FOUND to listOf("occ-1", "occ-1", null),
            FailureKind.UNAVAILABLE to listOf("occ-1", "occ-1"),
        )) {
            pageRefs.clear()
            val recorder = LoggedRecorder()
            val (vm, repository) = viewModel(
                recorder,
                answering(FailureKind.UNAVAILABLE),
                answering(refused),
                answering(null),
                pages = listOf(
                    { RepositoryResult.Content("occ-1") },
                    { again?.let(::failingWith) ?: RepositoryResult.Content("occ-1") },
                ),
            )
            vm.onAction(RecorderAction.Start)
            vm.onAction(RecorderAction.Stop)
            runCurrent()
            vm.onAction(RecorderAction.Retry)
            runCurrent()
            assertEquals(sent, repository.sent.map { it.second }, "$again")
            assertEquals(2, pageRefs.size, "$again")
            val phase = if (again == FailureKind.NOT_FOUND) RecorderPhase.IDLE else RecorderPhase.FAILED
            assertEquals(phase, vm.state.value.phase, "$again")
            assertEquals(refused.takeIf { phase == RecorderPhase.FAILED }, vm.state.value.failure, "$again")
            vm.close()
            runCurrent()
        }
    }

    @Test fun `a page had before whose upload is not found uploads the file without the event`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, repository) = viewModel(
            recorder,
            answering(FailureKind.UNAVAILABLE),
            answering(FailureKind.NOT_FOUND),
            answering(null),
            pages = listOf({ RepositoryResult.Content("occ-1") }),
        )
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Stop)
        runCurrent()
        vm.onAction(RecorderAction.Retry)
        runCurrent()
        assertEquals(listOf("occ-1", "occ-1", null), repository.sent.map { it.second })
        assertEquals(RecorderState(), vm.state.value)
        assertEquals(1, pageRefs.size)
        vm.close()
    }

    @Test fun `a recording refused while Transcripts was off keeps its event at the retry`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, repository) = viewModel(
            recorder,
            answering(FailureKind.NOT_FOUND),
            answering(FailureKind.NOT_FOUND),
            answering(null),
            pages = listOf({ RepositoryResult.Content("occ-1") }),
        )
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Stop)
        runCurrent()
        assertEquals(RecorderPhase.FAILED, vm.state.value.phase)
        vm.onAction(RecorderAction.Retry)
        runCurrent()
        assertEquals(RecorderState(), vm.state.value)
        assertEquals(listOf("occ-1", null, "occ-1"), repository.sent.map { it.second })
        vm.close()
    }

    @Test fun `a closed ViewModel ignores actions`() = runTest(dispatcher) {
        val recorder = LoggedRecorder()
        val (vm, _) = viewModel(recorder)
        vm.close()
        vm.onAction(RecorderAction.Start)
        assertEquals(emptyList(), recorder.log)
        assertEquals(RecorderState(), vm.state.value)
    }
}
