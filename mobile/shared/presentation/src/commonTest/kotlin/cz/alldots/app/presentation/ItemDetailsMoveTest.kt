package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The sheet of a task or event that moves between tenants. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsMoveTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val moves = FakeMoves()
    private val effects = mutableListOf<ItemDetailsEffect>()

    init {
        SharedProjectsFixture(fake)
    }

    private fun TestScope.open(item: WorkItem, own: Tenant): ItemDetailsViewModel {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
        val vm = fake.factory(choices = ProjectChoices(own, fake.catalog, moves))
            .itemDetailsViewModel(item.kind, item.id)
        backgroundScope.launch { vm.effects.collect { effects += it } }
        runCurrent()
        vm.onAction(ItemDetailsAction.LoadChoices)
        runCurrent()
        return vm
    }

    private data class Case(val from: Tenant, val project: ProjectRef?, val to: ProjectRef?, val kind: ItemKind)

    @Test fun `a task and an event move into, out of and between shared projects`() = runTest(dispatcher) {
        val space = Tenant.Space("s1")
        val cases = listOf(ItemKind.TASK, ItemKind.EVENT).flatMap { kind ->
            listOf(
                Case(Tenant.Personal, OWN_PROJECT, SHARED_PROJECT, kind),
                Case(space, SHARED_PROJECT, OWN_PROJECT, kind),
                Case(space, SHARED_PROJECT, null, kind),
                Case(space, SHARED_PROJECT, OTHER_SHARED, kind),
            )
        }
        cases.forEach { case ->
            effects.clear()
            moves.previews.clear()
            val item = aTask("t", project = case.project).copy(kind = case.kind, tenant = case.from)
            val vm = open(item, case.from)

            vm.onAction(ItemDetailsAction.SelectProject(case.to?.id))
            runCurrent()
            assertEquals(listOf<Pair<String, String?>>("t" to case.to?.id), moves.previews, "$case")
            vm.onAction(ItemDetailsAction.ConfirmMove)
            runCurrent()

            val moved = ItemDetailsEffect.Moved("t", case.to?.spaceId)
            assertEquals(listOf<ItemDetailsEffect>(moved), effects, "$case")
            // The sheet is left: a change reported now reads nothing, so it never says the item was deleted.
            fake.onLoad = { _, _ -> RepositoryResult.Failure(cz.alldots.app.core.FailureKind.NOT_FOUND) }
            fake.elsewhere.tryEmit(Unit)
            runCurrent()
            assertEquals(listOf<ItemDetailsEffect>(moved), effects, "$case")
            vm.close()
        }
    }

    @Test fun `a project of the same tenant stays an edit`() = runTest(dispatcher) {
        val vm = open(aTask("t", project = SHARED_PROJECT).inSpace(), Tenant.Space("s1"))

        vm.onAction(ItemDetailsAction.SelectProject(SHARED_SUBPROJECT.id))
        runCurrent()

        assertTrue(moves.previews.isEmpty())
        assertEquals(listOf<ItemChange>(ItemChange.Project(SHARED_SUBPROJECT.id)), fake.updates.map { it.second })
    }

    @Test fun `an event of a series moves the whole series`() = runTest(dispatcher) {
        val occurrence = aTask("e1", project = OWN_PROJECT)
            .copy(kind = ItemKind.EVENT, series = SeriesPlace("series", WORK_TODAY))
        val vm = open(occurrence, Tenant.Personal)

        vm.onAction(ItemDetailsAction.SelectProject(SHARED_PROJECT.id))
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("series" to SHARED_PROJECT.id), moves.previews)
    }

    @Test fun `an occurrence that is not stored is stored first and its answered id is moved`() = runTest(dispatcher) {
        val occurrence = aTask("t@2026-10-16", project = OWN_PROJECT, seriesId = "series")
        fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(id = "stored", version = "v2")) }
        val vm = open(occurrence, Tenant.Personal)

        vm.onAction(ItemDetailsAction.SelectProject(SHARED_PROJECT.id))
        runCurrent()

        assertEquals(listOf<ItemChange>(ItemChange.Project(OWN_PROJECT.id)), fake.updates.map { it.second })
        assertEquals(listOf<Pair<String, String?>>("stored" to SHARED_PROJECT.id), moves.previews)
    }

    @Test fun `the edits before the move go first and a failed one keeps the item`() = runTest(dispatcher) {
        val cases = listOf(true, false)
        cases.forEach { saved ->
            moves.previews.clear()
            fake.updates.clear()
            fake.onUpdate = { item, _ ->
                if (saved) {
                    RepositoryResult.Content(item)
                } else {
                    RepositoryResult.Failure(cz.alldots.app.core.FailureKind.UNAVAILABLE)
                }
            }
            val vm = open(aTask("t", project = OWN_PROJECT), Tenant.Personal)

            vm.onAction(ItemDetailsAction.SetTitle("New"))
            vm.onAction(ItemDetailsAction.SelectProject(SHARED_PROJECT.id))
            runCurrent()

            assertEquals(if (saved) 1 else 0, moves.previews.size, "saved $saved")
            assertEquals(1, fake.updates.size)
            vm.close()
        }
    }

    @Test fun `projects of every tenant are offered without those the person can only read`() = runTest(dispatcher) {
        fake.peopleAnswer = RepositoryResult.Content(listOf(cz.alldots.app.core.EntityRef("own-person", "Karel")))
        val vm = open(aTask("t", project = OWN_PROJECT), Tenant.Personal)

        assertEquals(
            listOf(OWN_PROJECT.id, SHARED_PROJECT.id, SHARED_SUBPROJECT.id, OTHER_SHARED.id),
            vm.state.value.projectChoices.map { it.id },
        )
        assertEquals(listOf("own-person"), vm.state.value.personChoices.map { it.id })
    }

    @Test fun `the reminder is offered only for a task in the person's day`() = runTest(dispatcher) {
        val cases = listOf(
            emptyList<String>() to true,
            listOf("u1") to true,
            listOf("u1", "u2") to true,
            listOf("u2") to false,
        )
        cases.forEach { (assignees, offered) ->
            fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t", assignees = assignees).inSpace()) }
            val vm = fake.factory(accessAs(cz.alldots.app.core.SpaceRole.EDITOR), directoryOf())
                .itemDetailsViewModel(ItemKind.TASK, "t")
            runCurrent()

            assertEquals(offered, vm.state.value.offersReminder, "$assignees")
            vm.close()
        }
    }

    @Test fun `the reminder follows the assignees and the switch of the day`() = runTest(dispatcher) {
        fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t", assignees = listOf("u1")).inSpace()) }
        fake.onUpdate = { item, change ->
            RepositoryResult.Content(
                when (change) {
                    is ItemChange.Assignees -> item.copy(assignees = change.userIds)
                    is ItemChange.InMyDay -> item.copy(
                        timelineVisibility = cz.alldots.app.core.TimelineVisibility.SHOWN,
                    )
                    else -> item
                },
            )
        }
        val vm = fake.factory(accessAs(cz.alldots.app.core.SpaceRole.EDITOR), directoryOf())
            .itemDetailsViewModel(ItemKind.TASK, "t")
        runCurrent()

        vm.onAction(ItemDetailsAction.SetAssignees(listOf("u2")))
        runCurrent()
        assertEquals(false, vm.state.value.offersReminder)
        vm.onAction(ItemDetailsAction.SetInMyDay(true))
        runCurrent()
        assertEquals(true, vm.state.value.offersReminder)
    }
}
