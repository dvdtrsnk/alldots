package cz.alldots.app.presentation

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.KeptTake
import cz.alldots.app.domain.MeetingRepository
import cz.alldots.app.domain.MeetingSuggestion
import cz.alldots.app.domain.MeetingTask
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceTakes
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private fun accessOf(role: SpaceRole?) = SpaceAccess { role }

/** A device that keeps every take and logs what becomes of it. */
private class FakeTakes(private val ready: CompletableDeferred<Unit>? = null, var keeps: Boolean = true) :
    SpaceTakes {
    val log = mutableListOf<String>()
    var gone = false

    /** Whether the hand-over can be written. */
    var writes = true
    override val lost = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    override val changed = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    override fun isLost(): Boolean = gone

    override suspend fun prepare() {
        ready?.await()
    }

    override fun keep(audio: CapturedAudio, eventId: String?, person: String): KeptTake? {
        if (!keeps || ready?.isCompleted == false) return null
        log += "keep"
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

/** The page of an event is the event of the space named `page-<ref>`; nothing else is read. */
internal object NoMeetings : MeetingRepository {
    override suspend fun page(ref: String): RepositoryResult<String> =
        heldBack() ?: RepositoryResult.Content("page-$ref")

    override suspend fun tasks(eventId: String) = heldBack() ?: RepositoryResult.Content(emptyList<MeetingTask>())

    override suspend fun suggestions(eventId: String) =
        heldBack() ?: RepositoryResult.Content(emptyList<MeetingSuggestion>())

    override suspend fun addTask(eventId: String, title: String): RepositoryResult<Unit> = error("not used")

    override suspend fun setDone(taskId: String, done: Boolean): RepositoryResult<Unit> = error("not used")
}

internal object NoEvents : ItemRepository {
    override suspend fun load(kind: ItemKind, id: String): RepositoryResult<WorkItem> = error("not used")

    override suspend fun update(item: WorkItem, change: ItemChange, over: ItemChange?): RepositoryResult<WorkItem> =
        error("not used")

    override suspend fun delete(kind: ItemKind, id: String): RepositoryResult<Unit> = error("not used")
}

@OptIn(ExperimentalCoroutinesApi::class)
class SpaceRecordingsScreensTest : MainDispatcherTest() {
    private val recorder = LoggedRecorder()
    private val microphone = Microphone(recorder)
    private val player = LoggedPlayer()
    private val seats = PlayerSeats(player)
    private val uploads = UploadingRecordings(listOf({ RepositoryResult.Content(Unit) }))
    private val transcripts = ScriptedTranscript()

    private fun factory(
        access: SpaceAccess,
        takes: SpaceTakes? = null,
        recordings: RecordingsRepository = uploads,
    ) = SpaceRecordingsViewModelFactory(
        recordings, transcripts, NoMeetings, NoEvents, microphone, seats, MutableSharedFlow(), access,
        TestDevice::signIn,
        takes = takes?.let { { it } },
    )

    private fun TestScope.transcript(access: SpaceAccess): TranscriptViewModel {
        val vm = factory(access).transcriptViewModel("tr-1")
        runCurrent()
        return vm
    }

    @Test fun `the recordings of a space say whether the member can only read`() = runTest(dispatcher) {
        listOf(SpaceRole.OWNER to false, SpaceRole.EDITOR to false, SpaceRole.VIEWER to true).forEach { (role, only) ->
            val vm = factory(accessOf(role)).recordingsViewModel()
            runCurrent()
            assertEquals(only, vm.state.value.readOnly, "$role")
            assertEquals(RecordingsPhase.CONTENT, vm.state.value.phase, "$role")
            vm.close()
        }
    }

    @Test fun `a viewer's recorder takes no microphone and sends nothing while an editor's records and uploads`() =
        runTest(dispatcher) {
            val viewer = factory(accessOf(SpaceRole.VIEWER)).recorderViewModel(null)
            runCurrent()
            viewer.onAction(RecorderAction.Start)
            viewer.onAction(RecorderAction.Import("/tmp/file.m4a"))
            runCurrent()
            assertEquals(RecorderState(), viewer.state.value)
            assertEquals(emptyList<String>(), recorder.log)
            assertEquals(emptyList<Pair<String, String?>>(), uploads.sent)
            viewer.close()

            val editor = factory(accessOf(SpaceRole.EDITOR)).recorderViewModel(null)
            runCurrent()
            editor.onAction(RecorderAction.Start)
            editor.onAction(RecorderAction.Stop)
            runCurrent()
            assertEquals(listOf<Pair<String, String?>>("take.m4a" to null), uploads.sent)
            editor.close()
        }

    @Test fun `a take made read-only by a refusal is handed over at the stop and a thrown away one is not sent`() =
        runTest(dispatcher) {
            val access = accessOf(SpaceRole.EDITOR)
            val takes = FakeTakes()
            val vm = factory(access, takes).recorderViewModel(null)
            runCurrent()
            vm.onAction(RecorderAction.Start)
            access.writeRefused()
            runCurrent()

            vm.onAction(RecorderAction.Pause)
            vm.onAction(RecorderAction.Resume)
            assertEquals(RecorderPhase.RECORDING, vm.state.value.phase)
            assertEquals(emptyList<String>(), takes.log)

            vm.onAction(RecorderAction.Stop)
            runCurrent()
            assertEquals(RecorderState(ownPlace = true), vm.state.value)
            assertEquals(listOf("keep", "handOver"), takes.log)
            assertEquals(emptyList<Pair<String, String?>>(), uploads.sent)

            vm.onAction(RecorderAction.Discard)
            vm.close()
            assertEquals(listOf("keep", "handOver"), takes.log)

            takes.log.clear()
            val editing = accessOf(SpaceRole.EDITOR)
            val thrown = factory(editing, takes).recorderViewModel(null)
            runCurrent()
            thrown.onAction(RecorderAction.Start)
            editing.writeRefused()
            runCurrent()
            thrown.onAction(RecorderAction.Discard)
            assertEquals(RecorderState(), thrown.state.value)
            thrown.close()
            assertEquals(emptyList<String>(), takes.log)
        }

    @Test fun `a failed take of a member made a viewer is handed over once the server says so`() =
        runTest(dispatcher) {
            var role = SpaceRole.EDITOR
            val takes = FakeTakes()
            val failing = object : RecordingsRepository by uploads {
                override suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit> =
                    heldBack() ?: RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            val vm = factory(SpaceAccess { role }, takes, failing).recorderViewModel(null)
            runCurrent()
            vm.onAction(RecorderAction.Start)
            vm.onAction(RecorderAction.Stop)
            runCurrent()
            assertEquals(RecorderPhase.FAILED, vm.state.value.phase)

            role = SpaceRole.VIEWER
            takes.changed.emit(Unit)
            runCurrent()
            assertEquals(RecorderState(ownPlace = true), vm.state.value)
            vm.close()
            assertEquals(listOf("keep", "handOver"), takes.log)
        }

    @Test fun `losing the space ends the take in hand and hands it over without saying so here`() =
        runTest(dispatcher) {
            for (from in listOf("recording", "paused", "uploading", "failed")) {
                val takes = FakeTakes()
                val recordings = object : RecordingsRepository by uploads {
                    override suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit> =
                        heldBack() ?: RepositoryResult.Failure(FailureKind.UNAVAILABLE).takeIf { from == "failed" }
                            ?: awaitCancellation()
                }
                val vm = factory(accessOf(SpaceRole.EDITOR), takes, recordings).recorderViewModel(null)
                runCurrent()
                vm.onAction(RecorderAction.Start)
                if (from == "paused") vm.onAction(RecorderAction.Pause)
                if (from == "uploading" || from == "failed") vm.onAction(RecorderAction.Stop)
                runCurrent()

                takes.gone = true
                takes.lost.emit(Unit)
                runCurrent()

                assertEquals(RecorderState(), vm.state.value, from)
                assertEquals(listOf("keep", "handOver"), takes.log, from)
                vm.close()
                assertEquals(listOf("keep", "handOver"), takes.log, from)
            }
        }

    @Test fun `a screen closed with the microphone open hands the take over when the space takes it no more`() =
        runTest(dispatcher) {
            for (cause in listOf("viewer", "lost")) {
                val access = accessOf(SpaceRole.EDITOR)
                val takes = FakeTakes()
                val vm = factory(access, takes).recorderViewModel(null)
                runCurrent()
                vm.onAction(RecorderAction.Start)
                if (cause == "viewer") access.writeRefused() else takes.gone = true
                vm.close()
                runCurrent()
                assertEquals(listOf("keep", "handOver"), takes.log, cause)
            }
        }

    @Test fun `a file the device cannot keep is uploaded and a viewer who cannot keep it has it stay`() =
        runTest(dispatcher) {
            val takes = FakeTakes(keeps = false)
            val vm = factory(accessOf(SpaceRole.EDITOR), takes).recorderViewModel(null)
            runCurrent()
            vm.onAction(RecorderAction.Start)
            vm.onAction(RecorderAction.Stop)
            runCurrent()
            assertEquals(listOf<Pair<String, String?>>("take.m4a" to null), uploads.sent)
            assertEquals(RecorderState(), vm.state.value)
            assertEquals(emptyList<String>(), takes.log)
            vm.close()

            val access = accessOf(SpaceRole.EDITOR)
            val refusing = object : RecordingsRepository by uploads {
                override suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit> =
                    heldBack() ?: RepositoryResult.Failure(FailureKind.REJECTED)
            }
            val viewer = factory(access, takes, refusing).recorderViewModel(null)
            runCurrent()
            viewer.onAction(RecorderAction.Start)
            access.writeRefused()
            viewer.onAction(RecorderAction.Stop)
            runCurrent()
            assertEquals(RecorderPhase.FAILED, viewer.state.value.phase)
            viewer.close()
        }

    @Test fun `a file stopped before the device can keep it is kept before its upload`() = runTest(dispatcher) {
        val ready = CompletableDeferred<Unit>()
        val takes = FakeTakes(ready)
        val vm = factory(accessOf(SpaceRole.EDITOR), takes).recorderViewModel(null)
        runCurrent()
        vm.onAction(RecorderAction.Import("/tmp/file.m4a"))
        runCurrent()
        assertEquals(RecorderPhase.UPLOADING, vm.state.value.phase)
        assertEquals(emptyList<Pair<String, String?>>(), uploads.sent)

        ready.complete(Unit)
        runCurrent()
        assertEquals(listOf("keep", "drop"), takes.log)
        assertEquals(listOf<Pair<String, String?>>("take.m4a" to null), uploads.sent)
        vm.close()
    }

    @Test fun `a thrown away upload that succeeds late leaves the next take and its copy alone`() =
        runTest(dispatcher) {
            val takes = FakeTakes()
            val first = CompletableDeferred<Unit>()
            var sent = 0
            val recordings = object : RecordingsRepository by uploads {
                override suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit> {
                    heldBack()?.let { return it }
                    val later = sent++ > 0
                    if (!later) withContext(NonCancellable) { first.await() }
                    return if (later) {
                        RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                    } else {
                        RepositoryResult.Content(Unit)
                    }
                }
            }
            val vm = factory(accessOf(SpaceRole.EDITOR), takes, recordings).recorderViewModel(null)
            runCurrent()
            vm.onAction(RecorderAction.Import("/tmp/first.m4a"))
            runCurrent()
            vm.onAction(RecorderAction.Discard)
            recorder.imported = recorder.imported?.run {
                CapturedAudio(path, fileName, mimeType, recordedAt, durationSeconds)
            }
            vm.onAction(RecorderAction.Import("/tmp/second.m4a"))
            runCurrent()

            first.complete(Unit)
            runCurrent()

            assertEquals(RecorderPhase.FAILED, vm.state.value.phase)
            assertEquals(true, vm.state.value.canRetry)
            assertEquals(listOf("keep", "drop", "keep"), takes.log)
            vm.close()
        }

    @Test fun `a screen closed with a failed file leaves its copy, or hands it over when the space takes it no more`() =
        runTest(dispatcher) {
            for ((cause, end) in listOf("none" to "leave", "viewer" to "handOver", "lost" to "handOver")) {
                val access = accessOf(SpaceRole.EDITOR)
                val takes = FakeTakes()
                val failing = object : RecordingsRepository by uploads {
                    override suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit> =
                        heldBack() ?: RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                }
                val vm = factory(access, takes, failing).recorderViewModel(null)
                runCurrent()
                vm.onAction(RecorderAction.Start)
                vm.onAction(RecorderAction.Stop)
                runCurrent()
                assertEquals(RecorderPhase.FAILED, vm.state.value.phase, cause)

                if (cause == "viewer") access.writeRefused()
                if (cause == "lost") takes.gone = true
                vm.close()
                runCurrent()

                assertEquals(listOf("keep", end), takes.log, cause)
            }
        }

    @Test fun `a viewer whose role came back before the stop sends the take to the project's event`() =
        runTest(dispatcher) {
            var role = SpaceRole.EDITOR
            val access = SpaceAccess { role }
            val takes = FakeTakes()
            val vm = factory(access, takes).recorderViewModel("ev-1")
            runCurrent()
            vm.onAction(RecorderAction.Start)
            access.writeRefused()
            runCurrent()
            // The server is reached again and names them an editor.
            takes.changed.emit(Unit)
            runCurrent()
            vm.onAction(RecorderAction.Stop)
            runCurrent()

            assertEquals(listOf<Pair<String, String?>>("take.m4a" to "page-ev-1"), uploads.sent)
            assertEquals(listOf("keep", "drop"), takes.log)
            vm.close()
        }

    @Test fun `an upload on its way that succeeds after the role changed hands nothing over`() = runTest(dispatcher) {
        val access = accessOf(SpaceRole.EDITOR)
        val takes = FakeTakes()
        val answer = CompletableDeferred<RepositoryResult<Unit>>()
        val vm = factory(access, takes, UploadingRecordings(listOf({ answer.await() }))).recorderViewModel(null)
        runCurrent()
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Stop)
        runCurrent()
        access.writeRefused()
        runCurrent()
        assertEquals(RecorderPhase.UPLOADING, vm.state.value.phase)

        answer.complete(RepositoryResult.Content(Unit))
        runCurrent()
        assertEquals(RecorderState(), vm.state.value)
        assertEquals(listOf("keep", "drop"), takes.log)
        vm.close()
    }

    @Test fun `a transcript of a space says so and a viewer's changes nothing in it`() = runTest(dispatcher) {
        val viewer = transcript(accessOf(SpaceRole.VIEWER))
        assertTrue(viewer.state.value.inSpace)
        assertTrue(viewer.state.value.readOnly)

        listOf(
            TranscriptAction.AddTask(0),
            TranscriptAction.Follow(0),
            TranscriptAction.Undo(1),
            TranscriptAction.Speaker.OpenMenu("S3"),
            TranscriptAction.Speaker.Assign("p3"),
        ).forEach { viewer.onAction(it) }
        runCurrent()
        assertEquals(emptyList<String>(), transcripts.writes)
        assertEquals(null, viewer.state.value.speakerMenu)
        assertEquals(1, transcripts.detailCalls.calls)

        viewer.onAction(TranscriptAction.Player.TogglePlay)
        assertTrue(viewer.state.value.player.playing)
        viewer.close()
    }

    @Test fun `an editor of a space changes its transcript and a transcript outside a space is not of one`() =
        runTest(dispatcher) {
            val editor = transcript(accessOf(SpaceRole.EDITOR))
            assertTrue(editor.state.value.inSpace)
            assertFalse(editor.state.value.readOnly)
            editor.onAction(TranscriptAction.Follow(0))
            runCurrent()
            assertEquals(listOf("note:0:true"), transcripts.writes)
            editor.close()

            val own = TranscriptViewModel("tr-1", transcripts, player)
            runCurrent()
            assertFalse(own.state.value.inSpace)
            own.close()
        }

    @Test fun `the recorder of a space's event sends its recording to the page the space names for the event`() =
        runTest(dispatcher) {
            val editor = factory(accessOf(SpaceRole.EDITOR)).recorderViewModel("ev-1")
            runCurrent()
            editor.onAction(RecorderAction.Start)
            editor.onAction(RecorderAction.Stop)
            runCurrent()
            assertEquals(listOf<Pair<String, String?>>("take.m4a" to "page-ev-1"), uploads.sent)
            editor.close()
        }

    private fun failingWith(kind: FailureKind) = RepositoryResult.Failure(kind)

    /** A space whose event is gone when the upload runs: the page is not found, and the upload answers [upload]. */
    private fun eventGone(access: SpaceAccess, takes: FakeTakes, event: String, upload: FailureKind?) =
        recorderOver(access, takes, event, { failingWith(FailureKind.NOT_FOUND) }, answering(upload))

    private fun answering(upload: FailureKind?): ScriptedStep<Unit> =
        { upload?.let(::failingWith) ?: RepositoryResult.Content(Unit) }

    private fun recorderOver(
        access: SpaceAccess,
        takes: FakeTakes,
        event: String,
        page: ScriptedStep<String>,
        vararg answers: ScriptedStep<Unit>,
    ): Pair<RecorderViewModel, UploadingRecordings> {
        val repository = UploadingRecordings(answers.toList())
        val pages = CallScript(listOf(page))
        val signedIn = TestDevice::signIn
        return RecorderViewModel(event, microphone, repository, { pages.next() }, signedIn, access, takes) to repository
    }

    private fun TestScope.record(vm: RecorderViewModel) {
        runCurrent()
        vm.onAction(RecorderAction.Start)
        vm.onAction(RecorderAction.Stop)
        runCurrent()
    }

    private data class Gone(
        val name: String,
        val page: FailureKind?,
        val event: String,
        val upload: FailureKind?,
        val sent: List<String?>,
        val log: List<String>,
        val failure: FailureKind?,
    )

    @Test fun `a recording whose event is gone is handed over once and one that can still go is not`() =
        runTest(dispatcher) {
            val handed = listOf("keep", "handOver")
            val dropped = listOf("keep", "drop")
            val staying = listOf("keep", "leave")
            val rows = mutableListOf<Gone>()
            val day = "series-1@2026-10-16"
            for (upload in listOf(null, FailureKind.NOT_FOUND, FailureKind.UNAUTHORIZED, FailureKind.UNAVAILABLE)) {
                for (event in listOf("ev-1", day)) {
                    // The page is had: the upload goes to it.
                    rows += Gone(
                        "found $event $upload", null, event, upload, listOf("occ-1"),
                        when (upload) {
                            null -> dropped
                            FailureKind.NOT_FOUND -> handed
                            else -> staying
                        },
                        upload.takeIf { it != FailureKind.NOT_FOUND },
                    )
                }
                rows += Gone(
                    "not found ev-1 $upload", FailureKind.NOT_FOUND, "ev-1", upload, listOf("ev-1"),
                    when (upload) {
                        null -> dropped
                        FailureKind.UNAVAILABLE -> staying
                        else -> handed
                    },
                    upload.takeIf { it == FailureKind.UNAVAILABLE },
                )
                rows += Gone("not found day $upload", FailureKind.NOT_FOUND, day, upload, emptyList(), handed, null)
            }
            val off = FailureKind.UNAVAILABLE
            rows += Gone("no connection", off, "ev-1", null, emptyList(), staying, off)

            val failed = mutableListOf<String>()
            for (row in rows) {
                val takes = FakeTakes()
                val (vm, repository) = recorderOver(
                    accessOf(SpaceRole.EDITOR),
                    takes,
                    row.event,
                    { row.page?.let(::failingWith) ?: RepositoryResult.Content("occ-1") },
                    answering(row.upload),
                )
                record(vm)
                val phase = vm.state.value
                vm.close()
                runCurrent()
                val seen = Triple(repository.sent.map { it.second }, takes.log.toList(), phase.failure)
                val expected = Triple(row.sent, row.log, row.failure)
                val idle = phase == RecorderState()
                if (seen != expected || idle != (row.failure == null)) failed += "${row.name}: $seen $phase"
            }
            assertEquals(emptyList<String>(), failed)
        }

    @Test fun `a recording that cannot be handed over stays with the screen and a retry can succeed`() =
        runTest(dispatcher) {
            for (cause in listOf("cannot keep", "cannot write")) {
                val takes = FakeTakes(keeps = cause != "cannot keep").apply { writes = cause != "cannot write" }
                val (vm, repository) = eventGone(accessOf(SpaceRole.EDITOR), takes, "ev-1", FailureKind.NOT_FOUND)
                record(vm)
                assertEquals(RecorderPhase.FAILED, vm.state.value.phase, cause)
                assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure, cause)
                assertTrue(vm.state.value.canRetry, cause)
                assertTrue(recorder.log.none { it.startsWith("delete") }, cause)

                takes.keeps = true
                takes.writes = true
                vm.onAction(RecorderAction.Retry)
                runCurrent()
                assertEquals(RecorderState(), vm.state.value, cause)
                assertEquals("delete:take.m4a", recorder.log.last(), cause)
                assertEquals(listOf<String?>("ev-1", "ev-1"), repository.sent.map { it.second }, cause)
                vm.close()
                runCurrent()
                recorder.log.clear()
            }
        }

    @Test fun `a screen closed with a file that could not be handed over leaves it to the outbox`() =
        runTest(dispatcher) {
            val takes = FakeTakes().apply { writes = false }
            val (vm, _) = eventGone(accessOf(SpaceRole.EDITOR), takes, "ev-1", FailureKind.NOT_FOUND)
            record(vm)
            vm.close()
            runCurrent()
            assertEquals(listOf("keep", "handOver", "handOver", "handOverLater"), takes.log)
            assertEquals("delete:take.m4a", recorder.log.last())
        }

    @Test fun `a page had before whose upload is not found hands the recording over`() = runTest(dispatcher) {
        val takes = FakeTakes()
        val (vm, repository) = recorderOver(
            accessOf(SpaceRole.EDITOR),
            takes,
            "ev-1",
            { RepositoryResult.Content("occ-1") },
            answering(FailureKind.UNAVAILABLE),
            answering(FailureKind.NOT_FOUND),
        )
        record(vm)
        vm.onAction(RecorderAction.Retry)
        runCurrent()
        assertEquals(listOf<String?>("occ-1", "occ-1"), repository.sent.map { it.second })
        assertEquals(RecorderState(), vm.state.value)
        assertEquals(listOf("keep", "handOver"), takes.log)
        vm.close()
    }

    @Test fun `a viewer and a lost space are asked about before an event that is gone`() = runTest(dispatcher) {
        for (cause in listOf("viewer", "lost")) {
            val access = accessOf(SpaceRole.EDITOR)
            val takes = FakeTakes()
            val (vm, _) = recorderOver(
                access,
                takes,
                "ev-1",
                {
                    if (cause == "viewer") access.writeRefused() else takes.gone = true
                    failingWith(FailureKind.NOT_FOUND)
                },
                answering(FailureKind.UNAUTHORIZED),
            )
            record(vm)
            assertEquals(RecorderState(ownPlace = cause == "viewer"), vm.state.value, cause)
            assertEquals(listOf("keep", "handOver"), takes.log, cause)
            vm.close()
        }
    }

    private enum class Closing { RUNNING, PAUSED, DISCARDED }

    @Test fun `a screen closed with a take keeps and hands it over unless it was thrown away`() = runTest(dispatcher) {
        for (closing in Closing.entries) {
            for (cause in listOf("kept", "cannot keep", "cannot write")) {
                val takes = FakeTakes(keeps = cause != "cannot keep").apply { writes = cause != "cannot write" }
                recorder.log.clear()
                val vm = factory(accessOf(SpaceRole.EDITOR), takes).recorderViewModel(null)
                runCurrent()
                vm.onAction(RecorderAction.Start)
                if (closing == Closing.PAUSED) vm.onAction(RecorderAction.Pause)
                if (closing == Closing.DISCARDED) vm.onAction(RecorderAction.Discard)
                vm.close()
                runCurrent()

                val label = "$closing $cause"
                val expected = when {
                    closing == Closing.DISCARDED || cause == "cannot keep" -> emptyList()
                    cause == "cannot write" -> listOf("keep", "handOver", "handOverLater")
                    else -> listOf("keep", "handOver")
                }
                assertEquals(expected, takes.log, label)
                if (closing == Closing.DISCARDED) {
                    assertEquals("cancel", recorder.log.last(), label)
                } else {
                    assertEquals(listOf("stop", "delete:take.m4a"), recorder.log.takeLast(2), label)
                }
            }
        }
    }

    @Test fun `a transcript of a space and a personal one take turns on the one speaker`() = runTest(dispatcher) {
        val signedIn = TestDevice::signIn
        val own = RecordingsViewModelFactory(uploads, transcripts, NoMeetings, NoEvents, microphone, seats, signedIn)
            .transcriptViewModel("tr-2")
        runCurrent()
        own.onAction(TranscriptAction.Player.TogglePlay)
        player.log.clear()

        val inSpace = transcript(accessOf(SpaceRole.VIEWER))
        assertEquals(emptyList(), player.log)
        assertTrue(own.state.value.player.playing)

        inSpace.onAction(TranscriptAction.Player.TogglePlay)
        assertTrue(inSpace.state.value.player.playing)
        assertFalse(own.state.value.player.playing)

        player.log.clear()
        own.close()
        runCurrent()
        assertEquals(emptyList(), player.log)
        inSpace.close()
        runCurrent()
        assertEquals(listOf("release"), player.log)
    }
}
