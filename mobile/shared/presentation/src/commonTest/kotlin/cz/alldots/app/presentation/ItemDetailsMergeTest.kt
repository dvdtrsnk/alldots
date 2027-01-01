package cz.alldots.app.presentation

import cz.alldots.app.core.EventMergeRefusal
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.EventMergeOutcome
import cz.alldots.app.domain.EventMergeProposal
import cz.alldots.app.domain.EventMergeRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.SharedEvent
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private val DENTIST = EventMergeProposal("m1", "s1", "Rodina", "e-s1", "Zubař")
private val TRAINING = EventMergeProposal("m2", "s2", "Klub", "e-s2", "Zubař")

private val SHOWN_DENTIST = ItemMergeProposal("m1", "Rodina", "Zubař")
private val SHOWN_TRAINING = ItemMergeProposal("m2", "Klub", "Zubař")

/** Records the requests of [EventMergeRepository]; [onList], [onAccept] and [onDismiss] answer them. */
private class FakeEventMerges : EventMergeRepository {
    var onList: suspend () -> RepositoryResult<List<EventMergeProposal>> = {
        RepositoryResult.Content(listOf(DENTIST, TRAINING))
    }
    var onAccept: suspend () -> RepositoryResult<EventMergeOutcome> = {
        RepositoryResult.Content(EventMergeOutcome.Merged(SharedEvent("s1", "e-s1")))
    }
    var onDismiss: suspend () -> RepositoryResult<Unit> = { RepositoryResult.Content(Unit) }
    val listed = mutableListOf<String>()
    val accepted = mutableListOf<String>()
    val dismissed = mutableListOf<String>()

    override suspend fun proposals(eventId: String): RepositoryResult<List<EventMergeProposal>> {
        heldBack()?.let { return it }
        listed += eventId
        return onList()
    }

    override suspend fun accept(proposalId: String): RepositoryResult<EventMergeOutcome> {
        heldBack()?.let { return it }
        accepted += proposalId
        return onAccept()
    }

    override suspend fun dismiss(proposalId: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        dismissed += proposalId
        return onDismiss()
    }
}

/** The merge proposals of the Podrobnosti sheet of a personal event. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsMergeTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val merges = FakeEventMerges()
    private val event = aTask("e1").copy(kind = ItemKind.EVENT)

    private fun TestScope.open(item: WorkItem = event, inSpace: Boolean = false): ItemDetailsViewModel {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
        val factory = if (inSpace) {
            fake.factory(accessAs(SpaceRole.EDITOR), directoryOf(), merges = merges)
        } else {
            fake.factory(merges = merges)
        }
        return factory.itemDetailsViewModel(item.kind, item.id).also { runCurrent() }
    }

    private fun TestScope.effectsOf(vm: ItemDetailsViewModel): List<ItemDetailsEffect> {
        val received = mutableListOf<ItemDetailsEffect>()
        backgroundScope.launch { vm.effects.collect { received += it } }
        runCurrent()
        return received
    }

    @Test fun `a personal event shows its open proposals by space and event name`() = runTest(dispatcher) {
        val vm = open()

        assertEquals(listOf("e1"), merges.listed)
        assertEquals(listOf(SHOWN_DENTIST, SHOWN_TRAINING), vm.state.value.mergeProposals)
        vm.close()
    }

    @Test fun `an occurrence of a repeating event shows the proposals of its series`() = runTest(dispatcher) {
        val vm = open(event.copy(series = SeriesPlace("series-1", "2026-10-02")))

        assertEquals(listOf("series-1"), merges.listed)
        vm.close()
    }

    @Test fun `a task and an event of a space read no proposals`() = runTest(dispatcher) {
        val cases = listOf("a task" to (aTask("t1") to false), "an event of a space" to (event to true))
        for ((name, case) in cases) {
            val (item, inSpace) = case
            val vm = open(item, inSpace)

            assertTrue(vm.state.value.mergeProposals.isEmpty(), name)
            assertTrue(merges.listed.isEmpty(), name)
            vm.close()
        }
    }

    @Test fun `proposals that cannot be read keep what the sheet shows`() = runTest(dispatcher) {
        val vm = open()
        val before = vm.state.value

        merges.onList = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        fake.serverChanges.emit(Unit)
        runCurrent()

        assertEquals(before, vm.state.value)
        assertEquals(2, merges.listed.size)
        vm.close()
    }

    @Test fun `accepting announces the change and sends the person to the space event`() = runTest(dispatcher) {
        val vm = open()
        val received = effectsOf(vm)
        val announced = mutableListOf<Unit>()
        backgroundScope.launch { fake.changes.events.collect { announced += it } }
        runCurrent()

        vm.onAction(ItemDetailsAction.AcceptMerge("m1"))
        assertTrue(vm.state.value.merging)
        runCurrent()

        assertEquals(listOf("m1"), merges.accepted)
        assertEquals(listOf<ItemDetailsEffect>(ItemDetailsEffect.SharedToSpace("s1", "e-s1")), received)
        assertEquals(1, announced.size)
        assertEquals(listOf(SHOWN_TRAINING), vm.state.value.mergeProposals)
        assertTrue(vm.state.value.merging)
        vm.close()
    }

    @Test fun `each refusal says why and keeps the proposal`() = runTest(dispatcher) {
        for (refusal in EventMergeRefusal.entries) {
            merges.onAccept = { RepositoryResult.Content(EventMergeOutcome.Refused(refusal)) }
            val vm = open()
            val received = effectsOf(vm)
            val before = vm.state.value

            vm.onAction(ItemDetailsAction.AcceptMerge("m1"))
            runCurrent()

            assertEquals(before.copy(mergeRefusal = refusal), vm.state.value, "$refusal")
            assertTrue(received.isEmpty(), "$refusal")

            vm.onAction(ItemDetailsAction.DismissMergeRefusal)
            assertEquals(before, vm.state.value, "$refusal")
            vm.close()
        }
    }

    @Test fun `a proposal that is not open any more is removed and nothing else changes`() = runTest(dispatcher) {
        merges.onAccept = { RepositoryResult.Content(EventMergeOutcome.Gone) }
        val vm = open()
        val received = effectsOf(vm)
        val before = vm.state.value

        vm.onAction(ItemDetailsAction.AcceptMerge("m1"))
        runCurrent()

        assertEquals(before.copy(mergeProposals = listOf(SHOWN_TRAINING)), vm.state.value)
        assertTrue(received.isEmpty())
        vm.close()
    }

    @Test fun `dismissing removes the proposal`() = runTest(dispatcher) {
        val vm = open()
        val before = vm.state.value

        vm.onAction(ItemDetailsAction.DismissMerge("m1"))
        runCurrent()

        assertEquals(listOf("m1"), merges.dismissed)
        assertEquals(before.copy(mergeProposals = listOf(SHOWN_TRAINING)), vm.state.value)
        vm.close()
    }

    @Test fun `a read started before a proposal is decided does not bring it back`() = runTest(dispatcher) {
        val decisions = listOf(ItemDetailsAction.DismissMerge("m1"), ItemDetailsAction.AcceptMerge("m1"))
        for (decision in decisions) {
            val late = CompletableDeferred<Unit>()
            merges.onList = { RepositoryResult.Content(listOf(DENTIST, TRAINING)) }
            val vm = open()
            merges.onList = {
                late.await()
                RepositoryResult.Content(listOf(DENTIST, TRAINING))
            }
            fake.serverChanges.emit(Unit)
            runCurrent()

            vm.onAction(decision)
            runCurrent()
            late.complete(Unit)
            runCurrent()

            assertEquals(listOf(SHOWN_TRAINING), vm.state.value.mergeProposals, "$decision")
            vm.close()
        }
    }

    @Test fun `a failed request shows a notice and keeps the proposal`() = runTest(dispatcher) {
        merges.onAccept = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        merges.onDismiss = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        for (action in listOf(ItemDetailsAction.AcceptMerge("m1"), ItemDetailsAction.DismissMerge("m1"))) {
            val vm = open()
            val before = vm.state.value

            vm.onAction(action)
            runCurrent()

            assertEquals(before.copy(notice = Failed(FailureKind.UNAVAILABLE)), vm.state.value, "$action")
            vm.close()
        }
    }

    @Test fun `a second accept or a dismissal while an accept runs sends nothing`() = runTest(dispatcher) {
        val vm = open()

        vm.onAction(ItemDetailsAction.AcceptMerge("m1"))
        vm.onAction(ItemDetailsAction.AcceptMerge("m2"))
        vm.onAction(ItemDetailsAction.DismissMerge("m1"))
        runCurrent()

        assertEquals(listOf("m1"), merges.accepted)
        assertTrue(merges.dismissed.isEmpty())
        vm.close()
    }

    @Test fun `the event the merge removes does not close the sheet as a deleted one`() = runTest(dispatcher) {
        val vm = open()
        val received = effectsOf(vm)
        val answer = CompletableDeferred<Unit>()
        merges.onAccept = {
            answer.await()
            RepositoryResult.Content(EventMergeOutcome.Merged(SharedEvent("s1", "e-s1")))
        }

        vm.onAction(ItemDetailsAction.AcceptMerge("m1"))
        runCurrent()
        fake.onLoad = { _, _ -> RepositoryResult.Failure(FailureKind.NOT_FOUND) }
        fake.serverChanges.emit(Unit)
        runCurrent()
        answer.complete(Unit)
        runCurrent()

        assertEquals(listOf<ItemDetailsEffect>(ItemDetailsEffect.SharedToSpace("s1", "e-s1")), received)
        vm.close()
    }

    @Test fun `a merge accepted while an edit runs goes out after it and not after one that failed`() =
        runTest(dispatcher) {
            val outcomes = listOf<Pair<(WorkItem) -> RepositoryResult<WorkItem>, List<String>>>(
                { item: WorkItem -> RepositoryResult.Content(item) } to listOf("m1"),
                { _: WorkItem -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) } to emptyList(),
            )
            outcomes.forEach { (outcome, accepted) ->
                merges.accepted.clear()
                val gate = CompletableDeferred<Unit>()
                fake.onUpdate = { item, _ ->
                    gate.await()
                    outcome(item)
                }
                val vm = open()
                vm.onAction(ItemDetailsAction.SetDescription("Agenda"))
                runCurrent()

                vm.onAction(ItemDetailsAction.AcceptMerge("m1"))
                assertTrue(vm.state.value.merging)
                runCurrent()
                assertTrue(vm.state.value.merging)
                assertTrue(merges.accepted.isEmpty())

                gate.complete(Unit)
                runCurrent()
                assertEquals(accepted, merges.accepted)
                if (accepted.isEmpty()) {
                    assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice?.kind)
                    assertFalse(vm.state.value.merging)
                    assertEquals(listOf(SHOWN_DENTIST, SHOWN_TRAINING), vm.state.value.mergeProposals)
                }
                vm.close()
            }
        }

    @Test fun `a change asked for while an accepted merge runs is not made and says so`() = runTest(dispatcher) {
        val actions = listOf(
            ItemDetailsAction.SetTitle("Moved"),
            ItemDetailsAction.SetDescription("Agenda"),
            ItemDetailsAction.Delete,
            ItemDetailsAction.DeleteFollowing,
        )
        actions.forEach { action ->
            val answer = CompletableDeferred<Unit>()
            merges.onAccept = {
                answer.await()
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            val vm = open()
            vm.onAction(ItemDetailsAction.AcceptMerge("m1"))
            runCurrent()
            val merging = vm.state.value

            vm.onAction(action)
            runCurrent()
            assertEquals(merging.copy(notice = Failed(FailureKind.REJECTED)), vm.state.value, "$action")

            answer.complete(Unit)
            runCurrent()
            assertTrue(fake.updates.isEmpty(), "$action")
            assertTrue(fake.deleted.isEmpty() && fake.deletedFollowing.isEmpty(), "$action")
            vm.close()
        }
    }

    @Test fun `a change can be made again once the merge did not happen`() = runTest(dispatcher) {
        merges.onAccept = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = open()
        vm.onAction(ItemDetailsAction.AcceptMerge("m1"))
        runCurrent()

        vm.onAction(ItemDetailsAction.SetTitle("Moved"))
        runCurrent()

        assertEquals(1, fake.updates.size)
        assertEquals("Moved", vm.state.value.title)
        vm.close()
    }

    @Test fun `a question open when a merge is accepted ends without a change`() = runTest(dispatcher) {
        val answer = CompletableDeferred<Unit>()
        merges.onAccept = {
            answer.await()
            RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        }
        val vm = open(event.copy(id = "e1@2026-10-02", series = SeriesPlace("e1", "2026-10-02")))
        val title = vm.state.value.title
        vm.onAction(ItemDetailsAction.SetTitle("Moved"))
        assertTrue(vm.state.value.askingScope)
        vm.onAction(ItemDetailsAction.AcceptMerge("m1"))
        runCurrent()

        vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
        answer.complete(Unit)
        runCurrent()

        assertFalse(vm.state.value.askingScope)
        assertEquals(title, vm.state.value.title)
        assertTrue(fake.updates.isEmpty() && fake.updatesFollowing.isEmpty())
        vm.close()
    }

    @Test fun `a merge accepted while a split of the series runs goes out after it`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        fake.onUpdateFollowing = { item, _ ->
            gate.await()
            RepositoryResult.Content(item)
        }
        val vm = open(event.copy(id = "e1@2026-10-02", series = SeriesPlace("e1", "2026-10-02")))
        vm.onAction(ItemDetailsAction.SetTitle("Moved"))
        vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
        runCurrent()
        vm.onAction(ItemDetailsAction.AcceptMerge("m1"))
        runCurrent()
        assertTrue(merges.accepted.isEmpty())

        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("m1"), merges.accepted)
        vm.close()
    }
}
