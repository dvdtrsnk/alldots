package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDrift
import cz.alldots.app.domain.SempDriftFinding
import cz.alldots.app.domain.SempDriftKind
import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempGuidanceDocument
import cz.alldots.app.domain.SempGuidanceSave
import cz.alldots.app.domain.SempProposedGuidance
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val OWN = SempGuidance("Help", "- read", "", "Czech")
private val TAKEN = SempGuidance("Plan", "- write", "- delete", "English")
private val PROPOSED = SempProposedGuidance("# Plan", 2, "Eva")

private fun document(guidance: SempGuidance, version: String, proposed: SempProposedGuidance? = PROPOSED) =
    RepositoryResult.Content(SempGuidanceDocument(guidance, version, proposed))

@OptIn(ExperimentalCoroutinesApi::class)
class SempProposedGuidanceTest : MainDispatcherTest() {
    private val fake = FakeSempProjectAgentRepository().apply { guidanceAnswer = document(OWN, "v1") }

    private fun TestScope.page(space: SempSpaceFixture? = null): SempProjectAgentViewModel {
        val vm = sempAgentFactory(fake, space = space?.space).projectAgentViewModel("p1")
        runCurrent()
        return vm
    }

    private fun SempProjectAgentViewModel.purpose() = state.value.sections.text(SempSection.PURPOSE)

    @Test fun `accepting shows the new parts and no proposal`() = runTest(dispatcher) {
        val vm = page()
        assertEquals(SempProposedText("# Plan", "Eva"), vm.state.value.proposed)
        fake.proposalAnswer = document(TAKEN, "v2", proposed = null)

        vm.onAction(SempProjectAgentAction.AcceptProposal)
        runCurrent()

        assertEquals(listOf(true), fake.proposalAnswers)
        assertEquals("Plan", vm.purpose())
        assertNull(vm.state.value.proposed)
        assertFalse(vm.state.value.answeringProposal)
        vm.close()
    }

    @Test fun `discarding keeps the parts and shows no proposal`() = runTest(dispatcher) {
        val vm = page()
        fake.proposalAnswer = document(OWN, "v1", proposed = null)

        vm.onAction(SempProjectAgentAction.DiscardProposal)
        runCurrent()

        assertEquals(listOf(false), fake.proposalAnswers)
        assertEquals("Help", vm.purpose())
        assertNull(vm.state.value.proposed)
        vm.close()
    }

    @Test fun `neither is taken while a write runs or typed text waits`() = runTest(dispatcher) {
        val vm = page()
        val held = CompletableDeferred<RepositoryResult<SempGuidanceSave>>()
        fake.heldSaves.add(held)
        vm.leave(SempSection.PURPOSE, "Typed")
        runCurrent()

        vm.onAction(SempProjectAgentAction.AcceptProposal)
        runCurrent()
        held.complete(RepositoryResult.Failure(FailureKind.UNAVAILABLE))
        runCurrent()
        vm.onAction(SempProjectAgentAction.DiscardProposal)
        runCurrent()

        assertTrue(vm.state.value.hasUnsavedInstructions)
        assertEquals(emptyList(), fake.proposalAnswers)
        vm.close()
    }

    @Test fun `a second answer is not taken while the first one runs`() = runTest(dispatcher) {
        val vm = page()
        fake.proposalGate = CompletableDeferred()

        vm.onAction(SempProjectAgentAction.AcceptProposal)
        runCurrent()
        assertTrue(vm.state.value.answeringProposal)
        vm.onAction(SempProjectAgentAction.DiscardProposal)
        runCurrent()

        assertEquals(listOf(true), fake.proposalAnswers)
        vm.close()
    }

    @Test fun `text typed while the answer runs is saved after it over the version it was written over`() =
        runTest(dispatcher) {
            for (accept in listOf(true, false)) {
                val fake = FakeSempProjectAgentRepository().apply { guidanceAnswer = document(OWN, "v1") }
                val vm = sempAgentFactory(fake).projectAgentViewModel("p1")
                runCurrent()
                val gate = CompletableDeferred<Unit>()
                fake.proposalGate = gate
                val after = if (accept) document(TAKEN, "v2", proposed = null) else document(OWN, "v1", proposed = null)
                fake.proposalAnswer = after
                fake.saveAnswer = RepositoryResult.Content(
                    SempGuidanceSave.Saved(SempGuidanceDocument(OWN.copy(purpose = "Typed"), "v3")),
                )

                vm.onAction(
                    if (accept) SempProjectAgentAction.AcceptProposal else SempProjectAgentAction.DiscardProposal,
                )
                runCurrent()
                vm.leave(SempSection.PURPOSE, "Typed")
                runCurrent()
                gate.complete(Unit)
                runCurrent()

                assertEquals(listOf<String?>("v1"), fake.saves.map { it.second })
                assertEquals("Typed", vm.purpose())
                assertFalse(vm.state.value.hasUnsavedInstructions)
                vm.close()
            }
        }

    @Test fun `a failure keeps the proposal and says so`() = runTest(dispatcher) {
        val vm = page()
        fake.proposalAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

        vm.onAction(SempProjectAgentAction.AcceptProposal)
        runCurrent()

        assertNotNull(vm.state.value.proposed)
        assertTrue(vm.state.value.changeFailed)
        assertEquals("Help", vm.purpose())
        vm.close()
    }

    @Test fun `a failed answer to the finding does not say saved while a proposal is shown`() = runTest(dispatcher) {
        val finding = SempDriftFinding("f1", SempDriftKind.BEHAVIOR, "Creates tasks", false, "Create tasks", null)
        fake.driftAnswer = RepositoryResult.Content(SempDrift("v1", listOf(finding)))
        fake.resolveAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = page()

        vm.onAction(SempProjectAgentAction.ResolveDrift(SempDriftAnswer.ALLOW))
        runCurrent()

        assertEquals(SempSaveState.IDLE, vm.state.value.saveState)
        assertTrue(vm.state.value.changeFailed)
        assertNotNull(vm.state.value.proposed)
        vm.close()
    }

    @Test fun `an own save reads the proposal again`() = runTest(dispatcher) {
        val vm = page()
        fake.saveAnswer = RepositoryResult.Content(
            SempGuidanceSave.Saved(SempGuidanceDocument(OWN.copy(purpose = "Typed"), "v2")),
        )
        fake.guidanceAnswer = document(OWN.copy(purpose = "Typed"), "v2", proposed = null)

        vm.leave(SempSection.PURPOSE, "Typed")
        runCurrent()

        assertNull(vm.state.value.proposed)
        assertEquals("Typed", vm.purpose())
        vm.close()
    }

    @Test fun `an own save keeps showing the proposal that still waits`() = runTest(dispatcher) {
        val vm = page()
        fake.guidanceAnswer = document(OWN.copy(purpose = "Typed"), "v2")

        vm.leave(SempSection.PURPOSE, "Typed")
        runCurrent()

        assertEquals(SempProposedText("# Plan", "Eva"), vm.state.value.proposed)
        vm.close()
    }

    @Test fun `a page in a shared project shows no proposal whatever the role`() = runTest(dispatcher) {
        for (role in listOf(SpaceRole.OWNER, SpaceRole.VIEWER)) {
            val vm = page(SempSpaceFixture(role))

            assertNull(vm.state.value.proposed)
            vm.onAction(SempProjectAgentAction.AcceptProposal)
            runCurrent()
            assertEquals(emptyList(), fake.proposalAnswers)
            vm.close()
        }
    }
}
