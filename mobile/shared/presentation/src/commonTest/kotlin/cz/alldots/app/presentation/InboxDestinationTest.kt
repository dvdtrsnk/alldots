package cz.alldots.app.presentation

import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.core.ProjectRef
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

/** The choice of where an Inbox card goes: a project of a space the person owns or the personal tenant. */
@OptIn(ExperimentalCoroutinesApi::class)
class InboxDestinationTest : InboxSpaceFixture() {
    @Test fun `only a card that may go there and an owner of a space get a destination`() = runTest(dispatcher) {
        val cases = listOf(
            Triple(listOf(FAMILY, TEAM), FIT, InboxDestinationState(null, listOf("People"), true, null)),
            Triple(listOf(FAMILY), InboxSpaceFit(emptyList()), InboxDestinationState(null, emptyList(), false, null)),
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

            vm.onAction(InboxAction.OpenDestinations("a"))
            vm.onAction(InboxAction.PickSpace(null))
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
}
