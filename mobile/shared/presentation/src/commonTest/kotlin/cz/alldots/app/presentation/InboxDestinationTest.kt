package cz.alldots.app.presentation

import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.InboxCardStatus
import cz.alldots.app.domain.InboxCondition
import cz.alldots.app.domain.InboxCreatedItem
import cz.alldots.app.domain.InboxInvalid
import cz.alldots.app.domain.InboxSpaceFit
import cz.alldots.app.domain.InboxValue
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Where an Inbox card goes: a shared project the person owns or the personal tenant, picked in its project field. */
@OptIn(ExperimentalCoroutinesApi::class)
class InboxDestinationTest : InboxSpaceFixture() {
    @Test fun `only a card that goes into a shared project gets a destination`() = runTest(dispatcher) {
        val owned = listOf(sharedProject(FAMILY, "g0"))
        val cases = listOf(
            Triple(owned, FIT, InboxDestinationState(HOME, listOf("People"), true, null)),
            Triple(owned, InboxSpaceFit(emptyList()), InboxDestinationState(HOME, emptyList(), false, null)),
            Triple(owned, null, null),
            Triple(listOf(sharedProject(TEAM, "v0")), FIT, null),
        )
        for ((shared, fit, destination) in cases) {
            projects.listed = shared
            val vm = viewModel(ScriptedInbox(stackOf(card(fit = fit))))
            assertNull(vm.top().destination)

            chooseGarden(vm)
            runCurrent()
            assertEquals(destination, vm.top().destination)
            vm.close()
        }
    }

    @Test fun `a card headed for a space lists what its editor does not show until it is personal again`() =
        runTest(dispatcher) {
            val relationship = created(
                "relationship",
                FieldValue.Choices(listOf("doctor")),
                "Relationship",
                PropertyKind.SELECT,
                listOf(PropertyOption("doctor", "Doctor", null)),
            )
            val name = created("name", FieldValue.Text("Jana"), "Name", PropertyKind.TITLE)
            val fit = fitCreating(
                listOf(
                    created("name", FieldValue.Text("Visit"), "Name", PropertyKind.TITLE),
                    created("date", FieldValue.Text("2026-10-17"), "Date", PropertyKind.DATE),
                    created("description", FieldValue.Text("Third floor"), "Description", PropertyKind.LONG_TEXT),
                    created("place", FieldValue.Text("Clinic"), "Place"),
                ),
                InboxCreatedItem(false, "People", "Jana", listOf(name, relationship)),
            )
            val vm = viewModel(ScriptedInbox(stackOf(card(fit = fit))))
            assertNull(vm.shared(), "A personal card lists nothing")

            chooseGarden(vm)
            val doctor = FieldContent.Choices(listOf(OptionView("doctor", "Doctor", null, null)))
            assertEquals(
                InboxSharedContent(
                    values = listOf(
                        InboxSharedValue("description", "Description", FieldContent.Text("Third floor")),
                        InboxSharedValue("place", "Place", FieldContent.Text("Clinic")),
                    ),
                    items = listOf(
                        InboxSharedItem(
                            "Jana",
                            "People",
                            listOf(InboxSharedValue("relationship", "Relationship", doctor)),
                        ),
                    ),
                    hasUnnamed = false,
                ),
                vm.shared(),
            )

            choosePersonal(vm)
            assertNull(vm.shared())
            vm.close()
        }

    @Test fun `the list holds each kind of value the card does not show and is absent when there is none`() =
        runTest(dispatcher) {
            val shown = created("name", FieldValue.Text("Visit"), "Name", PropertyKind.TITLE)
            val repeats = created("recurrence", null, "Recurrence", PropertyKind.OTHER)
            val unnamed = created("mystery", null)
            val jana = InboxCreatedItem(false, "People", "Jana", listOf(shown))
            val justJana = InboxSharedItem("Jana", "People", emptyList())
            val label = InboxSharedValue("recurrence", "Recurrence", FieldContent.Empty)
            val cases = listOf(
                InboxSpaceFit(emptyList()) to null,
                fitCreating(listOf(shown)) to null,
                fitCreating(listOf(shown, repeats)) to InboxSharedContent(listOf(label), emptyList(), false),
                fitCreating(listOf(shown, unnamed)) to InboxSharedContent(emptyList(), emptyList(), true),
                fitCreating(listOf(shown), jana) to InboxSharedContent(emptyList(), listOf(justJana), false),
                fitCreating(listOf(shown), jana.copy(values = listOf(shown, unnamed, unnamed))) to
                    InboxSharedContent(emptyList(), listOf(justJana), true),
            )
            for ((fit, shared) in cases) {
                val vm = headedForGarden(ScriptedInbox(stackOf(card(fit = fit))))
                assertEquals(shared, vm.shared())
                vm.close()
            }
        }

    @Test fun `the start is listed unless the field of the day shows a time`() = runTest(dispatcher) {
        val start = created("timeFrom", FieldValue.Text("10:00"), "Time from", PropertyKind.TIME)
        val timed = card(fit = fitCreating(listOf(start))).let { card ->
            val envelope = checkNotNull(card.envelope)
            card.copy(
                envelope = envelope.copy(properties = envelope.properties + ("timeFrom" to InboxValue.Text("10:00"))),
            )
        }
        val listed = InboxSharedContent(
            listOf(InboxSharedValue("timeFrom", "Time from", FieldContent.Clock("10:00"))),
            emptyList(),
            false,
        )
        val allDay = timed.copy(
            schema = timed.schema?.let { schema ->
                schema.copy(
                    groups = schema.groups.map { group ->
                        group.copy(
                            fields = group.fields.map {
                                it.copy(timeHiddenWhen = InboxCondition("allDay", InboxValue.Flag(true), false))
                            },
                        )
                    },
                )
            },
            userValues = mapOf("primary.allDay" to InboxValue.Flag(true)),
        )
        val timeless = card(fit = timed.space)
        val cases =
            listOf(timed to null, timeless to listed, timed.copy(schema = null) to listed, allDay to listed)
        for ((card, shared) in cases) {
            val vm = headedForGarden(ScriptedInbox(stackOf(card)))
            assertEquals(shared, vm.shared())
            vm.close()
        }
    }

    @Test fun `the list follows the next read of the stack`() = runTest(dispatcher) {
        val place = created("place", FieldValue.Text("Clinic"), "Place")
        val before = card(fit = fitCreating(listOf(place)))
        val after = card(fit = fitCreating(emptyList()))
        val vm = headedForGarden(ScriptedInbox(stackOf(before), stackOf(after)))
        assertEquals(listOf("Place"), vm.shared()?.values?.map { it.label })
        vm.onAction(InboxAction.Refresh)
        runCurrent()
        assertEquals(HOME, vm.target())
        assertNull(vm.shared())
        vm.close()
    }

    @Test fun `a refusal about the space shows on the card also when the person owns it no more`() =
        runTest(dispatcher) {
            decisions.onConfirm = {
                projects.listed = emptyList()
                refused(InboxSpaceRefusal.NOT_OWNER)
            }
            val vm = headedForGarden(ScriptedInbox(stackOf(card())))

            approve(vm)

            assertEquals(InboxSpaceRefusal.NOT_OWNER, vm.top().refusal)
            assertNull(vm.top().destination)
            assertTrue("project" in vm.fields())
            vm.close()
        }

    @Test fun `the field of the project stays with a destination and with an invalid project`() =
        runTest(dispatcher) {
            val invalid = card().copy(
                status = InboxCardStatus.INVALID,
                invalid = InboxInvalid("archived", "project", "Archived"),
            )
            val vm = headedForGarden(ScriptedInbox(stackOf(card()), stackOf(invalid)))
            assertTrue("project" in vm.fields())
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
            assertTrue("project" in vm.fields())
            vm.close()
        }
    }

    @Test fun `a lost space takes its destination and its options with it`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedInbox(stackOf(card(), card("b"))))
        chooseGarden(vm)
        vm.onAction(InboxAction.OpenPicker("b", "project"))
        runCurrent()

        projects.listed = emptyList()
        lost.emit("s1")
        runCurrent()

        assertNull(vm.target())
        assertEquals(listOf("p1", null), vm.state.value.picker?.options?.map { it.id })
        vm.close()
    }

    @Test fun `a read of the shared projects under way when one is lost does not bring it back`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        var reads = 0
        projects.step = {
            reads += 1
            if (reads == 1) {
                answersLate(gate, RepositoryResult.Content(listOf(sharedProject(FAMILY, "g0"))))()
            } else {
                RepositoryResult.Content(emptyList())
            }
        }
        val vm = viewModel(ScriptedInbox(stackOf(card())))
        lost.emit("s1")
        gate.complete(Unit)
        runCurrent()
        assertEquals(2, reads)
        vm.onAction(InboxAction.Pick("a", "project", "g1"))
        assertNull(vm.top().destination)
        vm.close()
    }

    @Test fun `shared projects that cannot be read again keep the ones shown`() = runTest(dispatcher) {
        val vm = headedForGarden(ScriptedInbox(stackOf(card())))
        projects.step = { OFFLINE }
        vm.onAction(InboxAction.Refresh)
        runCurrent()
        assertEquals(HOME, vm.target())
        vm.close()
    }
}
