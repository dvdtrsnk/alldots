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
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private fun accessOf(role: SpaceRole?) = SpaceAccess { role }

/** A device that keeps every take and logs what becomes of it. */
private class FakeTakes : SpaceTakes {
    val log = mutableListOf<String>()
    override val lost: Flow<Unit> = emptyFlow()
    override val changed = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    override fun isLost(): Boolean = false

    override suspend fun prepare() = Unit

    override fun keep(audio: CapturedAudio, eventId: String?): KeptTake {
        log += "keep"
        return object : KeptTake {
            override fun drop() {
                log += "drop"
            }

            override fun leave() {
                log += "leave"
            }

            override fun handOver() {
                log += "handOver"
            }
        }
    }
}

/** The page of an event is the event of the space named `page-<ref>`; nothing else is read. */
internal object NoMeetings : MeetingRepository {
    override suspend fun page(ref: String): RepositoryResult<String> = RepositoryResult.Content("page-$ref")

    override suspend fun tasks(eventId: String) = RepositoryResult.Content(emptyList<MeetingTask>())

    override suspend fun suggestions(eventId: String) = RepositoryResult.Content(emptyList<MeetingSuggestion>())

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
    private val player = LoggedPlayer()
    private val seats = PlayerSeats(player)
    private val uploads = UploadingRecordings(listOf({ RepositoryResult.Content(Unit) }))
    private val transcripts = ScriptedTranscript()

    private fun factory(
        access: SpaceAccess,
        takes: SpaceTakes? = null,
        recordings: RecordingsRepository = uploads,
    ) = SpaceRecordingsViewModelFactory(
        recordings, transcripts, NoMeetings, NoEvents, recorder, seats, MutableSharedFlow(), access,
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
                    RepositoryResult.Failure(FailureKind.UNAVAILABLE)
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

    @Test fun `a transcript of a space and a personal one take turns on the one speaker`() = runTest(dispatcher) {
        val own = RecordingsViewModelFactory(uploads, transcripts, NoMeetings, NoEvents, recorder, seats)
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
