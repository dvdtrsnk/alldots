package cz.alldots.app.presentation

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalCoroutinesApi::class)
class TranscriptBringCloseTest : MainDispatcherTest() {
    @Test fun `closing a transcript during bring finishes assignment without refreshing`() = runTest(dispatcher) {
        val fixture = BringFixture()
        val gate = CompletableDeferred<Unit>()
        fixture.copies.beforeAnswer = { if (it.startsWith("bring:")) gate.await() }
        val transcript = ScriptedTranscript()
        val vm = TranscriptViewModel(
            "tr-1", transcript, LoggedPlayer(), access = fixture.access, choices = fixture.choices(),
        )
        runCurrent()
        val speaker = vm.state.value.segments.first().speaker
        vm.onAction(TranscriptAction.Speaker.OpenMenu(speaker))
        runCurrent()
        vm.onAction(TranscriptAction.Speaker.Assign("p-own"))
        runCurrent()
        vm.onAction(TranscriptAction.ConfirmBring)
        runCurrent()
        vm.close()
        val closed = vm.state.value
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("assign:$speaker:copy"), transcript.writes)
        assertEquals(closed, vm.state.value)
    }
}
