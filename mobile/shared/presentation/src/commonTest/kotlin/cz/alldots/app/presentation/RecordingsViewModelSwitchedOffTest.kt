package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.RecordingPairing
import cz.alldots.app.core.RecordingStatus
import cz.alldots.app.domain.RecordingEntry
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private val EMPTY_LIST = RecordingsState(RecordingsPhase.CONTENT)

private fun recording(id: String, status: RecordingStatus = RecordingStatus.DONE) =
    RecordingEntry(id, "Name $id", "2026-10-16T10:02:00+02:00", 4867, status, RecordingPairing.NONE, null, null, null)

/** The list of recordings when Transcripts is switched off while the screen is open. */
@OptIn(ExperimentalCoroutinesApi::class)
class RecordingsViewModelSwitchedOffTest : MainDispatcherTest() {
    private val switched = SwitchedOff()
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    private class Opened(
        val vm: RecordingsViewModel,
        val repository: ScriptedRecordings,
        val effects: List<RecordingsEffect>,
        val shown: List<RecordingsState>,
    )

    private fun TestScope.open(vararg lists: ScriptedStep<List<RecordingEntry>>): Opened {
        val repository = ScriptedRecordings(lists.toList())
        val vm = RecordingsViewModel(repository, changes, switched.flow)
        val effects = mutableListOf<RecordingsEffect>()
        val shown = mutableListOf<RecordingsState>()
        backgroundScope.launch {
            try {
                awaitCancellation()
            } finally {
                vm.close()
            }
        }
        backgroundScope.launch { vm.effects.collect { effects += it } }
        backgroundScope.launch { vm.state.collect { shown += it } }
        runCurrent()
        return Opened(vm, repository, effects, shown)
    }

    private val processing = recording("a", RecordingStatus.PROCESSING)

    @Test fun `a list of recordings leaves once and shows nothing of itself when Transcripts is switched off`() =
        runTest(dispatcher) {
            val screen = open({ RepositoryResult.Content(listOf(processing, recording("b"))) })
            assertEquals(listOf("a", "b"), screen.vm.state.value.recordings.map { it.id })
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            runCurrent()
            assertEquals(EMPTY_LIST, screen.vm.state.value)
            assertEquals(listOf<RecordingsEffect>(RecordingsEffect.Close), screen.effects)
            assertTrue(screen.vm.isClosed)
            assertTrue(screen.shown.none { it.phase == RecordingsPhase.ERROR || it.failure != null })
            assertTrue(screen.shown.drop(1).none { it.recordings.isNotEmpty() })
        }

    @Test fun `a list that has left stops polling and reads nothing more`() = runTest(dispatcher) {
        val screen = open(
            { RepositoryResult.Content(listOf(processing)) },
            { RepositoryResult.Content(listOf(recording("a"))) },
        )
        switched.switchOff(AppModuleKey.TRANSCRIPTS)
        runCurrent()
        advanceTimeBy(RECORDINGS_POLL_MILLIS * 3)
        changes.emit(Unit)
        screen.vm.onAction(RecordingsAction.Refresh)
        screen.vm.onAction(RecordingsAction.Retry)
        screen.vm.onAction(RecordingsAction.Open("a"))
        runCurrent()
        assertEquals(1, screen.repository.listCalls.calls)
        assertEquals(EMPTY_LIST, screen.vm.state.value)
        assertEquals(listOf<RecordingsEffect>(RecordingsEffect.Close), screen.effects)
    }

    @Test fun `a list leaves once however many times Transcripts is reported off`() = runTest(dispatcher) {
        val screen = open({ RepositoryResult.Content(listOf(recording("a"))) })
        switched.switchOff(AppModuleKey.TRANSCRIPTS)
        runCurrent()
        switched.switchOn(AppModuleKey.TRANSCRIPTS)
        runCurrent()
        switched.switchOff(AppModuleKey.TRANSCRIPTS, AppModuleKey.BOOKS)
        runCurrent()
        assertEquals(listOf<RecordingsEffect>(RecordingsEffect.Close), screen.effects)
    }

    @Test fun `a list stays while another app module is switched off or none was`() = runTest(dispatcher) {
        val screen = open({ RepositoryResult.Content(listOf(processing)) })
        val loaded = screen.vm.state.value
        switched.switchOff(AppModuleKey.BOOKS, AppModuleKey.MOVIES, AppModuleKey.RECIPES)
        runCurrent()
        switched.switchOn(AppModuleKey.TRANSCRIPTS)
        runCurrent()
        assertEquals(loaded, screen.vm.state.value)
        assertTrue(screen.effects.isEmpty())
        assertFalse(screen.vm.isClosed)
        screen.vm.onAction(RecordingsAction.Open("a"))
        runCurrent()
        assertEquals(listOf<RecordingsEffect>(RecordingsEffect.OpenTranscript("a")), screen.effects)
        advanceTimeBy(RECORDINGS_POLL_MILLIS)
        runCurrent()
        assertEquals(2, screen.repository.listCalls.calls)
    }

    @Test fun `a read still under way when Transcripts is switched off leaves when it answers with the list`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val screen = open({
                gate.await()
                RepositoryResult.Content(listOf(processing))
            })
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            runCurrent()
            assertEquals(RecordingsPhase.LOADING, screen.vm.state.value.phase)
            gate.complete(Unit)
            runCurrent()
            assertEquals(EMPTY_LIST, screen.vm.state.value)
            assertEquals(listOf<RecordingsEffect>(RecordingsEffect.Close), screen.effects)
            assertTrue(screen.vm.isClosed)
            assertTrue(screen.shown.none { it.phase == RecordingsPhase.ERROR || it.recordings.isNotEmpty() })
            advanceTimeBy(RECORDINGS_POLL_MILLIS * 2)
            assertEquals(1, screen.repository.listCalls.calls)
        }

    @Test fun `a read still under way when Transcripts is switched off leaves when it answers not found`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val screen = open({
                gate.await()
                RepositoryResult.Failure(FailureKind.NOT_FOUND)
            })
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            runCurrent()
            gate.complete(Unit)
            runCurrent()
            assertEquals(EMPTY_LIST, screen.vm.state.value)
            assertEquals(listOf<RecordingsEffect>(RecordingsEffect.Close), screen.effects)
            assertTrue(screen.shown.none { it.phase == RecordingsPhase.ERROR })
        }

    @Test fun `a failed read that is tried again after Transcripts went off leaves when it answers not found`() =
        runTest(dispatcher) {
            val screen = open(
                { RepositoryResult.Failure(FailureKind.UNAVAILABLE) },
                { RepositoryResult.Failure(FailureKind.NOT_FOUND) },
            )
            assertEquals(RecordingsState(RecordingsPhase.ERROR, FailureKind.UNAVAILABLE), screen.vm.state.value)
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            runCurrent()
            assertFalse(screen.vm.isClosed)
            screen.vm.onAction(RecordingsAction.Retry)
            runCurrent()
            assertEquals(EMPTY_LIST, screen.vm.state.value)
            assertEquals(listOf<RecordingsEffect>(RecordingsEffect.Close), screen.effects)
        }

    @Test fun `a list opened while Transcripts is already off keeps the failure of its read`() = runTest(dispatcher) {
        switched.switchOff(AppModuleKey.TRANSCRIPTS)
        val screen = open(
            { RepositoryResult.Failure(FailureKind.NOT_FOUND) },
            { RepositoryResult.Failure(FailureKind.NOT_FOUND) },
        )
        assertEquals(RecordingsState(RecordingsPhase.ERROR, FailureKind.NOT_FOUND), screen.vm.state.value)
        screen.vm.onAction(RecordingsAction.Retry)
        runCurrent()
        assertEquals(RecordingsState(RecordingsPhase.ERROR, FailureKind.NOT_FOUND), screen.vm.state.value)
        assertTrue(screen.effects.isEmpty())
        assertFalse(screen.vm.isClosed)
    }

    @Test fun `a list opened while Transcripts is already off leaves when its read answers with data`() =
        runTest(dispatcher) {
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            val screen = open(
                { RepositoryResult.Content(listOf(processing, recording("b"))) },
                { RepositoryResult.Content(listOf(recording("a"))) },
            )
            assertEquals(EMPTY_LIST, screen.vm.state.value)
            assertEquals(listOf<RecordingsEffect>(RecordingsEffect.Close), screen.effects)
            assertTrue(screen.vm.isClosed)
            assertTrue(screen.shown.none { it.phase == RecordingsPhase.ERROR || it.recordings.isNotEmpty() })
            advanceTimeBy(RECORDINGS_POLL_MILLIS * 2)
            assertEquals(1, screen.repository.listCalls.calls)
        }

    @Test fun `a refresh that answers not found while no report says Transcripts went off keeps the list`() =
        runTest(dispatcher) {
            val screen = open(
                { RepositoryResult.Content(listOf(recording("a"))) },
                { RepositoryResult.Failure(FailureKind.NOT_FOUND) },
            )
            val loaded = screen.vm.state.value
            changes.emit(Unit)
            runCurrent()
            assertEquals(2, screen.repository.listCalls.calls)
            assertEquals(loaded, screen.vm.state.value)
            assertTrue(screen.effects.isEmpty())
        }
}
