package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApprovalStatus
import cz.alldots.app.domain.SempHandoffOutcome
import cz.alldots.app.domain.SempMessage
import cz.alldots.app.domain.SempStepApproval
import cz.alldots.app.domain.SempStepStatus
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val T1 = "2026-10-21T13:24:00.000000Z"
private const val T2 = "2026-10-21T13:24:06.000000Z"
private const val T3 = "2026-10-21T13:25:00.000000Z"

/** How a chat shows the end of the work Semp handed off to a space, and whether its run opens. */
@OptIn(ExperimentalCoroutinesApi::class)
class SempThreadHandoffTest : MainDispatcherTest() {

    private fun thread(
        chats: FakeSempRepository,
        spaces: FakeSempSpaces,
        approvals: FakeSempApprovalRepository = FakeSempApprovalRepository(),
    ) = sempFactory(chats, approvals = approvals, spaces = spaces)
        .threadViewModel(SempThreadStart.EXISTING, "t1", null, null, null)

    private fun TestScope.effectsOf(vm: SempThreadViewModel): List<SempThreadEffect> {
        val list = mutableListOf<SempThreadEffect>()
        backgroundScope.launch { vm.effects.toList(list) }
        return list
    }

    private fun chatWith(vararg messages: SempMessage) =
        FakeSempRepository(messageAnswers = mutableListOf(sempConversationPage(*messages)))

    @Test fun `a hand-off shows how it ended and opens its run in the space`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val vm = thread(
            chatWith(
                sempHandoff("h1", T1, SempHandoffOutcome.Done("**Booked.**"), FAMILY.id),
                sempHandoff("h2", T2, SempHandoffOutcome.Failed("budgetExceeded"), FAMILY.id),
            ),
            spaces = spaces,
        )
        val effects = effectsOf(vm)
        runCurrent()

        val (done, failed) = vm.state.value.entries.map { it.handoff }
        assertEquals(
            SempHandoffCard(SempHandoffState.DONE, FAMILY.id, "Rodina", "Trip", "r-h1", "**Booked.**", null, true),
            done,
        )
        assertEquals(SempHandoffState.FAILED, failed?.state)
        assertEquals("budgetExceeded", failed?.errorCode)
        assertNull(failed?.result)

        vm.onAction(SempThreadAction.Open.HandoffRun("h1"))
        vm.onAction(SempThreadAction.Open.HandoffRun("missing"))
        runCurrent()
        assertEquals(listOf<SempThreadEffect>(SempThreadEffect.OpenRun("r-h1", null, FAMILY.id)), effects)
        assertEquals(1, spaces.reads)
        vm.close()
    }

    @Test fun `the hand-off of a space the person no longer has keeps its text and opens nothing`() =
        runTest(dispatcher) {
            val spaces = FakeSempSpaces(FAMILY)
            val vm = thread(
                chatWith(
                    sempHandoff("h1", T1, SempHandoffOutcome.Done("Booked."), FAMILY.id),
                    sempHandoff("h2", T2, SempHandoffOutcome.Done("Old."), "gone"),
                ),
                spaces = spaces,
            )
            val effects = effectsOf(vm)
            runCurrent()
            assertEquals(listOf(true, false), vm.state.value.entries.map { it.handoff?.canOpenRun })

            spaces.lose(FAMILY.id)
            runCurrent()
            vm.onAction(SempThreadAction.Open.HandoffRun("h1"))
            vm.onAction(SempThreadAction.Open.HandoffRun("h2"))
            runCurrent()

            assertEquals(listOf("Booked.", "Old."), vm.state.value.entries.map { it.handoff?.result })
            assertEquals(listOf(false, false), vm.state.value.entries.map { it.handoff?.canOpenRun })
            assertTrue(effects.isEmpty())
            vm.close()
        }

    @Test fun `a refresh asks again for the spaces and a list that cannot be read leaves the run to open`() =
        runTest(dispatcher) {
            val spaces = FakeSempSpaces()
            spaces.answer = sempFailure(FailureKind.UNAVAILABLE)
            val vm = thread(
                chatWith(sempHandoff("h1", T1, SempHandoffOutcome.Done(null), FAMILY.id)),
                spaces = spaces,
            )
            runCurrent()
            assertEquals(true, vm.state.value.entries.single().handoff?.canOpenRun)

            spaces.answer = RepositoryResult.Content(emptyList())
            vm.onAction(SempThreadAction.Refresh)
            runCurrent()
            assertEquals(false, vm.state.value.entries.single().handoff?.canOpenRun)

            spaces.answer = RepositoryResult.Content(listOf(FAMILY))
            vm.onAction(SempThreadAction.Refresh)
            runCurrent()
            assertEquals(true, vm.state.value.entries.single().handoff?.canOpenRun)
            vm.close()
        }

    @Test fun `a space lost while the spaces are read stays lost`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val gate = CompletableDeferred<Unit>()
        spaces.gate = gate
        val vm = thread(
            chatWith(sempHandoff("h1", T1, SempHandoffOutcome.Done("Booked."), FAMILY.id)),
            spaces = spaces,
        )
        runCurrent()

        spaces.lose(FAMILY.id)
        gate.complete(Unit)
        runCurrent()

        assertEquals(false, vm.state.value.entries.single().handoff?.canOpenRun)
        vm.close()
    }

    @Test fun `a refresh that waits for the spaces does not hold back or undo what happens meanwhile`() =
        runTest(dispatcher) {
            val pending = SempStepApproval("pending", "not_approved", null)
            val steps = listOf(sempStep(SempStepStatus.WAIT, approvalId = "ap1", approval = pending))
            val handoff = sempHandoff("h1", T1, SempHandoffOutcome.Done("Booked."), FAMILY.id)
            val reply = sempReply("a1", "u1", T2, steps = steps)
            val chats = chatWith(handoff, reply)
            val approvals = FakeSempApprovalRepository()
            approvals.decideAnswer = RepositoryResult.Content(sempApproval(status = SempApprovalStatus.REJECTED))
            val spaces = FakeSempSpaces(FAMILY)
            val vm = thread(chats, approvals = approvals, spaces = spaces)
            runCurrent()

            val gate = CompletableDeferred<Unit>()
            spaces.gate = gate
            chats.messageAnswers += sempConversationPage(handoff, reply, sempUser("u2", "New", T3))
            vm.onAction(SempThreadAction.Refresh)
            runCurrent()
            assertEquals(listOf("h1", "a1", "u2"), vm.state.value.entries.map { it.id })
            vm.onAction(SempThreadAction.Decide("ap1", approve = false))
            runCurrent()
            gate.complete(Unit)
            runCurrent()

            assertEquals(listOf("h1", "a1", "u2"), vm.state.value.entries.map { it.id })
            assertEquals(SempDecisionState.REJECTED, vm.state.value.entries[1].approvals.single().decision)
            vm.close()
        }

    @Test fun `the spaces asked for again while they are read are read once more`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val gate = CompletableDeferred<Unit>()
        spaces.gate = gate
        val handoff = sempHandoff("h1", T1, SempHandoffOutcome.Done("Booked."), FAMILY.id)
        val vm = thread(chatWith(handoff), spaces = spaces)
        runCurrent()

        spaces.answer = RepositoryResult.Content(emptyList())
        vm.onAction(SempThreadAction.Refresh)
        runCurrent()
        gate.complete(Unit)
        runCurrent()

        assertEquals(2, spaces.reads)
        assertEquals(false, vm.state.value.entries.single().handoff?.canOpenRun)
        vm.close()
    }

    @Test fun `an older hand-off of a space the person does not have opens nothing`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val chats = FakeSempRepository(
            messageAnswers = mutableListOf(
                sempConversationPage(sempHandoff("h2", T2, SempHandoffOutcome.Done("New."), FAMILY.id), next = "c1"),
                sempConversationPage(sempHandoff("h1", T1, SempHandoffOutcome.Done("Old."), "gone")),
            ),
        )
        val vm = thread(chats, spaces = spaces)
        runCurrent()

        vm.onAction(SempThreadAction.LoadOlder)
        runCurrent()

        assertEquals(listOf(false, true), vm.state.value.entries.map { it.handoff?.canOpenRun })
        vm.close()
    }

    @Test fun `a thread without a hand-off does not ask for the spaces`() = runTest(dispatcher) {
        val spaces = FakeSempSpaces(FAMILY)
        val vm = thread(chatWith(sempUser("u1", "Hi", T1)), spaces = spaces)
        runCurrent()

        assertEquals(0, spaces.reads)
        assertNull(vm.state.value.entries.single().handoff)
        vm.close()
    }
}
