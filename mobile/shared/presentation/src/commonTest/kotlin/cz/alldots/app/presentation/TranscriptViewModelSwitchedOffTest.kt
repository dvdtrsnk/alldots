package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The transcript when Transcripts is switched off while the screen is open. */
@OptIn(ExperimentalCoroutinesApi::class)
class TranscriptViewModelSwitchedOffTest : MainDispatcherTest() {
    private val switched = SwitchedOff()

    private class Opened(
        val vm: TranscriptViewModel,
        val repository: ScriptedTranscript,
        val player: LoggedPlayer,
        val effects: List<TranscriptEffect>,
        val shown: List<TranscriptState>,
    )

    private fun TestScope.open(repository: ScriptedTranscript = ScriptedTranscript()): Opened {
        val player = LoggedPlayer()
        val vm = TranscriptViewModel("tr-1", repository, player, switched.flow)
        val effects = mutableListOf<TranscriptEffect>()
        val shown = mutableListOf<TranscriptState>()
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
        return Opened(vm, repository, player, effects, shown)
    }

    @Test fun `a transcript leaves once and shows nothing of itself when Transcripts is switched off`() =
        runTest(dispatcher) {
            val screen = open()
            assertEquals(TranscriptPhase.CONTENT, screen.vm.state.value.phase)
            assertEquals(1, screen.player.log.count { it.startsWith("prepare") })
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            runCurrent()
            assertEquals(TranscriptState(), screen.vm.state.value)
            assertEquals(listOf<TranscriptEffect>(TranscriptEffect.Close), screen.effects)
            assertTrue(screen.vm.isClosed)
            assertTrue(screen.shown.none { it.phase == TranscriptPhase.ERROR || it.failure != null })
            assertTrue(screen.shown.drop(1).none { it.actionItems.isNotEmpty() || it.segments.isNotEmpty() })
            assertEquals(1, screen.player.log.count { it == "release" })
        }

    @Test fun `a transcript that has left asks for nothing more and sends nothing to the server`() =
        runTest(dispatcher) {
            val screen = open()
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            runCurrent()
            val reads = screen.repository.detailCalls.calls
            screen.vm.onAction(TranscriptAction.AddTask(0))
            screen.vm.onAction(TranscriptAction.Follow(0))
            screen.vm.onAction(TranscriptAction.Undo(1))
            screen.vm.onAction(TranscriptAction.Speaker.OpenMenu("S3"))
            screen.vm.onAction(TranscriptAction.Speaker.Assign("p3"))
            screen.vm.onAction(TranscriptAction.Player.TogglePlay)
            screen.vm.onAction(TranscriptAction.Refresh)
            screen.vm.onAction(TranscriptAction.Retry)
            screen.vm.onAction(TranscriptAction.OpenEvent)
            runCurrent()
            assertEquals(emptyList(), screen.repository.writes)
            assertEquals(reads, screen.repository.detailCalls.calls)
            assertEquals(TranscriptState(), screen.vm.state.value)
            assertEquals(listOf<TranscriptEffect>(TranscriptEffect.Close), screen.effects)
            assertEquals(1, screen.player.log.count { it == "release" })
        }

    @Test fun `a change under way when Transcripts is switched off ends with the screen and says nothing`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val screen = open(
                ScriptedTranscript(write = {
                    gate.await()
                    RepositoryResult.Failure(FailureKind.NOT_FOUND)
                }),
            )
            screen.vm.onAction(TranscriptAction.AddTask(0))
            runCurrent()
            assertTrue(screen.vm.state.value.working)
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            runCurrent()
            gate.complete(Unit)
            runCurrent()
            assertEquals(TranscriptState(), screen.vm.state.value)
            assertEquals(listOf<TranscriptEffect>(TranscriptEffect.Close), screen.effects)
            assertTrue(screen.shown.none { it.writeFailure != null })
        }

    @Test fun `a transcript leaves once however many times Transcripts is reported off`() = runTest(dispatcher) {
        val screen = open()
        switched.switchOff(AppModuleKey.TRANSCRIPTS)
        runCurrent()
        switched.switchOn(AppModuleKey.TRANSCRIPTS)
        runCurrent()
        switched.switchOff(AppModuleKey.TRANSCRIPTS, AppModuleKey.BOOKS)
        runCurrent()
        assertEquals(listOf<TranscriptEffect>(TranscriptEffect.Close), screen.effects)
    }

    @Test fun `a transcript stays while another app module is switched off or none was`() = runTest(dispatcher) {
        val screen = open()
        val loaded = screen.vm.state.value
        switched.switchOff(AppModuleKey.BOOKS, AppModuleKey.MOVIES, AppModuleKey.RECIPES)
        runCurrent()
        switched.switchOn(AppModuleKey.TRANSCRIPTS)
        runCurrent()
        assertEquals(loaded, screen.vm.state.value)
        assertTrue(screen.effects.isEmpty())
        assertFalse(screen.vm.isClosed)
        screen.vm.onAction(TranscriptAction.AddTask(0))
        runCurrent()
        assertEquals(listOf("addTask:0"), screen.repository.writes)
        screen.vm.onAction(TranscriptAction.OpenEvent)
        runCurrent()
        assertEquals(listOf<TranscriptEffect>(TranscriptEffect.OpenEvent("ev-1")), screen.effects)
        assertEquals(0, screen.player.log.count { it == "release" })
    }

    @Test fun `a read still under way when Transcripts is switched off leaves when it answers with the transcript`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val screen = open(
                ScriptedTranscript(
                    details = listOf(
                        {
                            gate.await()
                            RepositoryResult.Content(detail())
                        },
                    ),
                ),
            )
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            runCurrent()
            gate.complete(Unit)
            runCurrent()
            assertEquals(TranscriptState(), screen.vm.state.value)
            assertEquals(listOf<TranscriptEffect>(TranscriptEffect.Close), screen.effects)
            assertTrue(screen.shown.none { it.phase == TranscriptPhase.ERROR || it.segments.isNotEmpty() })
            assertEquals(emptyList(), screen.player.log.filter { it.startsWith("prepare") })
        }

    @Test fun `a read still under way when Transcripts is switched off leaves when it answers not found`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val screen = open(
                ScriptedTranscript(
                    details = listOf(
                        {
                            gate.await()
                            RepositoryResult.Failure(FailureKind.NOT_FOUND)
                        },
                    ),
                ),
            )
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            runCurrent()
            gate.complete(Unit)
            runCurrent()
            assertEquals(TranscriptState(), screen.vm.state.value)
            assertEquals(listOf<TranscriptEffect>(TranscriptEffect.Close), screen.effects)
            assertTrue(screen.shown.none { it.phase == TranscriptPhase.ERROR })
        }

    @Test fun `a transcript opened while Transcripts is already off keeps the failure of its read`() =
        runTest(dispatcher) {
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            val screen = open(
                ScriptedTranscript(details = listOf({ RepositoryResult.Failure(FailureKind.NOT_FOUND) })),
            )
            assertEquals(TranscriptState(TranscriptPhase.ERROR, FailureKind.NOT_FOUND), screen.vm.state.value)
            screen.vm.onAction(TranscriptAction.Retry)
            runCurrent()
            assertEquals(TranscriptState(TranscriptPhase.ERROR, FailureKind.NOT_FOUND), screen.vm.state.value)
            assertTrue(screen.effects.isEmpty())
            assertFalse(screen.vm.isClosed)
        }

    @Test fun `a transcript opened while Transcripts is already off leaves when its read answers with data`() =
        runTest(dispatcher) {
            switched.switchOff(AppModuleKey.TRANSCRIPTS)
            val screen = open(ScriptedTranscript(details = listOf({ RepositoryResult.Content(detail()) })))
            assertEquals(TranscriptState(), screen.vm.state.value)
            assertEquals(listOf<TranscriptEffect>(TranscriptEffect.Close), screen.effects)
            assertTrue(screen.vm.isClosed)
            assertTrue(screen.shown.none { it.phase == TranscriptPhase.ERROR || it.segments.isNotEmpty() })
            assertTrue(screen.shown.none { it.actionItems.isNotEmpty() })
            assertEquals(emptyList(), screen.player.log.filter { it.startsWith("prepare") })
        }

    @Test fun `a refresh that answers not found while no report says Transcripts went off keeps the transcript`() =
        runTest(dispatcher) {
            val screen = open(
                ScriptedTranscript(
                    details = listOf(
                        { RepositoryResult.Content(detail()) },
                        { RepositoryResult.Failure(FailureKind.NOT_FOUND) },
                    ),
                ),
            )
            val loaded = screen.vm.state.value
            screen.vm.onAction(TranscriptAction.Refresh)
            runCurrent()
            assertEquals(2, screen.repository.detailCalls.calls)
            assertEquals(loaded, screen.vm.state.value)
            assertTrue(screen.effects.isEmpty())
        }
}
