package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxCardKind
import cz.alldots.app.domain.InboxControl
import cz.alldots.app.domain.InboxField
import cz.alldots.app.domain.InboxGroup
import cz.alldots.app.domain.InboxSchema
import cz.alldots.app.domain.InboxSpaceConfirmation
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.applying
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The shared projects in the project field of an Inbox card. */
@OptIn(ExperimentalCoroutinesApi::class)
class InboxSharedProjectTest : InboxSpaceFixture() {
    private val OFFLINE_EDIT = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

    private val withoutProject = InboxSchema(
        "event",
        listOf(InboxGroup("main", listOf(InboxField("name", InboxControl.TEXT, label = "Name")))),
    )

    private fun cardOf(kind: InboxCardKind, proposed: String? = null) = card().let { card ->
        val envelope = checkNotNull(card.envelope)
        card.copy(
            kind = kind,
            baseKind = kind,
            schema = withoutProject,
            envelope = envelope.copy(relations = proposed?.let { mapOf("project" to listOf(it)) }.orEmpty()),
        )
    }

    private fun proposing(card: InboxCard, project: String) = card.copy(
        envelope = checkNotNull(card.envelope).copy(relations = mapOf("project" to listOf(project))),
    )

    private fun InboxViewModel.options() = state.value.picker?.options?.map { it.id to it.isShared }

    private fun InboxViewModel.projectField() = top().groups.flatMap { it.fields }.firstOrNull { it.key == "project" }

    private fun edits(inbox: ScriptedInbox) = inbox.calls.filter { it.startsWith("edit") }

    @Test fun `a task card lists personal and owned shared projects`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedInbox(stackOf(card())))
        vm.onAction(InboxAction.OpenPicker("a", "project"))
        assertEquals(listOf("p1" to false, "g0" to true, "g1" to false, null to false), vm.options())
        vm.close()
    }

    @Test fun `an event, a person and a company card get the field with the shared options and none`() =
        runTest(dispatcher) {
            for (kind in listOf(InboxCardKind.EVENT, InboxCardKind.PERSON, InboxCardKind.COMPANY)) {
                val vm = viewModel(ScriptedInbox(stackOf(cardOf(kind))))
                assertEquals("", vm.projectField()?.label)
                assertEquals("sharedProject", vm.top().groups.last().key)
                vm.onAction(InboxAction.OpenPicker("a", "project"))
                assertEquals(listOf("g0" to true, "g1" to false, null to false), vm.options())
                vm.close()
            }
        }

    @Test fun `no field and no option where a card cannot go into a shared project`() = runTest(dispatcher) {
        val cases = listOf(
            listOf(sharedProject(FAMILY, "g0")) to cardOf(InboxCardKind.EVENT).copy(space = null),
            listOf(sharedProject(FAMILY, "g0")) to cardOf(InboxCardKind.RECORDING),
            listOf(sharedProject(TEAM, "v0")) to cardOf(InboxCardKind.EVENT),
            emptyList<cz.alldots.app.domain.SharedProject>() to cardOf(InboxCardKind.EVENT),
        )
        for ((shared, subject) in cases) {
            projects.listed = shared
            val inbox = ScriptedInbox(stackOf(subject))
            val vm = viewModel(inbox)
            assertNull(vm.projectField())
            vm.close()
        }
        val vm = viewModel(ScriptedInbox(stackOf(card(fit = null))))
        vm.onAction(InboxAction.OpenPicker("a", "project"))
        assertEquals(listOf("p1" to false, null to false), vm.options())
        vm.close()
    }

    @Test fun `a shared option sets the destination and sends nothing until a personal one takes it back`() =
        runTest(dispatcher) {
            val inbox = ScriptedInbox(stackOf(proposing(card(), "p7")))
            val sent = mutableListOf<List<List<String>>>()
            inbox.onEdit = { edited, edit ->
                sent += edit.relations.values.mapNotNull { it["project"] }.toList()
                RepositoryResult.Content(edited.applying(edit).copy(version = "v1"))
            }
            val vm = viewModel(inbox)

            chooseGarden(vm)
            runCurrent()
            vm.onAction(InboxAction.Pick("a", "project", "v0"))
            runCurrent()
            assertEquals(HOME, vm.target())
            assertEquals(listOf("g1"), vm.projectField()?.selected?.map { it.id })
            assertEquals(emptyList(), edits(inbox), "A project that is listed but not offered is not written")

            choosePersonal(vm)
            runCurrent()
            assertNull(vm.target())
            assertEquals(listOf(listOf(listOf("p1"))), sent)
            vm.close()
        }

    @Test fun `none on the added field takes the destination back and writes nothing`() = runTest(dispatcher) {
        val inbox = ScriptedInbox(stackOf(cardOf(InboxCardKind.EVENT)))
        val vm = viewModel(inbox)
        chooseGarden(vm)
        vm.onAction(InboxAction.Pick("a", "project", null))
        runCurrent()
        assertNull(vm.target())
        assertEquals(emptyList(), edits(inbox))
        vm.close()
    }

    @Test fun `picking the value the card has writes nothing`() = runTest(dispatcher) {
        for (shared in listOf(listOf(sharedProject(FAMILY, "g1")), emptyList())) {
            projects.listed = shared
            val inbox = ScriptedInbox(stackOf(proposing(card(), "p1")))
            val vm = viewModel(inbox)
            choosePersonal(vm)
            runCurrent()
            assertEquals(emptyList(), edits(inbox))
            vm.close()
        }
    }

    @Test fun `a card proposed for a shared project starts there and none is not overruled`() = runTest(dispatcher) {
        val proposed = listOf(proposing(card(), "g1"), cardOf(InboxCardKind.EVENT, proposed = "g1"))
        for (card in proposed) {
            val vm = viewModel(ScriptedInbox(stackOf(card), stackOf(card)))
            assertEquals(HOME, vm.target())

            vm.onAction(InboxAction.Pick("a", "project", null))
            runCurrent()
            assertEquals(emptyList(), vm.projectField()?.selected)
            vm.onAction(InboxAction.Refresh)
            runCurrent()
            assertNull(vm.target())
            vm.close()
        }
    }

    @Test fun `a shared project reads as shared where it is chosen`() = runTest(dispatcher) {
        for ((subject, picked) in listOf(card() to "g0", proposing(card(fit = null), "g0") to null)) {
            val vm = viewModel(ScriptedInbox(stackOf(subject)))
            picked?.let { vm.onAction(InboxAction.Pick("a", "project", it)) }
            runCurrent()
            assertEquals(listOf("g0" to true), vm.projectField()?.selected?.map { it.id to it.isShared })
            assertEquals(picked?.let { true }, vm.target()?.project?.isShared)
            vm.close()
        }
    }

    @Test fun `a project of a space the person does not own is not taken as proposed`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedInbox(stackOf(proposing(card(), "v0"))))
        assertNull(vm.target())
        approve(vm)
        assertEquals(emptyList(), decisions.calls)
        vm.close()
    }

    @Test fun `a proposal is taken once the owned projects arrive after the options`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        projects.step = answersLate(gate, RepositoryResult.Content(projects.listed))
        val vm = viewModel(ScriptedInbox(stackOf(proposing(card(), "g1"))))

        gate.complete(Unit)
        runCurrent()

        assertEquals(HOME, vm.target())
        vm.close()
    }

    @Test fun `a proposal is taken once the card may go into a space`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val may = RepositoryResult.Content(inboxStack(proposing(card(), "g1")))
        val vm = viewModel(ScriptedInbox(stackOf(proposing(card(fit = null), "g1")), answersLate(gate, may)))
        vm.onAction(InboxAction.Refresh)
        runCurrent()

        gate.complete(Unit)
        runCurrent()

        assertEquals(HOME, vm.target())
        vm.close()
    }

    @Test fun `a new proposal does not move a card whose confirmation is under way`() = runTest(dispatcher) {
        decisions.onConfirm = { neverAnswers<InboxSpaceConfirmation>()() }
        val later = proposing(card(), "p1").copy(version = "v1")
        val vm = viewModel(ScriptedInbox(stackOf(proposing(card(), "g1")), stackOf(later)))
        approve(vm)

        changes.emit(Unit)
        runCurrent()

        assertEquals(HOME, vm.target())
        vm.close()
    }

    @Test fun `a card computed again with another shared project starts at that and goes there`() =
        runTest(dispatcher) {
            val card = cardOf(InboxCardKind.EVENT)
            val vm = viewModel(ScriptedInbox(stackOf(proposing(card, "g1")), stackOf(proposing(card, "g0"))))

            vm.onAction(InboxAction.Refresh)
            runCurrent()
            assertEquals("g0", vm.target()?.project?.id)
            approve(vm)

            assertEquals(listOf("confirm a v0 s1/g0"), decisions.calls)
            vm.close()
        }

    @Test fun `a card computed again with a personal project or none stays personal, options read or not`() =
        runTest(dispatcher) {
            for (second in listOf(proposing(card(), "p1"), card())) {
                val inbox = ScriptedInbox(stackOf(proposing(card(), "g1")), stackOf(second.copy(version = "v1")))
                val vm = viewModel(inbox)
                assertEquals(HOME, vm.target())
                inbox.onOptions = { _, _ -> awaitCancellation() }

                vm.onAction(InboxAction.Refresh)
                runCurrent()
                assertNull(vm.target())
                approve(vm)

                assertEquals(emptyList(), decisions.calls)
                assertTrue(inbox.calls.any { it.startsWith("confirm a") })
                vm.close()
            }
        }

    @Test fun `a card whose project Semp's proposal returns to starts at it again`() = runTest(dispatcher) {
        val proposed = proposing(card(), "g1")
        for (reset in listOf(true, false)) {
            val inbox = ScriptedInbox(stackOf(proposed), stackOf(proposed))
            if (reset) {
                inbox.onReset = { RepositoryResult.Content(proposed) }
            } else {
                inbox.onEdit = { _, _ -> OFFLINE_EDIT }
            }
            val vm = viewModel(inbox)

            choosePersonal(vm)
            runCurrent()
            if (reset) vm.onAction(InboxAction.Reset("a"))
            runCurrent()

            assertEquals(HOME, vm.target())
            vm.close()
        }
    }

    @Test fun `a reset starts at what Semp proposed whatever the person picked`() = runTest(dispatcher) {
        val proposals = listOf(proposing(card(), "g1") to "g1", proposing(card(), "p1") to null, card() to null)
        for ((proposed, expected) in proposals) {
            for (pick in listOf("p1", null, "g0")) {
                decisions.calls.clear()
                val inbox = ScriptedInbox(stackOf(proposed))
                inbox.onReset = { RepositoryResult.Content(proposed) }
                val vm = viewModel(inbox)
                vm.onAction(InboxAction.OpenPicker("a", "project"))
                vm.onAction(InboxAction.Pick("a", "project", pick))
                runCurrent()

                vm.onAction(InboxAction.Reset("a"))
                runCurrent()
                assertEquals(expected, vm.target()?.project?.id, "$expected after $pick")
                approve(vm)

                val confirmed = listOfNotNull(expected?.let { "confirm a v0 s1/$it" })
                assertEquals(confirmed, decisions.calls, "$expected after $pick")
                vm.close()
            }
        }
    }

    @Test fun `a reset takes the refusal back and a failed one changes nothing`() = runTest(dispatcher) {
        for (works in listOf(true, false)) {
            val proposed = proposing(card(), "g1")
            val inbox = ScriptedInbox(stackOf(proposed))
            inbox.onReset = { if (works) RepositoryResult.Content(card()) else OFFLINE_EDIT }
            decisions.onConfirm = { refused(InboxSpaceRefusal.MODULE_OFF) }
            val vm = viewModel(inbox)
            approve(vm)

            vm.onAction(InboxAction.Reset("a"))
            runCurrent()

            assertEquals(if (works) null else HOME, vm.target())
            assertEquals(if (works) null else InboxSpaceRefusal.MODULE_OFF, vm.top().refusal)
            vm.close()
        }
    }

    @Test fun `a destination picked while a write is refused stays`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val inbox = ScriptedInbox(stackOf(proposing(card(), "g1")))
        inbox.onEdit = { _, _ ->
            gate.await()
            OFFLINE_EDIT
        }
        val vm = viewModel(inbox)
        choosePersonal(vm)
        vm.onAction(InboxAction.Pick("a", "project", "g0"))

        gate.complete(Unit)
        runCurrent()

        assertEquals("g0", vm.target()?.project?.id)
        vm.close()
    }

    @Test fun `the proposed project picked again after a personal one stays through a refresh`() =
        runTest(dispatcher) {
            val stacks = arrayOf(stackOf(proposing(card(), "g1")), stackOf(proposing(card(), "p1")))
            val vm = viewModel(ScriptedInbox(*stacks))
            choosePersonal(vm)
            runCurrent()
            chooseGarden(vm)

            vm.onAction(InboxAction.Refresh)
            runCurrent()

            assertEquals(HOME, vm.target())
            vm.close()
        }

    @Test fun `a shared project the person picked stays through a new computation`() = runTest(dispatcher) {
        for (card in listOf(card(), cardOf(InboxCardKind.EVENT))) {
            val vm = viewModel(ScriptedInbox(stackOf(card), stackOf(proposing(card, "g0"))))
            vm.onAction(InboxAction.OpenPicker("a", "project"))
            chooseGarden(vm)
            runCurrent()

            vm.onAction(InboxAction.Refresh)
            runCurrent()

            assertEquals(HOME, vm.target())
            vm.close()
        }
    }

    @Test fun `a card Semp computes into a shared project starts there`() = runTest(dispatcher) {
        val card = cardOf(InboxCardKind.EVENT)
        val vm = viewModel(ScriptedInbox(stackOf(card), stackOf(proposing(card, "g1"))))
        assertNull(vm.target())

        vm.onAction(InboxAction.Refresh)
        runCurrent()

        assertEquals(HOME, vm.target())
        vm.close()
    }

    @Test fun `ownership lost while the picker is open takes option and destination away`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedInbox(stackOf(card(), cardOf(InboxCardKind.EVENT).copy(id = "b"))))
        chooseGarden(vm)
        vm.onAction(InboxAction.OpenPicker("a", "project"))
        assertTrue(vm.options().orEmpty().any { it.first == "g1" })

        projects.listed = emptyList()
        vm.onAction(InboxAction.Refresh)
        runCurrent()

        assertNull(vm.target())
        assertEquals(listOf("p1" to false, null to false), vm.options())
        assertTrue(vm.state.value.cards[1].groups.flatMap { it.fields }.none { it.key == "project" })
        vm.close()
    }

    @Test fun `a picker whose field is gone does not come back with it`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedInbox(stackOf(cardOf(InboxCardKind.EVENT))))
        vm.onAction(InboxAction.OpenPicker("a", "project"))
        val owned = projects.listed

        for (shared in listOf(emptyList(), owned)) {
            projects.listed = shared
            vm.onAction(InboxAction.Refresh)
            runCurrent()
        }

        assertNull(vm.state.value.picker)
        vm.close()
    }
}
