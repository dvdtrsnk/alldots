package cz.alldots.app.presentation

import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDrift
import cz.alldots.app.domain.SempDriftFinding
import cz.alldots.app.domain.SempDriftKind
import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempGuidanceDocument
import cz.alldots.app.domain.SempGuidanceSave
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val finding = SempDriftFinding("f1", SempDriftKind.BEHAVIOR, "Creates tasks", false, "Create tasks", null)

/** What the page of an agent tells of the instructions the server does not have. */
@OptIn(ExperimentalCoroutinesApi::class)
class SempWaitingInstructionsTest : MainDispatcherTest() {

    @Test fun `what could not be saved is told until it is and also while the page loads again`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            val vm = sempAgentFactory(fake).projectAgentViewModel("p1")
            runCurrent()
            assertFalse(vm.state.value.hasUnsavedInstructions)

            vm.leave(SempSection.PURPOSE, "Saved")
            assertTrue(vm.state.value.hasUnsavedInstructions)
            runCurrent()
            assertFalse(vm.state.value.hasUnsavedInstructions)

            fake.saveAnswer = sempFailure()
            vm.leave(SempSection.GENERAL, "Unsaved")
            runCurrent()
            vm.onAction(SempProjectAgentAction.Retry)
            assertEquals(SempAgentPhase.LOADING, vm.state.value.phase)
            assertTrue(vm.state.value.hasUnsavedInstructions)
            runCurrent()
            assertTrue(vm.state.value.hasUnsavedInstructions)
            assertEquals(SempSections("Saved", "- read", "", "Unsaved"), vm.state.value.sections)

            fake.saveAnswer = null
            vm.onAction(SempProjectAgentAction.RetrySave)
            runCurrent()
            assertFalse(vm.state.value.hasUnsavedInstructions)
            vm.close()
        }

    @Test fun `parts that gave way are told until they are written again`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        val vm = sempAgentFactory(fake).projectAgentViewModel("p1")
        runCurrent()
        val newer = SempGuidanceDocument(SempGuidance("Theirs", "- read", "", "Same"), "v7")
        val met = CompletableDeferred<RepositoryResult<SempGuidanceSave>>()
        fake.heldSaves += met
        // One part gives way in the answer of a save, one that says the same by then does not.
        vm.leave(SempSection.PURPOSE, "Mine")
        vm.leave(SempSection.GENERAL, "Same")
        runCurrent()
        met.complete(RepositoryResult.Content(SempGuidanceSave.Conflict(newer)))
        runCurrent()
        assertEquals(mapOf(SempSection.PURPOSE to "Mine"), vm.state.value.refusedInstructions)
        assertFalse(vm.state.value.hasUnsavedInstructions)

        // Typed on over the older text, the part gives way once more, with the newer words of the person.
        vm.leave(SempSection.PURPOSE, "Mine too", from = "Mine")
        assertEquals(mapOf(SempSection.PURPOSE to "Mine too"), vm.state.value.refusedInstructions)
        vm.leave(SempSection.ALLOWED, "- write")
        runCurrent()
        assertEquals(mapOf(SempSection.PURPOSE to "Mine too"), vm.state.value.refusedInstructions)
        assertEquals(SempSaveState.SAVED, vm.state.value.saveState)

        val saves = fake.saves.size
        vm.leave(SempSection.PURPOSE, "Theirs", from = "Theirs")
        runCurrent()
        assertEquals(emptyMap(), vm.state.value.refusedInstructions)
        assertEquals(saves, fake.saves.size)

        vm.leave(SempSection.PURPOSE, "Other", from = "Mine")
        assertEquals(1, vm.state.value.refusedInstructions.size)
        vm.leave(SempSection.PURPOSE, "Other", from = "Theirs")
        runCurrent()
        assertEquals(emptyMap(), vm.state.value.refusedInstructions)
        assertEquals("Other", fake.saves.last().first.purpose)
        vm.close()
    }

    @Test fun `a part that gave way to the line of an answer is kept beside it`() = runTest(dispatcher) {
        val fake = FakeSempProjectAgentRepository()
        fake.driftAnswer = RepositoryResult.Content(SempDrift("v1", listOf(finding)))
        fake.resolveGate = CompletableDeferred()
        val vm = sempAgentFactory(fake).projectAgentViewModel("p1")
        runCurrent()
        vm.onAction(SempProjectAgentAction.ResolveDrift(SempDriftAnswer.ALLOW))
        runCurrent()
        vm.leave(SempSection.ALLOWED, "- read\n- mine")

        fake.resolveGate?.complete(Unit)
        runCurrent()

        assertEquals("- read\n- tasks", vm.state.value.sections.allowed)
        assertEquals(mapOf(SempSection.ALLOWED to "- read\n- mine"), vm.state.value.refusedInstructions)
        vm.close()
    }

    @Test fun `a page that loads again shows no finding also when an answer to it fails meanwhile`() =
        runTest(dispatcher) {
            val fake = FakeSempProjectAgentRepository()
            fake.driftAnswer = RepositoryResult.Content(SempDrift("v1", listOf(finding)))
            fake.resolveAnswer = sempFailure()
            val vm = sempAgentFactory(fake).projectAgentViewModel("p1")
            runCurrent()
            assertTrue(vm.state.value.canAnswerFinding)

            val rest = CompletableDeferred<Unit>()
            fake.beforeTasks = { rest.await() }
            fake.resolveGate = CompletableDeferred()
            vm.onAction(SempProjectAgentAction.ResolveDrift(SempDriftAnswer.ALLOW))
            runCurrent()
            vm.onAction(SempProjectAgentAction.Retry)
            assertEquals(SempAgentPhase.LOADING, vm.state.value.phase)
            assertNull(vm.state.value.finding)

            fake.resolveGate?.complete(Unit)
            runCurrent()
            assertEquals(SempAgentPhase.LOADING, vm.state.value.phase)
            assertTrue(vm.state.value.changeFailed)
            assertNull(vm.state.value.finding)
            assertFalse(vm.state.value.canAnswerFinding)

            rest.complete(Unit)
            runCurrent()
            assertEquals("f1", vm.state.value.finding?.id)
            assertTrue(vm.state.value.canAnswerFinding)
            vm.close()
        }
}
