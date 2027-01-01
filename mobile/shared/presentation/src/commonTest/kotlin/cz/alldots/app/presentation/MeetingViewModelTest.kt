package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.MeetingTaskStatus
import cz.alldots.app.core.PlaybackSource
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.RecordingPairing
import cz.alldots.app.core.RecordingStatus
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.AttendanceStatus
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventAttendanceRepository
import cz.alldots.app.domain.EventAttendee
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.MeetingRepository
import cz.alldots.app.domain.MeetingSuggestion
import cz.alldots.app.domain.MeetingTask
import cz.alldots.app.domain.RecordingEntry
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.TranscriptCandidate
import cz.alldots.app.domain.TranscriptDetail
import cz.alldots.app.domain.TranscriptRepository
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val EVENT = WorkItem(
    kind = ItemKind.EVENT,
    id = "ev-1",
    version = "v1",
    title = "Client meeting",
    schedule = Schedule("2026-10-16", "10:00", "11:30"),
    place = "Office",
    project = ProjectRef("pr-1", "Web", "#FF9500"),
    people = listOf(EntityRef("p1", "Petr")),
    company = EntityRef("c1", "Novak Web"),
)

private val TASKS = listOf(
    MeetingTask("t1", "Send the offer", MeetingTaskStatus.OPEN, null),
    MeetingTask("t2", "Call the client", MeetingTaskStatus.DONE, null),
    MeetingTask("t3", "Pay the invoice", MeetingTaskStatus.MOVED, "Standup"),
    MeetingTask("t4", "Missed one", MeetingTaskStatus.MISSED, null),
)

private val UNREADABLE = FailureKind.UNAVAILABLE

private val SUGGESTIONS = listOf(MeetingSuggestion("tr-1", 0, "Prepare wireframes", "Jana", "2026-10-30"))

private fun recording(status: RecordingStatus = RecordingStatus.DONE) =
    RecordingEntry(
        "tr-1", "Client meeting", "2026-10-16T10:02:00+02:00", 4867, status, RecordingPairing.EVENT, "ev-1",
        "Client meeting", null,
    )

/** Each event is its own page, unless [pages] scripts the answers. */
private class ScriptedMeeting(
    tasks: List<ScriptedStep<List<MeetingTask>>> = listOf({ RepositoryResult.Content(TASKS) }),
    var write: ScriptedStep<Unit> = { RepositoryResult.Content(Unit) },
    pages: List<ScriptedStep<String>>? = null,
) : MeetingRepository {
    val taskCalls = CallScript(tasks)
    val pageCalls = pages?.let { CallScript(it) }
    val pageRefs = mutableListOf<String>()
    val taskReads = mutableListOf<String>()
    val suggestionReads = mutableListOf<String>()
    val writes = mutableListOf<String>()

    override suspend fun page(ref: String): RepositoryResult<String> {
        heldBack()?.let { return it }
        pageRefs += ref
        return pageCalls?.next() ?: RepositoryResult.Content(ref)
    }

    override suspend fun tasks(eventId: String): RepositoryResult<List<MeetingTask>> {
        heldBack()?.let { return it }
        taskReads += eventId
        return taskCalls.next()
    }

    override suspend fun suggestions(eventId: String): RepositoryResult<List<MeetingSuggestion>> {
        heldBack()?.let { return it }
        suggestionReads += eventId
        return RepositoryResult.Content(SUGGESTIONS)
    }

    override suspend fun addTask(eventId: String, title: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        writes += "add:$eventId:$title"
        return write()
    }

    override suspend fun setDone(taskId: String, done: Boolean): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        writes += "done:$taskId:$done"
        return write()
    }
}

private class ScriptedEvents(private val loads: CallScript<WorkItem>) : ItemRepository {
    override suspend fun load(kind: ItemKind, id: String) = loads.next()

    override suspend fun update(item: WorkItem, change: ItemChange, over: ItemChange?): RepositoryResult<WorkItem> =
        error("the page never edits the event itself")

    override suspend fun delete(kind: ItemKind, id: String): RepositoryResult<Unit> =
        error("the page never deletes the event itself")
}

private class ScriptedEventRecordings(private val lists: CallScript<List<RecordingEntry>>) : RecordingsRepository {
    override suspend fun list(eventId: String?) = lists.next()

    override suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit> =
        error("the page never uploads")
}

private class SuggestionTasks(private val write: ScriptedStep<Unit>) : TranscriptRepository {
    val writes = mutableListOf<String>()

    override suspend fun detail(transcriptId: String): RepositoryResult<TranscriptDetail> = error("not read")

    override suspend fun candidates(transcriptId: String): RepositoryResult<List<TranscriptCandidate>> =
        error("not read")

    override suspend fun assignSpeaker(transcriptId: String, speaker: String, personId: String?) = error("not used")

    override suspend fun note(transcriptId: String, actionItemId: Int, noted: Boolean) = error("not used")

    override suspend fun addTask(transcriptId: String, actionItemId: Int): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        writes += "task:$transcriptId:$actionItemId"
        return write()
    }

    override suspend fun removeTask(transcriptId: String, actionItemId: Int) = error("not used")

    override suspend fun playback(blobId: String): RepositoryResult<PlaybackSource> = error("not used")
}

private class Setup(
    val meeting: ScriptedMeeting,
    val events: CallScript<WorkItem>,
    val recordings: CallScript<List<RecordingEntry>>,
    val tasks: SuggestionTasks,
    val vm: MeetingViewModel,
)

private fun setup(
    meeting: ScriptedMeeting = ScriptedMeeting(),
    ref: String = "ev-1",
    events: List<ScriptedStep<WorkItem>> = listOf({ RepositoryResult.Content(EVENT) }),
    recordings: List<ScriptedStep<List<RecordingEntry>>> =
        listOf({ RepositoryResult.Content(listOf(recording())) }),
    enabledAppModules: Flow<Set<AppModuleKey>> = MutableStateFlow(setOf(AppModuleKey.TRANSCRIPTS)),
    access: SpaceAccess? = null,
    suggestionWrite: ScriptedStep<Unit> = { RepositoryResult.Content(Unit) },
    changes: Flow<Unit> = emptyFlow(),
    attendance: EventAttendanceRepository? = null,
): Setup {
    val eventCalls = CallScript(events)
    val recordingCalls = CallScript(recordings)
    val tasks = SuggestionTasks(suggestionWrite)
    val vm =
        MeetingViewModel(
            ref, ScriptedEvents(eventCalls), meeting, ScriptedEventRecordings(recordingCalls), tasks,
            changes = changes,
            enabledAppModules = enabledAppModules,
            access = access,
            attendance = attendance,
        )
    return Setup(meeting, eventCalls, recordingCalls, tasks, vm)
}

@OptIn(ExperimentalCoroutinesApi::class)
class MeetingViewModelTest : MainDispatcherTest() {

    @Test fun `loads the event with its tasks suggestions recordings people and context`() = runTest(dispatcher) {
        val s = setup()
        assertEquals(MeetingState(), s.vm.state.value)
        runCurrent()
        val state = s.vm.state.value
        assertEquals(MeetingPhase.CONTENT, state.phase)
        assertEquals("Client meeting", state.title)
        assertEquals("Office", state.place)
        assertEquals("2026-10-16", state.date)
        assertEquals("10:00", state.timeFrom)
        assertEquals("11:30", state.timeTo)
        assertEquals("Web", state.projectName)
        assertEquals("#FF9500", state.projectColor)
        assertEquals("Novak Web", state.companyName)
        assertEquals(listOf(MeetingPersonRow("p1", "Petr")), state.people)
        assertEquals(listOf("t1", "t2", "t3", "t4"), state.tasks.map { it.id })
        assertEquals("Standup", state.tasks[2].detail)
        assertEquals(listOf("Prepare wireframes"), state.suggestions.map { it.text })
        assertEquals(listOf("tr-1"), state.recordings.map { it.id })
        s.vm.close()
    }

    @Test fun `transcripts count as off until reported so the page reads no suggestions and no recordings`() =
        runTest(dispatcher) {
            val s = setup(enabledAppModules = MutableStateFlow(emptySet()))
            runCurrent()

            val state = s.vm.state.value
            assertEquals(MeetingPhase.CONTENT, state.phase)
            assertFalse(state.transcriptsEnabled)
            assertEquals(listOf("t1", "t2", "t3", "t4"), state.tasks.map { it.id })
            assertEquals(emptyList(), state.suggestions)
            assertEquals(emptyList(), state.recordings)
            assertEquals(emptyList(), s.meeting.suggestionReads)
            assertEquals(0, s.recordings.calls)
            s.vm.close()
        }

    @Test fun `switching transcripts on reads the page again with its suggestions and recordings`() =
        runTest(dispatcher) {
            val enabled = MutableStateFlow(emptySet<AppModuleKey>())
            val s = setup(enabledAppModules = enabled)
            runCurrent()
            assertEquals(1, s.events.calls)

            enabled.value = setOf(AppModuleKey.TRANSCRIPTS)
            runCurrent()

            val state = s.vm.state.value
            assertEquals(MeetingPhase.CONTENT, state.phase)
            assertTrue(state.transcriptsEnabled)
            assertEquals(listOf("Prepare wireframes"), state.suggestions.map { it.text })
            assertEquals(listOf("tr-1"), state.recordings.map { it.id })
            assertEquals(2, s.events.calls)
            assertEquals(listOf("ev-1"), s.meeting.suggestionReads)
            s.vm.close()
        }

    @Test fun `switching transcripts off takes the suggestions and recordings off the page and stops the polling`() =
        runTest(dispatcher) {
            val enabled = MutableStateFlow(setOf(AppModuleKey.TRANSCRIPTS))
            val s = setup(
                recordings = listOf({ RepositoryResult.Content(listOf(recording(RecordingStatus.PROCESSING))) }),
                enabledAppModules = enabled,
            )
            runCurrent()
            assertTrue(s.vm.state.value.recordings.single().processing)

            enabled.value = emptySet()
            runCurrent()
            advanceTimeBy(RECORDINGS_POLL_MILLIS * 3)
            runCurrent()

            val state = s.vm.state.value
            assertFalse(state.transcriptsEnabled)
            assertEquals(emptyList(), state.suggestions)
            assertEquals(emptyList(), state.recordings)
            assertEquals(listOf("t1", "t2", "t3", "t4"), state.tasks.map { it.id })
            assertEquals(1, s.recordings.calls)
            assertEquals(1, s.events.calls)
            s.vm.close()
        }

    @Test fun `a read that answers after transcripts were switched off does not bring them back`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val enabled = MutableStateFlow(setOf(AppModuleKey.TRANSCRIPTS))
            val s = setup(
                events = listOf(answersLate(gate, RepositoryResult.Content(EVENT))),
                enabledAppModules = enabled,
            )
            runCurrent()
            assertEquals(MeetingPhase.LOADING, s.vm.state.value.phase)

            enabled.value = emptySet()
            runCurrent()
            gate.complete(Unit)
            runCurrent()

            val state = s.vm.state.value
            assertEquals(MeetingPhase.CONTENT, state.phase)
            assertEquals("Client meeting", state.title)
            assertEquals(emptyList(), state.suggestions)
            assertEquals(emptyList(), state.recordings)
            s.vm.close()
        }

    @Test fun `any part that cannot be read makes the page an error and retry reads it all again`() =
        runTest(dispatcher) {
            val s = setup(
                meeting = ScriptedMeeting(
                    tasks = listOf(
                        { RepositoryResult.Failure(FailureKind.UNAVAILABLE) },
                        { RepositoryResult.Content(TASKS) },
                    ),
                ),
            )
            runCurrent()
            assertEquals(
                MeetingState(MeetingPhase.ERROR, FailureKind.UNAVAILABLE, transcriptsEnabled = true),
                s.vm.state.value,
            )
            s.vm.onAction(MeetingAction.Retry)
            assertEquals(MeetingPhase.LOADING, s.vm.state.value.phase)
            runCurrent()
            assertEquals(MeetingPhase.CONTENT, s.vm.state.value.phase)
            s.vm.close()
        }

    @Test fun `an event that is gone is not found and an unexpected exception has no kind`() = runTest(dispatcher) {
        val gone = setup(events = listOf({ RepositoryResult.Failure(FailureKind.NOT_FOUND) }))
        val broken = setup(recordings = listOf(crashes()))
        runCurrent()
        assertEquals(
            MeetingState(MeetingPhase.ERROR, FailureKind.NOT_FOUND, transcriptsEnabled = true),
            gone.vm.state.value,
        )
        assertEquals(MeetingState(MeetingPhase.ERROR, null, transcriptsEnabled = true), broken.vm.state.value)
        gone.vm.close()
        broken.vm.close()
    }

    @Test fun `a refresh keeps the page and a failed one leaves it as it was`() = runTest(dispatcher) {
        val s =
            setup(events = listOf({ RepositoryResult.Content(EVENT) }, { RepositoryResult.Failure(UNREADABLE) }))
        runCurrent()
        val loaded = s.vm.state.value
        s.vm.onAction(MeetingAction.Refresh)
        assertEquals(loaded.copy(refreshing = true), s.vm.state.value)
        runCurrent()
        assertEquals(loaded, s.vm.state.value)
        s.vm.close()
    }

    @Test fun `a refresh is refreshing until the page is read again`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val s = setup(
            events = listOf(
                { RepositoryResult.Content(EVENT) },
                answersLate(gate, RepositoryResult.Content(EVENT.copy(title = "Moved"))),
            ),
        )
        runCurrent()
        assertEquals(false, s.vm.state.value.refreshing)
        s.vm.onAction(MeetingAction.Refresh)
        runCurrent()
        assertEquals(true, s.vm.state.value.refreshing)
        assertEquals("Client meeting", s.vm.state.value.title)
        gate.complete(Unit)
        runCurrent()
        assertEquals(false, s.vm.state.value.refreshing)
        assertEquals("Moved", s.vm.state.value.title)
        s.vm.close()
    }

    @Test fun `a refresh before the page loaded is a retry and a late answer of a superseded read is dropped`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val s = setup(
                events = listOf(
                    answersLate(gate, RepositoryResult.Content(EVENT.copy(title = "Stale"))),
                    { RepositoryResult.Content(EVENT) },
                ),
            )
            runCurrent()
            s.vm.onAction(MeetingAction.Refresh)
            runCurrent()
            gate.complete(Unit)
            runCurrent()
            assertEquals("Client meeting", s.vm.state.value.title)
            s.vm.close()
        }

    @Test fun `ticking a task finishes it and ticking a finished one opens it again`() = runTest(dispatcher) {
        val s = setup()
        runCurrent()
        s.vm.onAction(MeetingAction.ToggleTask("t1"))
        assertTrue(s.vm.state.value.tasks.first { it.id == "t1" }.busy)
        assertTrue(s.vm.state.value.working)
        runCurrent()
        s.vm.onAction(MeetingAction.ToggleTask("t2"))
        runCurrent()
        s.vm.onAction(MeetingAction.ToggleTask("t4"))
        runCurrent()
        assertEquals(listOf("done:t1:true", "done:t2:false", "done:t4:true"), s.meeting.writes)
        assertTrue(s.vm.state.value.tasks.none { it.busy })
        assertEquals(false, s.vm.state.value.working)
        s.vm.close()
    }

    @Test fun `a task that went to another event or is unknown cannot be ticked`() = runTest(dispatcher) {
        val s = setup()
        runCurrent()
        s.vm.onAction(MeetingAction.ToggleTask("t3"))
        s.vm.onAction(MeetingAction.ToggleTask("nobody"))
        runCurrent()
        assertEquals(emptyList(), s.meeting.writes)
        s.vm.close()
    }

    @Test fun `a new task is trimmed and a blank one makes nothing`() = runTest(dispatcher) {
        val s = setup()
        runCurrent()
        s.vm.onAction(MeetingAction.AddTask("   "))
        s.vm.onAction(MeetingAction.AddTask("  Book room  "))
        runCurrent()
        assertEquals(listOf("add:ev-1:Book room"), s.meeting.writes)
        s.vm.close()
    }

    @Test fun `a suggestion becomes a task through its transcript and an unknown one does not`() = runTest(dispatcher) {
        val s = setup()
        runCurrent()
        s.vm.onAction(MeetingAction.AddSuggestion("tr-1", 7))
        runCurrent()
        assertEquals(emptyList(), s.tasks.writes)
        s.vm.onAction(MeetingAction.AddSuggestion("tr-1", 0))
        assertTrue(s.vm.state.value.suggestions.single().busy)
        runCurrent()
        assertEquals(listOf("task:tr-1:0"), s.tasks.writes)
        assertTrue(s.vm.state.value.suggestions.none { it.busy })
        s.vm.close()
    }

    @Test fun `a refused write leaves the page and dismissing it clears the failure`() = runTest(dispatcher) {
        val s = setup(meeting = ScriptedMeeting(write = { RepositoryResult.Failure(FailureKind.REJECTED) }))
        runCurrent()
        val loaded = s.vm.state.value
        s.vm.onAction(MeetingAction.ToggleTask("t1"))
        runCurrent()
        assertEquals(loaded.copy(writeFailure = Failed(FailureKind.REJECTED)), s.vm.state.value)
        assertEquals(1, s.events.calls)
        s.vm.onAction(MeetingAction.DismissFailure)
        assertEquals(loaded, s.vm.state.value)
        s.vm.close()
    }

    @Test fun `a task that was refused is told by its title until the next change`() = runTest(dispatcher) {
        var answer: RepositoryResult<Unit> = RepositoryResult.Failure(FailureKind.REJECTED)
        val s = setup(meeting = ScriptedMeeting(write = { answer }))
        runCurrent()
        s.vm.onAction(MeetingAction.AddTask(" Book room "))
        assertTrue(s.vm.state.value.working)
        runCurrent()
        assertFalse(s.vm.state.value.working)
        assertEquals("Book room", s.vm.state.value.refusedTask)
        answer = RepositoryResult.Content(Unit)
        s.vm.onAction(MeetingAction.AddTask("Book room"))
        assertNull(s.vm.state.value.refusedTask)
        runCurrent()
        assertFalse(s.vm.state.value.working)
        assertNull(s.vm.state.value.refusedTask)
        s.vm.close()
    }

    @Test fun `a write whose reread fails keeps the page and reports the failure`() = runTest(dispatcher) {
        val s = setup(events = listOf({ RepositoryResult.Content(EVENT) }, { RepositoryResult.Failure(UNREADABLE) }))
        runCurrent()
        s.vm.onAction(MeetingAction.AddTask("x"))
        runCurrent()
        assertEquals(MeetingPhase.CONTENT, s.vm.state.value.phase)
        assertNull(s.vm.state.value.refusedTask, "the server has the task")
        assertEquals(Failed(FailureKind.UNAVAILABLE), s.vm.state.value.writeFailure)
        assertEquals(false, s.vm.state.value.working)
        s.vm.close()
    }

    @Test fun `a change while another runs or before the page loaded is ignored`() = runTest(dispatcher) {
        val s = setup()
        s.vm.onAction(MeetingAction.AddTask("early"))
        runCurrent()
        assertEquals(emptyList(), s.meeting.writes)
        s.vm.onAction(MeetingAction.AddTask("one"))
        s.vm.onAction(MeetingAction.AddTask("two"))
        runCurrent()
        assertEquals(listOf("add:ev-1:one"), s.meeting.writes)
        s.vm.close()
    }

    @Test fun `a recording in process makes the page read again until it is done`() = runTest(dispatcher) {
        val s = setup(
            recordings = listOf(
                { RepositoryResult.Content(listOf(recording(RecordingStatus.PROCESSING))) },
                { RepositoryResult.Content(listOf(recording())) },
            ),
        )
        runCurrent()
        assertTrue(s.vm.state.value.recordings.single().processing)
        advanceTimeBy(RECORDINGS_POLL_MILLIS)
        runCurrent()
        assertEquals(2, s.recordings.calls)
        assertEquals(false, s.vm.state.value.recordings.single().processing)
        advanceTimeBy(RECORDINGS_POLL_MILLIS * 3)
        runCurrent()
        assertEquals(2, s.recordings.calls)
        s.vm.close()
    }

    @Test fun `closing stops the polling`() = runTest(dispatcher) {
        val s = setup(recordings = listOf({ RepositoryResult.Content(listOf(recording(RecordingStatus.PROCESSING))) }))
        runCurrent()
        s.vm.close()
        advanceTimeBy(RECORDINGS_POLL_MILLIS * 2)
        runCurrent()
        assertEquals(1, s.recordings.calls)
    }

    @Test fun `opening things asks the app to show them`() = runTest(dispatcher) {
        val s = setup()
        runCurrent()
        val received = mutableListOf<MeetingEffect>()
        val collector = launch { s.vm.effects.collect { received += it } }
        s.vm.onAction(MeetingAction.OpenTask("t1"))
        s.vm.onAction(MeetingAction.OpenRecording("tr-1"))
        s.vm.onAction(MeetingAction.OpenNotes)
        s.vm.onAction(MeetingAction.OpenDetails)
        runCurrent()
        collector.cancel()
        assertEquals(
            listOf(
                MeetingEffect.ShowTask("t1"),
                MeetingEffect.ShowRecording("tr-1"),
                MeetingEffect.ShowNotes("ev-1"),
                MeetingEffect.ShowDetails("ev-1"),
            ),
            received,
        )
        s.vm.close()
    }

    @Test fun `an occurrence's page is read and takes tasks and notes as the page's event`() = runTest(dispatcher) {
        val s = setup(
            meeting = ScriptedMeeting(pages = listOf({ RepositoryResult.Content("occ-1") })),
            ref = "series-1@2026-10-16",
        )
        runCurrent()
        val received = mutableListOf<MeetingEffect>()
        val collector = launch { s.vm.effects.collect { received += it } }
        s.vm.onAction(MeetingAction.AddTask("Book room"))
        runCurrent()
        s.vm.onAction(MeetingAction.OpenNotes)
        s.vm.onAction(MeetingAction.OpenDetails)
        runCurrent()
        collector.cancel()
        assertEquals(listOf("series-1@2026-10-16"), s.meeting.pageRefs)
        assertEquals(listOf("occ-1", "occ-1"), s.meeting.taskReads)
        assertEquals(listOf("add:occ-1:Book room"), s.meeting.writes)
        assertEquals(
            listOf(MeetingEffect.ShowNotes("occ-1"), MeetingEffect.ShowDetails("series-1@2026-10-16")),
            received,
        )
        s.vm.close()
    }

    @Test fun `notes are not opened before the page is known`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val s = setup(
            meeting = ScriptedMeeting(pages = listOf(answersLate(gate, RepositoryResult.Content("occ-1")))),
            ref = "series-1@2026-10-16",
        )
        runCurrent()
        val received = mutableListOf<MeetingEffect>()
        val collector = launch { s.vm.effects.collect { received += it } }
        s.vm.onAction(MeetingAction.OpenNotes)
        runCurrent()
        assertEquals(emptyList(), received)
        gate.complete(Unit)
        runCurrent()
        s.vm.onAction(MeetingAction.OpenNotes)
        runCurrent()
        collector.cancel()
        assertEquals(listOf<MeetingEffect>(MeetingEffect.ShowNotes("occ-1")), received)
        s.vm.close()
    }

    @Test fun `a page the server cannot give is an error and retry asks for it again`() = runTest(dispatcher) {
        val s = setup(
            meeting = ScriptedMeeting(
                pages = listOf(
                    { RepositoryResult.Failure(FailureKind.NOT_FOUND) },
                    { RepositoryResult.Content("occ-1") },
                ),
            ),
            ref = "series-1@2026-10-16",
        )
        runCurrent()
        assertEquals(
            MeetingState(MeetingPhase.ERROR, FailureKind.NOT_FOUND, transcriptsEnabled = true),
            s.vm.state.value,
        )
        assertEquals(emptyList(), s.meeting.taskReads)
        s.vm.onAction(MeetingAction.OpenNotes)
        s.vm.onAction(MeetingAction.Retry)
        runCurrent()
        assertEquals(MeetingPhase.CONTENT, s.vm.state.value.phase)
        assertEquals(listOf("occ-1"), s.meeting.taskReads)
        s.vm.onAction(MeetingAction.Refresh)
        runCurrent()
        assertEquals(2, s.meeting.pageRefs.size)
        assertEquals(listOf("occ-1", "occ-1"), s.meeting.taskReads)
        s.vm.close()
    }

    @Test fun `a closed ViewModel ignores actions`() = runTest(dispatcher) {
        val s = setup()
        runCurrent()
        s.vm.close()
        s.vm.onAction(MeetingAction.Retry)
        s.vm.onAction(MeetingAction.AddTask("x"))
        runCurrent()
        assertEquals(1, s.events.calls)
        assertEquals(emptyList(), s.meeting.writes)
    }

    @Test fun `a write elsewhere in the window reads the event again`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val s = setup(
            events = listOf(
                { RepositoryResult.Content(EVENT) },
                { RepositoryResult.Content(EVENT.copy(title = "Moved meeting")) },
            ),
            changes = changes,
        )
        runCurrent()
        changes.emit(Unit)
        runCurrent()
        assertEquals(2, s.events.calls)
        assertEquals("Moved meeting", s.vm.state.value.title)
        s.vm.close()
    }

    @Test fun `the page of a space's event treats transcripts as on and says it is of a space`() = runTest(dispatcher) {
        val s = setup(enabledAppModules = emptyFlow(), access = SpaceAccess { SpaceRole.EDITOR })
        assertTrue(s.vm.state.value.inSpace)
        runCurrent()

        val state = s.vm.state.value
        assertEquals(MeetingPhase.CONTENT, state.phase)
        assertTrue(state.transcriptsEnabled)
        assertTrue(state.inSpace)
        assertFalse(state.readOnly)
        assertEquals(listOf("ev-1"), s.meeting.pageRefs)
        assertEquals(listOf("Prepare wireframes"), state.suggestions.map { it.text })
        assertEquals(listOf("tr-1"), state.recordings.map { it.id })

        s.vm.onAction(MeetingAction.AddTask("Call back"))
        runCurrent()
        assertEquals(listOf("add:ev-1:Call back"), s.meeting.writes)
        s.vm.close()
    }

    @Test fun `a space's page lists people only for an event with a meeting or linked people`() = runTest(dispatcher) {
        val work = FakeWork()
        val alone = listOf<ScriptedStep<WorkItem>>({ RepositoryResult.Content(EVENT.copy(people = emptyList())) })
        fun page() = setup(
            events = alone,
            access = SpaceAccess { SpaceRole.EDITOR },
            attendance = work.attendanceRepository,
        ).vm.also { runCurrent() }

        val nobody = page()
        assertNull(nobody.state.value.attendance)
        assertFalse(nobody.state.value.showsPeople)
        nobody.close()

        val guest = EventAttendee("Eva", "eva@alma.cz", AttendanceStatus.ACCEPTED, isSelf = false, personId = "p1")
        work.onAttendance = {
            RepositoryResult.Content(EventAttendance(null, listOf(guest), canRespond = false, recurring = false))
        }
        val invited = page()
        assertEquals(listOf("p1"), invited.state.value.attendance?.attendees?.map { it.personId })
        assertTrue(invited.state.value.showsPeople)
        invited.close()
    }

    @Test fun `the page of an event outside a space is not of one`() = runTest(dispatcher) {
        val s = setup()
        runCurrent()
        assertFalse(s.vm.state.value.inSpace)
        assertFalse(s.vm.state.value.readOnly)
        s.vm.close()
    }

    @Test fun `a viewer reads the page of a space's event and adds and changes nothing`() = runTest(dispatcher) {
        val s = setup(access = SpaceAccess { SpaceRole.VIEWER })
        runCurrent()
        assertTrue(s.vm.state.value.readOnly)
        assertEquals(listOf("t1", "t2", "t3", "t4"), s.vm.state.value.tasks.map { it.id })

        s.vm.onAction(MeetingAction.AddTask("Call back"))
        s.vm.onAction(MeetingAction.ToggleTask("t1"))
        s.vm.onAction(MeetingAction.AddSuggestion("tr-1", 0))
        runCurrent()

        assertEquals(emptyList(), s.meeting.writes)
        assertEquals(emptyList(), s.tasks.writes)
        assertEquals(1, s.events.calls)
        s.vm.close()
    }

    @Test fun `a page the server refuses a viewer stays refused while an editor's failure is only retried`() =
        runTest(dispatcher) {
            val viewer = SpaceAccess { SpaceRole.VIEWER }
            val refused = setup(
                meeting = ScriptedMeeting(pages = listOf({ RepositoryResult.Failure(FailureKind.UNAUTHORIZED) })),
                access = viewer,
            )
            runCurrent()
            assertEquals(MeetingPhase.ERROR, refused.vm.state.value.phase)
            assertTrue(refused.vm.state.value.pageRefused)
            refused.vm.close()

            val editor = setup(
                meeting = ScriptedMeeting(pages = listOf({ RepositoryResult.Failure(FailureKind.UNAUTHORIZED) })),
                access = SpaceAccess { SpaceRole.EDITOR },
            )
            runCurrent()
            assertEquals(MeetingPhase.ERROR, editor.vm.state.value.phase)
            assertFalse(editor.vm.state.value.pageRefused)
            editor.vm.close()

            val unreadable = setup(
                meeting = ScriptedMeeting(pages = listOf({ RepositoryResult.Failure(UNREADABLE) })),
                access = viewer,
            )
            runCurrent()
            assertFalse(unreadable.vm.state.value.pageRefused)
            unreadable.vm.close()
        }

    /** The page of an event whose window announces on [changes]; each write is announced there as it is answered. */
    private inner class Announcing(private val gate: CompletableDeferred<Unit>? = null, failing: Boolean = false) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        private val answer: ScriptedStep<Unit> = {
            gate?.await()
            changes.emit(Unit)
            if (failing) RepositoryResult.Failure(FailureKind.REJECTED) else RepositoryResult.Content(Unit)
        }
        val s = setup(
            meeting = ScriptedMeeting(write = answer),
            suggestionWrite = answer,
            changes = changes,
        )
    }

    @Test fun `a change of the page is sent after one that was announced on the page's own flow`() =
        runTest(dispatcher) {
            val firsts = listOf(
                MeetingAction.ToggleTask("t1"),
                MeetingAction.AddTask("Book room"),
                MeetingAction.AddSuggestion("tr-1", 0),
            )
            firsts.forEach { first ->
                val s = Announcing().s
                runCurrent()
                s.vm.onAction(first)
                runCurrent()
                assertFalse(s.vm.state.value.working, "$first")

                s.vm.onAction(MeetingAction.ToggleTask("t4"))
                runCurrent()

                assertEquals("done:t4:true", s.meeting.writes.last(), "$first")
                assertFalse(s.vm.state.value.working, "$first")
                s.vm.close()
            }
        }

    @Test fun `a change reported during a write leaves it running and one read follows`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val page = Announcing(gate)
        val s = page.s
        runCurrent()
        s.vm.onAction(MeetingAction.ToggleTask("t1"))
        runCurrent()
        repeat(2) {
            page.changes.emit(Unit)
            runCurrent()
        }
        assertTrue(s.vm.state.value.working)
        assertEquals(1, s.events.calls)

        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf("done:t1:true"), s.meeting.writes)
        assertFalse(s.vm.state.value.working)
        // The page as it opened, as the change left it, and once more for everything reported meanwhile.
        assertEquals(3, s.events.calls)
        s.vm.close()
    }

    @Test fun `a change reported during a write that fails is read once and the failure stays shown`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val page = Announcing(gate, failing = true)
            val s = page.s
            runCurrent()
            s.vm.onAction(MeetingAction.ToggleTask("t1"))
            runCurrent()
            page.changes.emit(Unit)
            runCurrent()
            assertEquals(1, s.events.calls)

            gate.complete(Unit)
            runCurrent()

            assertEquals(2, s.events.calls)
            assertEquals(Failed(FailureKind.REJECTED), s.vm.state.value.writeFailure)
            assertFalse(s.vm.state.value.working)
            s.vm.close()
        }

    @Test fun `a write told of while a change still runs neither cuts it short nor is forgotten`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
            val gate = CompletableDeferred<Unit>()
            var finished = false
            val events = CallScript<WorkItem>(listOf<ScriptedStep<WorkItem>>({ RepositoryResult.Content(EVENT) }))
            val lists = listOf<ScriptedStep<List<RecordingEntry>>>({ RepositoryResult.Content(emptyList()) })
            val vm = MeetingViewModel(
                "ev-1",
                ScriptedEvents(events),
                ScriptedMeeting(
                    write = {
                        gate.await()
                        finished = true
                        RepositoryResult.Content(Unit)
                    },
                ),
                ScriptedEventRecordings(CallScript(lists)),
                SuggestionTasks { RepositoryResult.Content(Unit) },
                changes,
            )
            runCurrent()
            vm.onAction(MeetingAction.AddTask("Book room"))
            runCurrent()
            changes.emit(Unit)
            runCurrent()
            assertEquals(1, events.calls)
            gate.complete(Unit)
            runCurrent()
            assertTrue(finished)
            assertEquals(3, events.calls, "the read after the change and the one that waited")
            assertFalse(vm.state.value.working)
            vm.close()
        }
}
