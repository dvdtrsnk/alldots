package cz.alldots.app.presentation

import cz.alldots.app.domain.InboxOutcome
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** The Inbox on a screen that lists its cards, where any of them can be shown and decided. */
@OptIn(ExperimentalCoroutinesApi::class)
class InboxListTest : MainDispatcherTest() {
    @Test fun `a decision that names a card leaves the cards above it`() = runTest(dispatcher) {
        val three = inboxContent(inboxTaskCard("a"), inboxTaskCard("b"), inboxTaskCard("c"))
        val repository = ScriptedInbox(three)
        val vm = inboxFactory(repository).inboxViewModel()
        runCurrent()

        vm.onAction(InboxAction.Decide("b", approve = true))
        runCurrent()
        assertEquals(listOf("a", "c"), vm.state.value.cards.map { it.id })
        vm.onAction(InboxAction.Decide("c", approve = false))
        runCurrent()
        assertEquals(listOf("a"), vm.state.value.cards.map { it.id })
        vm.onAction(InboxAction.Decide("gone", approve = true))
        runCurrent()

        val decisions = repository.calls.filter { "confirm" in it || "reject" in it }
        assertEquals(listOf("confirm b null", "reject c"), decisions)
        assertEquals(1, vm.state.value.handled)
        assertEquals(1, vm.state.value.dropped)
        assertEquals(false, vm.state.value.busy)
        vm.close()
    }

    @Test fun `the card the person looks at asks for its items however deep in the stack it is`() =
        runTest(dispatcher) {
            val cards = listOf("a", "b", "c", "d").map { inboxTaskCard(it) }.toTypedArray()
            val repository = ScriptedInbox(inboxContent(*cards))
            val vm = inboxFactory(repository).inboxViewModel()
            runCurrent()

            vm.onAction(InboxAction.Show("d"))
            runCurrent()
            vm.onAction(InboxAction.Show("d"))
            runCurrent()

            assertEquals(
                listOf("options a project", "options b project", "options d project"),
                repository.calls.filter { "options" in it },
            )
            val project = vm.state.value.cards.last().groups.single().fields.last()
            assertEquals(listOf("Project one"), project.selected.map { it.label })
            vm.close()
        }

    @Test fun `a decided request of Semp cannot be taken back and a card decided after it can`() =
        runTest(dispatcher) {
            val repository = ScriptedInbox(inboxContent(inboxApprovalCard("a"), inboxTaskCard("b")))
            val vm = inboxFactory(repository).inboxViewModel()
            runCurrent()

            vm.onAction(InboxAction.Approve)
            runCurrent()
            assertEquals(1, vm.state.value.handled)
            assertEquals(false, vm.state.value.canUndo)
            vm.onAction(InboxAction.Undo)
            runCurrent()
            assertEquals(null, vm.state.value.problem)

            vm.onAction(InboxAction.Reject)
            runCurrent()
            assertEquals(true, vm.state.value.canUndo)
            vm.onAction(InboxAction.Undo)
            runCurrent()
            val writes = repository.calls.filterNot { it == "stack" || "options" in it }
            assertEquals(listOf("approval a true", "reject b", "reopen b"), writes)
            assertEquals(false, vm.state.value.canUndo)
            vm.close()
        }

    @Test fun `what an approval created is found once the server has it and only for the last decision`() =
        runTest(dispatcher) {
            val repository = ScriptedInbox(inboxContent(inboxTaskCard("a"), inboxTaskCard("b"), inboxTaskCard("c")))
            repository.onConfirm = { _, _ -> RepositoryResult.Content(null) }
            val gate = CompletableDeferred<Unit>()
            repository.onOutcome = {
                gate.await()
                RepositoryResult.Content(InboxOutcome("Task", "tasks", "item-$it"))
            }
            val vm = inboxFactory(repository).inboxViewModel()
            runCurrent()

            vm.onAction(InboxAction.Decide("a", approve = true))
            runCurrent()
            vm.onAction(InboxAction.FindResult("a"))
            runCurrent()
            assertEquals(null, vm.state.value.result)
            vm.onAction(InboxAction.Decide("b", approve = true))
            runCurrent()
            vm.onAction(InboxAction.FindResult("b"))
            gate.complete(Unit)
            runCurrent()
            assertEquals(InboxResultState("Task", "tasks", "item-b", null, null), vm.state.value.result)

            vm.onAction(InboxAction.Decide("c", approve = false))
            runCurrent()
            vm.onAction(InboxAction.FindResult("c"))
            runCurrent()
            assertEquals(setOf("outcome a", "outcome b"), repository.calls.filter { "outcome" in it }.toSet())
            vm.close()
        }
}
