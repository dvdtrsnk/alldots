package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxControl
import cz.alldots.app.domain.InboxField
import cz.alldots.app.domain.InboxGroup
import cz.alldots.app.domain.InboxOutcome
import cz.alldots.app.domain.InboxSpaceConfirmation
import cz.alldots.app.domain.InboxSpaceReopening
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlin.coroutines.CoroutineContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * A main dispatcher that, as `Dispatchers.Main.immediate` does on a device, resumes a coroutine at once inside the call
 * that wakes it when that call already runs on it. [queue] runs everything else.
 */
private class ImmediateMain(private val queue: CoroutineDispatcher) : CoroutineDispatcher() {
    private var running = false

    override fun isDispatchNeeded(context: CoroutineContext) = !running

    override fun dispatch(context: CoroutineContext, block: Runnable) = queue.dispatch(
        context,
        Runnable {
            running = true
            try {
                block.run()
            } finally {
                running = false
            }
        },
    )
}

/** The confirmation of an Inbox card into a project of a space, its lost answer and its undo. */
@OptIn(ExperimentalCoroutinesApi::class)
class InboxSpaceConfirmationTest : InboxSpaceFixture() {
    @Test fun `a card without a choice is confirmed as before`() = runTest(dispatcher) {
        val inbox = ScriptedInbox(stackOf(card(), card("b")))
        val vm = viewModel(inbox)

        approve(vm)

        assertEquals(listOf("confirm a null"), inbox.calls.filter { "confirm" in it })
        assertTrue(decisions.calls.isEmpty())
        assertEquals(InboxResultState("Task", "tasks", "item-1", null, null), vm.state.value.result)
        vm.close()
    }

    @Test fun `a confirmation into a space keeps the busy card until the server answers`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val confirm = decisions.onConfirm
        decisions.onConfirm = {
            gate.await()
            confirm()
        }
        val inbox = ScriptedInbox(stackOf(card(), card("b")), stackOf(card("b")))
        val vm = headedForGarden(inbox)

        approve(vm)
        assertTrue(vm.state.value.busy)
        assertTrue(vm.top().confirming)
        val shown = vm.top()
        listOf(
            InboxAction.SetText("a", "name", "Other"),
            InboxAction.SetFlag("a", "allDay", true),
            InboxAction.SetDate("a", "date", "2026-10-17"),
            InboxAction.SetTime("a", "date", "09:00"),
            InboxAction.Pick("a", "project", "p1"),
            InboxAction.OpenPicker("a", "project"),
            InboxAction.Reset("a"),
            InboxAction.Recompute("a"),
            InboxAction.Approve,
            InboxAction.Reject,
            InboxAction.Undo,
        ).forEach(vm::onAction)
        changes.emit(Unit)
        runCurrent()
        assertEquals(listOf("a", "b"), vm.ids(), "The server lists the card no more, but it has not answered yet")
        assertEquals(shown, vm.top())
        assertNull(vm.state.value.result)
        assertEquals(0, vm.state.value.handled)

        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("b"), vm.ids())
        assertFalse(vm.state.value.busy)
        assertEquals(1, vm.state.value.handled)
        assertEquals(InboxResultState("Task", "tasks", "item-9", "s1", "Rodina"), vm.state.value.result)
        assertEquals(listOf(CONFIRM_A), decisions.calls)
        assertEquals(Tenant.Space("s1"), tenants.of("item-9"))
        assertEquals(setOf("stack", "options"), inbox.calls.map { it.substringBefore(' ') }.toSet())
        vm.close()
    }

    @Test fun `a confirmation into a space closes the picker of its card alone`() = runTest(dispatcher) {
        decisions.onConfirm = { neverAnswers<InboxSpaceConfirmation>()() }
        for ((opened, left) in listOf("a" to null, "b" to "b")) {
            val vm = headedForGarden(ScriptedInbox(stackOf(card(), card("b"))))
            vm.onAction(InboxAction.OpenPicker(opened, "project"))

            approve(vm)

            assertEquals(left, vm.state.value.picker?.cardId)
            vm.close()
        }
    }

    @Test fun `a named card goes to its own destination and leaves the card above it`() = runTest(dispatcher) {
        val inbox = ScriptedInbox(stackOf(card(), card("b")))
        val vm = viewModel(inbox)
        chooseGarden(vm, "b")

        vm.onAction(InboxAction.Decide("b", approve = true))
        runCurrent()

        assertEquals(listOf("confirm b v0 s1/g1"), decisions.calls)
        assertEquals(listOf("a"), vm.ids())
        assertEquals(InboxResultState("Task", "tasks", "item-9", "s1", "Rodina"), vm.state.value.result)
        assertTrue(inbox.calls.none { "confirm" in it })
        vm.close()
    }

    @Test fun `an item found in a space after a personal approval opens there and is taken back there`() =
        runTest(dispatcher) {
            val inbox = ScriptedInbox(stackOf(card()))
            inbox.onConfirm = { _, _ -> RepositoryResult.Content(null) }
            inbox.onOutcome = { RepositoryResult.Content(InboxOutcome("Task", "tasks", "item-9", "s1")) }
            val vm = viewModel(inbox)
            approve(vm)

            vm.onAction(InboxAction.FindResult("a"))
            runCurrent()
            assertEquals(InboxResultState("Task", "tasks", "item-9", "s1", "Rodina"), vm.state.value.result)
            vm.onAction(InboxAction.Undo)
            runCurrent()

            assertEquals(listOf("reopen a"), decisions.calls)
            assertTrue(inbox.calls.none { "reopen" in it })
            vm.close()
        }

    @Test fun `an item found in a space late is taken back there though another card was decided since`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val inbox = ScriptedInbox(stackOf(card(), card("b")), stackOf(card()))
            inbox.onOutcome = {
                gate.await()
                RepositoryResult.Content(InboxOutcome("Task", "tasks", "item-9", "s1"))
            }
            val vm = viewModel(inbox)
            approve(vm)
            vm.onAction(InboxAction.FindResult("a"))
            runCurrent()
            vm.onAction(InboxAction.Reject)
            runCurrent()

            gate.complete(Unit)
            runCurrent()
            assertNull(vm.state.value.result)
            repeat(2) {
                vm.onAction(InboxAction.Undo)
                runCurrent()
            }

            assertEquals(listOf("reopen a"), decisions.calls)
            assertEquals(listOf("reopen b"), inbox.calls.filter { "reopen" in it })
            assertEquals(0, vm.state.value.handled)
            assertFalse(vm.state.value.canUndo)
            vm.close()
        }

    @Test fun `a named card that waits for the server keeps its place in the list`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val confirm = decisions.onConfirm
        decisions.onConfirm = {
            gate.await()
            confirm()
        }
        val cards = listOf("a", "b", "c").map { card(it) }
        val all = stackOf(*cards.toTypedArray())
        val vm = viewModel(ScriptedInbox(all, all, stackOf(cards[0], cards[2])))
        chooseGarden(vm, "b")
        vm.onAction(InboxAction.Decide("b", approve = true))
        runCurrent()

        repeat(2) {
            changes.emit(Unit)
            runCurrent()
            assertEquals(listOf("a", "b", "c"), vm.ids())
        }
        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf("a", "c"), vm.ids())
        vm.close()
    }

    @Test fun `the notice opens the item in its space`() = runTest(dispatcher) {
        val vm = headedForGarden(ScriptedInbox(stackOf(card())))
        val seen = mutableListOf<InboxEffect>()
        backgroundScope.launch { vm.effects.collect { seen += it } }
        approve(vm)

        vm.onAction(InboxAction.OpenResult)
        runCurrent()

        assertEquals(listOf<InboxEffect>(InboxEffect.OpenItem("tasks", "item-9", "s1")), seen)
        assertNull(vm.state.value.result)
        vm.close()
    }

    @Test fun `a confirmation that did not reach the server leaves the card and its destination`() =
        runTest(dispatcher) {
            decisions.onConfirm = { OFFLINE }
            val vm = headedForGarden(ScriptedInbox(stackOf(card(), card("b"))))

            approve(vm)

            assertEquals(listOf("a", "b"), vm.ids())
            assertEquals(HOME, vm.target())
            assertFalse(vm.state.value.busy)
            assertFalse(vm.top().confirming)
            assertEquals(InboxProblem.DECISION, vm.state.value.problem)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure)
            assertFalse(vm.state.value.canUndo)
            vm.close()
        }

    @Test fun `a refusal shows on the card which keeps its destination until the next choice or confirmation`() =
        runTest(dispatcher) {
            decisions.onConfirm = { refused(InboxSpaceRefusal.PROJECT_UNAVAILABLE) }
            val inbox = ScriptedInbox(stackOf(card(), card("b")))
            val vm = headedForGarden(inbox)

            approve(vm)
            assertEquals(InboxSpaceRefusal.PROJECT_UNAVAILABLE, vm.top().refusal)
            assertEquals(HOME, vm.target())
            assertNull(vm.state.value.problem)
            assertFalse(vm.state.value.busy)
            assertEquals(2, inbox.stackCalls, "The refusal may have changed the card")

            chooseGarden(vm)
            assertNull(vm.top().refusal)

            approve(vm)
            assertEquals(InboxSpaceRefusal.PROJECT_UNAVAILABLE, vm.top().refusal)
            decisions.onConfirm = { neverAnswers<InboxSpaceConfirmation>()() }
            approve(vm)
            assertNull(vm.top().refusal)
            vm.close()
        }

    @Test fun `a refusal is gone once the card is approved into the personal tenant`() = runTest(dispatcher) {
        decisions.onConfirm = { refused(InboxSpaceRefusal.PROJECT_UNAVAILABLE) }
        val inbox = ScriptedInbox(stackOf(card(), card("b")))
        inbox.onConfirm = { _, _ -> OFFLINE }
        val vm = headedForGarden(inbox)
        approve(vm)
        projects.listed = emptyList()
        vm.onAction(InboxAction.Refresh)
        runCurrent()
        assertEquals(InboxSpaceRefusal.PROJECT_UNAVAILABLE, vm.top().refusal)

        approve(vm)

        assertEquals(listOf("confirm a null"), inbox.calls.filter { "confirm" in it })
        assertNull(vm.top().refusal)
        vm.close()
    }

    @Test fun `a confirmation whose answer was lost is asked again once its card left the stack`() =
        runTest(dispatcher) {
            val confirm = decisions.onConfirm
            for (lostAnswer in listOf(OFFLINE, RepositoryResult.Failure(FailureKind.INVALID_DATA))) {
                decisions.calls.clear()
                decisions.onConfirm = { lostAnswer }
                val vm = headedForGarden(ScriptedInbox(stackOf(card(), card("b")), stackOf(card("b"))))
                approve(vm)
                assertEquals(listOf("b"), vm.ids())
                assertEquals(listOf(CONFIRM_A, CONFIRM_A), decisions.calls)
                assertEquals(InboxProblem.DECISION, vm.state.value.problem, "The server has not answered yet")
                assertFalse(vm.state.value.canUndo)

                decisions.onConfirm = confirm
                vm.onAction(InboxAction.Refresh)
                runCurrent()
                assertEquals(InboxResultState("Task", "tasks", "item-9", "s1", "Rodina"), vm.state.value.result)
                assertNull(vm.state.value.problem)
                assertNull(vm.state.value.problemFailure)
                assertEquals(1, vm.state.value.handled)

                vm.onAction(InboxAction.Refresh)
                vm.onAction(InboxAction.Undo)
                runCurrent()
                assertEquals(listOf(CONFIRM_A, CONFIRM_A, CONFIRM_A, "reopen a"), decisions.calls)
                vm.close()
            }
        }

    @Test fun `a refused confirmation is not asked again when its card leaves`() = runTest(dispatcher) {
        val answers =
            listOf(refused(InboxSpaceRefusal.CARD_CHANGED), RepositoryResult.Failure(FailureKind.REJECTED))
        for (answer in answers) {
            decisions.calls.clear()
            decisions.onConfirm = { answer }
            val vm = headedForGarden(ScriptedInbox(stackOf(card(), card("b")), stackOf(card("b"))))
            approve(vm)
            assertEquals(listOf("b"), vm.ids())
            assertEquals(listOf(CONFIRM_A), decisions.calls)
            vm.close()
        }
    }

    @Test fun `after a lost answer a personal approval waits for the server and tells where the card went`() =
        runTest(dispatcher) {
            val confirm = decisions.onConfirm
            decisions.onConfirm = { OFFLINE }
            val inbox = ScriptedInbox(stackOf(card(), card("b")))
            val vm = headedForGarden(inbox)
            approve(vm)
            choosePersonal(vm)
            assertNull(vm.target())

            decisions.onConfirm = confirm
            approve(vm)

            assertEquals(listOf(CONFIRM_A, "confirm a v0 null"), decisions.calls)
            assertTrue(inbox.calls.none { "confirm" in it }, "The queue would answer before the server")
            assertEquals("Rodina", vm.state.value.result?.spaceName)
            vm.close()
        }

    @Test fun `after a lost answer a personal approval is queued when the server does not answer again`() =
        runTest(dispatcher) {
            decisions.onConfirm = { OFFLINE }
            val inbox = ScriptedInbox(stackOf(card(), card("b")))
            val vm = headedForGarden(inbox)
            approve(vm)
            choosePersonal(vm)

            approve(vm)

            assertEquals(listOf(CONFIRM_A, "confirm a v0 null"), decisions.calls)
            assertEquals(listOf("confirm a null"), inbox.calls.filter { "confirm" in it })
            assertEquals(listOf("b"), vm.ids())
            assertEquals(InboxResultState("Task", "tasks", "item-1", null, null), vm.state.value.result)
            assertNull(vm.state.value.problem)
            assertFalse(vm.state.value.busy)
            vm.close()
        }

    @Test fun `a personal approval after a lost answer counts once when the server lists the card no more meanwhile`() =
        runTest(dispatcher) {
            decisions.onConfirm = { OFFLINE }
            val both = stackOf(card(), card("b"))
            val inbox = ScriptedInbox(both, both, stackOf(card("b")))
            val gate = CompletableDeferred<Unit>()
            val queued = inbox.onConfirm
            inbox.onConfirm = { card, secret ->
                gate.await()
                queued(card, secret)
            }
            val vm = headedForGarden(inbox)
            approve(vm)
            choosePersonal(vm)
            approve(vm)

            changes.emit(Unit)
            runCurrent()
            assertEquals(listOf("a", "b"), vm.ids())
            assertTrue(vm.state.value.busy)
            gate.complete(Unit)
            runCurrent()

            assertEquals(listOf("b"), vm.ids())
            assertEquals(1, vm.state.value.handled)
            assertEquals(listOf(CONFIRM_A, "confirm a v0 null"), decisions.calls)
            assertFalse(vm.state.value.busy)
            vm.close()
        }

    @Test fun `a lost answer is asked again with what the person typed beside the card`() = runTest(dispatcher) {
        val key = InboxField("key", InboxControl.SECRET, label = "Key", required = true)
        val access = InboxGroup("access", listOf(key))
        val plain = card()
        val asking = plain.copy(schema = plain.schema?.let { it.copy(groups = it.groups + access) })
        decisions.onConfirm = { OFFLINE }
        val vm = headedForGarden(ScriptedInbox(stackOf(asking, card("b")), stackOf(card("b"))))
        vm.onAction(InboxAction.SetSecret("a", "k-1"))

        approve(vm)

        assertEquals(listOf("b"), vm.ids())
        assertEquals(listOf(CONFIRM_A, CONFIRM_A), decisions.calls)
        vm.close()
    }

    @Test fun `a destination lost before the second approval does not forget the answer that was lost`() =
        runTest(dispatcher) {
            decisions.onConfirm = { OFFLINE }
            val gate = CompletableDeferred<Unit>()
            val inbox = ScriptedInbox(stackOf(card(), card("b")))
            inbox.onEdit = { card, _ -> answersLate(gate, RepositoryResult.Content(card))() }
            val vm = headedForGarden(inbox)
            approve(vm)
            vm.onAction(InboxAction.SetText("a", "name", "Call"))
            approve(vm)
            lost.emit("s1")
            gate.complete(Unit)
            runCurrent()
            assertEquals(listOf(CONFIRM_A), decisions.calls)
            assertEquals(InboxSpaceRefusal.NOT_FOUND, vm.top().refusal)

            approve(vm)

            assertEquals(listOf(CONFIRM_A, "confirm a v0 null"), decisions.calls)
            vm.close()
        }

    @Test fun `a card that is not ready is not sent into a space`() = runTest(dispatcher) {
        val vm = headedForGarden(ScriptedInbox(stackOf(inboxTaskCard("a", name = "").copy(space = FIT))))
        approve(vm)
        assertTrue(decisions.calls.isEmpty())
        assertEquals(FailureKind.REJECTED, vm.state.value.problemFailure)
        vm.close()
    }

    @Test fun `a refused card the server does not know any more is told after it left`() = runTest(dispatcher) {
        decisions.onConfirm = { refused(InboxSpaceRefusal.NOT_FOUND) }
        val vm = headedForGarden(ScriptedInbox(stackOf(card(), card("b")), stackOf(card("b"))))

        approve(vm)

        assertEquals(listOf("b"), vm.ids())
        assertEquals(InboxProblem.DECISION, vm.state.value.problem)
        assertEquals(FailureKind.NOT_FOUND, vm.state.value.problemFailure)
        vm.close()
    }

    @Test fun `a card that leaves long after its space was refused is not a failed decision`() = runTest(dispatcher) {
        decisions.onConfirm = {
            projects.listed = emptyList()
            refused(InboxSpaceRefusal.NOT_FOUND)
        }
        val both = stackOf(card(), card("b"))
        val vm = headedForGarden(ScriptedInbox(both, both, stackOf(card("b"))))
        approve(vm)
        assertEquals(InboxSpaceRefusal.NOT_FOUND, vm.top().refusal)

        vm.onAction(InboxAction.Refresh)
        runCurrent()

        assertEquals(listOf("b"), vm.ids())
        assertNull(vm.state.value.problem)
        vm.close()
    }

    @Test fun `a confirmation goes out on the card the edits before it left`() = runTest(dispatcher) {
        val vm = confirmedDuringAnEdit { card -> RepositoryResult.Content(card.copy(version = "v7")) }
        assertEquals(listOf("confirm a v7 s1/g1"), decisions.calls)
        assertEquals(1, vm.state.value.handled)
        vm.close()
    }

    @Test fun `a confirmation is not sent once an edit before it failed or its space was lost`() =
        runTest(dispatcher) {
            val failed = confirmedDuringAnEdit { OFFLINE }
            assertEquals(HOME, failed.target())
            assertEquals(InboxProblem.EDIT, failed.state.value.problem)
            val abandoned = confirmedDuringAnEdit { card ->
                lost.emit("s1")
                RepositoryResult.Content(card)
            }
            assertNull(abandoned.target())
            assertEquals(InboxSpaceRefusal.NOT_FOUND, abandoned.top().refusal, "Nothing went out, and the card says so")
            for (vm in listOf(failed, abandoned)) {
                assertEquals(listOf("a", "b"), vm.ids())
                assertFalse(vm.state.value.busy)
                assertFalse(vm.top().confirming)
                vm.close()
            }
            assertTrue(decisions.calls.isEmpty())
        }

    @Test fun `a card that may go into a space no more when its turn comes is not sent and says so`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val inbox = ScriptedInbox(stackOf(card()), stackOf(card(fit = null)))
            inbox.onEdit = { card, _ -> answersLate(gate, RepositoryResult.Content(card.copy(space = null)))() }
            val vm = headedForGarden(inbox)
            vm.onAction(InboxAction.SetText("a", "name", "Call"))
            approve(vm)
            changes.emit(Unit)
            runCurrent()
            gate.complete(Unit)
            runCurrent()

            assertTrue(decisions.calls.isEmpty())
            assertEquals(InboxSpaceRefusal.NOT_FOR_SPACE, vm.top().refusal)
            assertFalse(vm.state.value.busy)
            vm.close()
        }

    @Test fun `a confirmation given up over a failed edit does not go out in the place of the next one`() =
        runTest(dispatcher) {
            val gates = List(3) { CompletableDeferred<RepositoryResult<String>>() }
            var edits = 0
            val inbox = ScriptedInbox(stackOf(card(), card("b")))
            inbox.onEdit = { card, _ ->
                when (val answer = gates[edits++].await()) {
                    is RepositoryResult.Content -> RepositoryResult.Content(card.copy(version = answer.value))
                    is RepositoryResult.Failure -> answer
                }
            }
            val vm = headedForGarden(inbox)
            vm.onAction(InboxAction.SetText("a", "name", "One"))
            vm.onAction(InboxAction.SetFlag("a", "allDay", true))
            approve(vm)
            gates[0].complete(OFFLINE)
            runCurrent()
            assertFalse(vm.state.value.busy)

            vm.onAction(InboxAction.SetText("a", "name", "Three"))
            approve(vm)
            gates[1].complete(RepositoryResult.Content("v2"))
            runCurrent()
            assertTrue(decisions.calls.isEmpty(), "The last edit has not been written yet")
            assertTrue(vm.state.value.busy)
            assertTrue(vm.top().confirming)

            gates[2].complete(RepositoryResult.Content("v3"))
            runCurrent()
            assertEquals(listOf("confirm a v3 s1/g1"), decisions.calls)
            assertEquals(listOf("b"), vm.ids())
            assertFalse(vm.state.value.busy)
            vm.close()
        }

    @Test fun `a failed reset or recompute of the card stops its confirmation and one of another card does not`() =
        runTest(dispatcher) {
            val cases = listOf(
                InboxAction.Reset("a") to emptyList(),
                InboxAction.Recompute("a") to emptyList(),
                InboxAction.Reset("b") to listOf(CONFIRM_A),
                InboxAction.Recompute("b") to listOf(CONFIRM_A),
            )
            Dispatchers.setMain(ImmediateMain(dispatcher))
            for ((change, sent) in cases) {
                decisions.calls.clear()
                decisions.onConfirm = { neverAnswers<InboxSpaceConfirmation>()() }
                val gate = CompletableDeferred<Unit>()
                val inbox = ScriptedInbox(stackOf(card(), card("b")))
                inbox.onReset = { answersLate(gate, OFFLINE)() }
                inbox.onUnit = { answersLate(gate, OFFLINE)() }
                val vm = headedForGarden(inbox)
                vm.onAction(change)
                approve(vm)
                gate.complete(Unit)
                runCurrent()
                assertEquals(sent, decisions.calls, "$change")
                assertEquals(sent.isNotEmpty(), vm.state.value.busy, "$change")
                assertEquals(sent.isNotEmpty(), vm.top().confirming, "$change")
                vm.close()
            }
        }

    /** The Inbox after its top card was confirmed into [PLOT] while an edit of it waited, which [edited] answers. */
    private fun TestScope.confirmedDuringAnEdit(
        edited: suspend (InboxCard) -> RepositoryResult<InboxCard>,
    ): InboxViewModel {
        val gate = CompletableDeferred<Unit>()
        val inbox = ScriptedInbox(stackOf(card(), card("b")))
        inbox.onEdit = { card, _ ->
            gate.await()
            edited(card)
        }
        val vm = headedForGarden(inbox)
        vm.onAction(InboxAction.SetText("a", "name", "Call"))
        approve(vm)
        assertTrue(decisions.calls.isEmpty())
        assertTrue(vm.state.value.busy)
        gate.complete(Unit)
        runCurrent()
        assertTrue(inbox.calls.none { "confirm" in it }, "A card meant for a space is never confirmed personally")
        return vm
    }

    @Test fun `an undo of a confirmation into a space returns the card and names what stays there`() =
        runTest(dispatcher) {
            decisions.onReopen =
                { RepositoryResult.Content(InboxSpaceReopening.Reopened(listOf("Call", "Plan"))) }
            val inbox = ScriptedInbox(stackOf(card(), card("b")), stackOf(card(), card("b")))
            val vm = headedForGarden(inbox)
            approve(vm)

            vm.onAction(InboxAction.Undo)
            runCurrent()

            assertEquals(listOf(CONFIRM_A, "reopen a"), decisions.calls)
            assertTrue(inbox.calls.none { "reopen" in it })
            assertEquals(listOf("a", "b"), vm.ids())
            assertNull(vm.target(), "A returned card starts as personal")
            assertEquals(listOf("Call", "Plan"), vm.state.value.kept)
            assertEquals(0, vm.state.value.handled)
            assertFalse(vm.state.value.canUndo)
            assertNull(vm.state.value.result)

            vm.onAction(InboxAction.DismissKept)
            assertTrue(vm.state.value.kept.isEmpty())
            vm.close()
        }

    @Test fun `an undo refused over an item a member changed names it and leaves the card confirmed`() =
        runTest(dispatcher) {
            decisions.onReopen = { RepositoryResult.Content(InboxSpaceReopening.ItemChanged("Call")) }
            val inbox = ScriptedInbox(stackOf(card(), card("b")), stackOf(card("b")))
            val vm = headedForGarden(inbox)
            approve(vm)

            vm.onAction(InboxAction.Undo)
            runCurrent()

            assertEquals(listOf("b"), vm.ids())
            assertEquals(InboxProblem.UNDO, vm.state.value.problem)
            assertEquals("Call", vm.state.value.changedItem)
            assertTrue(vm.state.value.canUndo)
            assertEquals(1, vm.state.value.handled)
            assertFalse(vm.state.value.busy)

            vm.onAction(InboxAction.DismissProblem)
            assertNull(vm.state.value.problem)
            assertNull(vm.state.value.changedItem)

            vm.onAction(InboxAction.Undo)
            runCurrent()
            assertEquals("Call", vm.state.value.changedItem)
            inbox.onEdit = { _, _ -> OFFLINE }
            vm.onAction(InboxAction.SetText("b", "name", "Other"))
            runCurrent()
            assertEquals(InboxProblem.EDIT, vm.state.value.problem)
            assertNull(vm.state.value.changedItem, "The next failure has its own reason")
            vm.close()
        }

    @Test fun `an undo asked for twice counts once`() = runTest(dispatcher) {
        val edited = CompletableDeferred<Unit>()
        val reopened = CompletableDeferred<Unit>()
        val inbox = ScriptedInbox(stackOf(card(), card("b")), stackOf(card("b")))
        inbox.onEdit = { _, _ -> answersLate(edited, OFFLINE)() }
        decisions.onReopen =
            { answersLate(reopened, RepositoryResult.Content(InboxSpaceReopening.Reopened(emptyList())))() }
        val vm = headedForGarden(inbox)
        approve(vm)
        vm.onAction(InboxAction.SetText("b", "name", "Other"))
        vm.onAction(InboxAction.Undo)
        edited.complete(Unit)
        runCurrent()
        vm.onAction(InboxAction.Undo)
        reopened.complete(Unit)
        runCurrent()
        assertEquals(listOf(CONFIRM_A, "reopen a", "reopen a"), decisions.calls)
        assertEquals(0, vm.state.value.handled)
        vm.close()
    }

    @Test fun `the undo goes where the confirmation went`() = runTest(dispatcher) {
        // The server answers a card that was confirmed elsewhere as it is, so a personal approval may end in a space.
        val cases = listOf(
            InboxOutcome("Task", "tasks", "item-1") to listOf("reopen a"),
            InboxOutcome("Task", "tasks", "item-9", "s1") to emptyList(),
        )
        for ((outcome, personal) in cases) {
            decisions.calls.clear()
            val inbox = ScriptedInbox(stackOf(card(), card("b")))
            inbox.onConfirm = { _, _ -> RepositoryResult.Content(outcome) }
            val vm = viewModel(inbox)
            approve(vm)
            vm.onAction(InboxAction.Undo)
            runCurrent()

            assertEquals(personal, inbox.calls.filter { "reopen" in it })
            assertEquals(listOf("reopen a") - personal.toSet(), decisions.calls)
            vm.close()
        }
    }

    @Test fun `a closed Inbox publishes no answer about a space`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        decisions.onConfirm = { answersLate(gate, refused(InboxSpaceRefusal.NOT_OWNER))() }
        val vm = headedForGarden(ScriptedInbox(stackOf(card())))
        approve(vm)
        vm.close()
        val closed = vm.state.value
        gate.complete(Unit)
        runCurrent()
        assertEquals(closed, vm.state.value)
    }
}
