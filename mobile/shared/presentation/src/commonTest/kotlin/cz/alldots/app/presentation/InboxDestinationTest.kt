package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxCardStatus
import cz.alldots.app.domain.InboxInvalid
import cz.alldots.app.domain.InboxOutcome
import cz.alldots.app.domain.InboxSpaceConfirmation
import cz.alldots.app.domain.InboxSpaceFit
import cz.alldots.app.domain.InboxSpaceReopening
import cz.alldots.app.domain.InboxSpaces
import cz.alldots.app.domain.InboxStack
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val FIT = InboxSpaceFit(listOf("People", null))
private val HOME = InboxSpaceTarget("s1", "Rodina", GARDEN)
private val OFFLINE = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
private const val CONFIRM_A = "confirm a v0 s1/p1"

private fun card(id: String = "a", fit: InboxSpaceFit? = FIT) = inboxTaskCard(id).copy(space = fit)

private fun stackOf(vararg cards: InboxCard): ScriptedStep<InboxStack> = inboxContent(*cards)

private fun refused(refusal: InboxSpaceRefusal) =
    RepositoryResult.Content(InboxSpaceConfirmation.Refused(refusal))

private fun InboxViewModel.top() = state.value.cards.first()

private fun InboxViewModel.target() = top().destination?.target

private fun InboxViewModel.ids() = state.value.cards.map { it.id }

private fun InboxViewModel.fields() = top().groups.flatMap { it.fields }.map { it.key }

/** The destination of an Inbox card: a project of a space the person owns in the place of the personal tenant. */
@OptIn(ExperimentalCoroutinesApi::class)
class InboxDestinationTest : MainDispatcherTest() {
    private val spaces = FakeSpaces()
    private val catalogs = FakeSpaceCatalogs()
    private val decisions = ScriptedInboxSpaceDecisions()
    private val lost = MutableSharedFlow<String>()
    private val changes = MutableSharedFlow<Unit>()

    private fun TestScope.viewModel(inbox: ScriptedInbox): InboxViewModel = InboxViewModelFactory(
        inbox,
        inbox,
        FakeAttachmentFiles(),
        InboxSpaces(spaces, decisions, catalogs::of),
        changes,
        lost,
    ).inboxViewModel().also { runCurrent() }

    private fun TestScope.chooseGarden(vm: InboxViewModel, cardId: String = "a") {
        vm.onAction(InboxAction.OpenDestinations(cardId))
        runCurrent()
        vm.onAction(InboxAction.PickProject(GARDEN.id))
    }

    /** An open Inbox over [inbox] whose top card `a` goes to [GARDEN]. */
    private fun TestScope.headedForGarden(inbox: ScriptedInbox): InboxViewModel = viewModel(inbox).also {
        chooseGarden(it)
        assertEquals(HOME, it.target())
    }

    private fun TestScope.approve(vm: InboxViewModel) {
        vm.onAction(InboxAction.Approve)
        runCurrent()
    }

    @Test fun `only a card that may go there and an owner of a space get a destination`() = runTest(dispatcher) {
        val cases = listOf(
            Triple(listOf(FAMILY, TEAM), FIT, InboxDestinationState(null, listOf("People"), omitsUnnamed = true)),
            Triple(listOf(FAMILY), InboxSpaceFit(emptyList()), InboxDestinationState(null, emptyList(), false)),
            Triple(listOf(FAMILY), null, null),
            Triple(listOf(TEAM), FIT, null),
        )
        for ((member, fit, destination) in cases) {
            spaces.spaces = member
            val vm = viewModel(ScriptedInbox(stackOf(card(fit = fit))))
            assertEquals(destination, vm.top().destination)

            vm.onAction(InboxAction.OpenDestinations("a"))
            runCurrent()
            assertEquals(destination != null, vm.state.value.destinations != null)
            vm.close()
        }
    }

    @Test fun `the choice lists the owned spaces and the open projects of the picked one`() = runTest(dispatcher) {
        spaces.spaces = listOf(FAMILY, TEAM, CLUB)
        val gate = CompletableDeferred<Unit>()
        catalogs.openStep = { answersLate(gate, RepositoryResult.Content(listOf(GARDEN)))() }
        val vm = viewModel(ScriptedInbox(stackOf(card())))
        val owned = listOf(ShareSpace("s3", "Klub"), ShareSpace("s1", "Rodina"))

        vm.onAction(InboxAction.OpenDestinations("a"))
        runCurrent()
        val opened = InboxDestinationPicker("a", owned, null, emptyList(), ChoicesPhase.IDLE)
        assertEquals(opened, vm.state.value.destinations)

        vm.onAction(InboxAction.PickSpace("s2"))
        assertEquals(opened, vm.state.value.destinations, "A space the person does not own cannot be picked")
        vm.onAction(InboxAction.PickSpace("s1"))
        runCurrent()
        assertEquals(opened.copy(spaceId = "s1", projectsPhase = ChoicesPhase.LOADING), vm.state.value.destinations)
        gate.complete(Unit)
        runCurrent()
        assertEquals(
            opened.copy(spaceId = "s1", projects = listOf(GARDEN), projectsPhase = ChoicesPhase.READY),
            vm.state.value.destinations,
        )
        vm.onAction(InboxAction.PickProject("unknown"))
        assertNull(vm.target())

        vm.onAction(InboxAction.CloseDestinations)
        assertNull(vm.state.value.destinations)
        assertNull(vm.target())
        vm.close()
    }

    @Test fun `projects that cannot be read are said so and picking the space again reads them`() =
        runTest(dispatcher) {
            catalogs.open = OFFLINE
            val vm = viewModel(ScriptedInbox(stackOf(card())))
            vm.onAction(InboxAction.OpenDestinations("a"))
            runCurrent()
            assertEquals("s1", vm.state.value.destinations?.spaceId, "The only owned space is picked at once")
            assertEquals(ChoicesPhase.ERROR, vm.state.value.destinations?.projectsPhase)

            catalogs.open = RepositoryResult.Content(listOf(GARDEN))
            vm.onAction(InboxAction.PickSpace("s1"))
            runCurrent()
            assertEquals(ChoicesPhase.READY, vm.state.value.destinations?.projectsPhase)
            vm.close()
        }

    @Test fun `a chosen destination replaces the project of the card and personal gives it back`() =
        runTest(dispatcher) {
            val vm = viewModel(ScriptedInbox(stackOf(card(), card("b"))))
            assertTrue("project" in vm.fields())

            chooseGarden(vm)
            assertEquals(HOME, vm.target())
            assertEquals(listOf("name", "date", "allDay"), vm.fields())
            assertNull(vm.state.value.destinations)
            assertNull(vm.state.value.cards[1].destination?.target, "The choice is of one card")

            vm.onAction(InboxAction.OpenDestinations("a"))
            vm.onAction(InboxAction.PickSpace(null))
            assertNull(vm.target())
            assertNull(vm.state.value.destinations)
            assertTrue("project" in vm.fields())
            vm.close()
        }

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
            InboxAction.OpenDestinations("a"),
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
        assertEquals(setOf("stack", "options"), inbox.calls.map { it.substringBefore(' ') }.toSet())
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
        spaces.spaces = emptyList()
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
            vm.onAction(InboxAction.OpenDestinations("a"))
            vm.onAction(InboxAction.PickSpace(null))
            assertNull(vm.target())

            decisions.onConfirm = confirm
            approve(vm)

            assertEquals(listOf(CONFIRM_A, "confirm a v0 null"), decisions.calls)
            assertTrue(inbox.calls.none { "confirm" in it }, "The queue would answer before the server")
            assertEquals("Rodina", vm.state.value.result?.spaceName)
            vm.close()
        }

    @Test fun `a card that is not ready is not sent into a space`() = runTest(dispatcher) {
        val vm = headedForGarden(ScriptedInbox(stackOf(inboxTaskCard("a", name = "").copy(space = FIT))))
        approve(vm)
        assertTrue(decisions.calls.isEmpty())
        assertEquals(FailureKind.REJECTED, vm.state.value.problemFailure)
        vm.close()
    }

    @Test fun `a refusal about the space shows on the card also when the person owns it no more`() =
        runTest(dispatcher) {
            decisions.onConfirm = {
                spaces.spaces = listOf(TEAM)
                refused(InboxSpaceRefusal.NOT_OWNER)
            }
            val vm = headedForGarden(ScriptedInbox(stackOf(card())))

            approve(vm)

            assertEquals(InboxSpaceRefusal.NOT_OWNER, vm.top().refusal)
            assertNull(vm.top().destination)
            assertTrue("project" in vm.fields())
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
            spaces.spaces = emptyList()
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

    @Test fun `projects of the space picked before do not replace the ones of the next`() = runTest(dispatcher) {
        spaces.spaces = listOf(FAMILY, CLUB)
        val gate = CompletableDeferred<Unit>()
        val pitch = ProjectRef("p9", "Hřiště", null, null)
        catalogs.openStep = { id ->
            if (id == "s1") {
                answersLate(gate, RepositoryResult.Content(listOf(GARDEN)))()
            } else {
                RepositoryResult.Content(listOf(pitch))
            }
        }
        val vm = viewModel(ScriptedInbox(stackOf(card())))
        vm.onAction(InboxAction.OpenDestinations("a"))
        vm.onAction(InboxAction.PickSpace("s1"))
        runCurrent()
        vm.onAction(InboxAction.PickSpace("s3"))
        gate.complete(Unit)
        runCurrent()
        assertEquals("s3", vm.state.value.destinations?.spaceId)
        assertEquals(listOf(pitch), vm.state.value.destinations?.projects)

        vm.onAction(InboxAction.PickProject(pitch.id))
        vm.onAction(InboxAction.OpenDestinations("a"))
        assertEquals("s3", vm.state.value.destinations?.spaceId, "The choice opens at the space the card goes into")
        vm.close()
    }

    @Test fun `an open choice closes when its card may go into a space no more`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedInbox(stackOf(card()), stackOf(card(fit = null))))
        vm.onAction(InboxAction.OpenDestinations("a"))
        runCurrent()
        vm.onAction(InboxAction.Refresh)
        runCurrent()
        assertNull(vm.state.value.destinations)
        vm.close()
    }

    @Test fun `a project that makes the card invalid still shows so that it can be repaired`() = runTest(dispatcher) {
        val invalid = card().copy(
            status = InboxCardStatus.INVALID,
            invalid = InboxInvalid("archived", "project", "Archived"),
        )
        val vm = headedForGarden(ScriptedInbox(stackOf(card()), stackOf(invalid)))
        assertFalse("project" in vm.fields())
        vm.onAction(InboxAction.Refresh)
        runCurrent()
        assertEquals(HOME, vm.target())
        assertTrue("project" in vm.fields())
        vm.close()
    }

    @Test fun `a card that may go into a space no more returns to personal`() = runTest(dispatcher) {
        val computing = card(fit = null).copy(status = InboxCardStatus.COMPUTING)
        val cases = listOf(
            listOf(card(fit = null)) to null,
            listOf(computing, card()) to HOME,
            listOf(computing, card(fit = null)) to null,
        )
        for ((stacks, target) in cases) {
            val vm = headedForGarden(ScriptedInbox(stackOf(card()), *stacks.map { stackOf(it) }.toTypedArray()))
            repeat(stacks.size) {
                vm.onAction(InboxAction.Refresh)
                runCurrent()
            }
            assertEquals(target, vm.target())
            assertEquals(target == null, "project" in vm.fields())
            vm.close()
        }
    }

    @Test fun `a lost space takes its destination and its choice with it`() = runTest(dispatcher) {
        spaces.spaces = listOf(FAMILY, CLUB)
        val vm = viewModel(ScriptedInbox(stackOf(card(), card("b"))))
        vm.onAction(InboxAction.OpenDestinations("a"))
        vm.onAction(InboxAction.PickSpace("s1"))
        runCurrent()
        vm.onAction(InboxAction.PickProject(GARDEN.id))
        vm.onAction(InboxAction.OpenDestinations("b"))
        vm.onAction(InboxAction.PickSpace("s1"))
        runCurrent()

        spaces.spaces = listOf(CLUB)
        lost.emit("s1")
        runCurrent()

        assertNull(vm.target())
        assertEquals(
            InboxDestinationPicker("b", listOf(ShareSpace("s3", "Klub")), null, emptyList(), ChoicesPhase.IDLE),
            vm.state.value.destinations,
        )
        vm.close()
    }

    @Test fun `a read of the spaces under way when one is lost does not bring it back`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        var reads = 0
        spaces.spacesStep = {
            reads += 1
            if (reads == 1) {
                answersLate(gate, RepositoryResult.Content(listOf(FAMILY)))()
            } else {
                RepositoryResult.Content(emptyList())
            }
        }
        val vm = viewModel(ScriptedInbox(stackOf(card())))
        lost.emit("s1")
        gate.complete(Unit)
        runCurrent()
        assertEquals(2, reads)
        assertNull(vm.top().destination)
        vm.close()
    }

    @Test fun `spaces that cannot be read again keep the ones shown`() = runTest(dispatcher) {
        val vm = headedForGarden(ScriptedInbox(stackOf(card())))
        spaces.spacesStep = { OFFLINE }
        vm.onAction(InboxAction.Refresh)
        runCurrent()
        assertEquals(HOME, vm.target())
        vm.close()
    }

    @Test fun `a confirmation goes out on the card the edits before it left`() = runTest(dispatcher) {
        val vm = confirmedDuringAnEdit { card -> RepositoryResult.Content(card.copy(version = "v7")) }
        assertEquals(listOf("confirm a v7 s1/p1"), decisions.calls)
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

    @Test fun `a failed reset or recompute of the card stops its confirmation and one of another card does not`() =
        runTest(dispatcher) {
            val cases = listOf(
                InboxAction.Reset("a") to emptyList(),
                InboxAction.Recompute("a") to emptyList(),
                InboxAction.Reset("b") to listOf(CONFIRM_A),
                InboxAction.Recompute("b") to listOf(CONFIRM_A),
            )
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

    /** The Inbox after its top card was confirmed into [GARDEN] while an edit of it waited, which [edited] answers. */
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
