package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.core.TasksTab
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceTodayTasks
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What one space answers to the member's-day query and records of the writes made in it. */
private class FakeSpaceWork {
    var today: RepositoryResult<List<WorkItem>> = RepositoryResult.Content(emptyList())
    val askedFor = mutableListOf<String>()
    val updates = mutableListOf<Pair<String, ItemChange>>()

    val tasks = object : TaskRepository {
        override suspend fun tasks(scope: TaskScope, assignee: String?): RepositoryResult<List<WorkItem>> =
            RepositoryResult.Failure(FailureKind.UNAVAILABLE)

        override suspend fun create(task: NewTask): RepositoryResult<WorkItem> =
            RepositoryResult.Failure(FailureKind.UNAVAILABLE)

        override suspend fun todayOfMember(userId: String): RepositoryResult<List<WorkItem>> {
            askedFor += userId
            return today
        }
    }

    val items = object : ItemRepository {
        override suspend fun load(kind: ItemKind, id: String): RepositoryResult<WorkItem> =
            RepositoryResult.Failure(FailureKind.NOT_FOUND)

        // The repository of a space answers an item that names no space, as the HTTP one does.
        override suspend fun update(item: WorkItem, change: ItemChange, over: ItemChange?): RepositoryResult<WorkItem> {
            updates += item.id to change
            return RepositoryResult.Content(item.copy(version = "next", tenant = Tenant.Personal))
        }

        override suspend fun delete(kind: ItemKind, id: String): RepositoryResult<Unit> =
            RepositoryResult.Content(Unit)
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class TasksSpacesTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val spaces = FakeSpaces()
    private val family = FakeSpaceWork()
    private val team = FakeSpaceWork()
    private val lost = MutableSharedFlow<String>(extraBufferCapacity = 1)
    private val changed = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    private fun spaceTasks(me: String? = "u1") = SpaceTodayTasks(
        spaces,
        tasksOf = { if (it == FAMILY.id) family.tasks else team.tasks },
        itemsOf = { if (it == FAMILY.id) family.items else team.items },
        me = { me },
    )

    private fun tasks(me: String? = "u1") =
        fake.factory(spaces = spaceTasks(me), lostSpaces = lost, spaceChanges = changed)
            .tasksViewModel({ WORK_TODAY }, TasksStart())

    private fun spaceTask(id: String) = aTask(id, assignees = listOf("u1"))

    @Test fun `the today tab lists the tasks of each space below the personal ones in a section per space`() =
        runTest(dispatcher) {
            fake.onTasks = { RepositoryResult.Content(listOf(aTask("mine"))) }
            family.today = RepositoryResult.Content(listOf(spaceTask("f2"), spaceTask("f1")))
            team.today = RepositoryResult.Content(listOf(spaceTask("t1")))

            val vm = tasks()
            runCurrent()

            val state = vm.state.value
            assertEquals(listOf("mine"), state.groups.flatMap { it.rows }.map { it.id })
            assertEquals(listOf("Rodina", "Tým"), state.spaceGroups.map { it.spaceName })
            assertEquals(listOf("f2", "f1"), state.spaceGroups[0].rows.map { it.id })
            assertEquals(listOf(FAMILY.id, FAMILY.id), state.spaceGroups[0].rows.map { it.spaceId })
            assertEquals(listOf(false, true), state.spaceGroups.map { it.readOnly })
            assertEquals(listOf(true), state.groups.flatMap { it.rows }.map { it.canDelete })
            assertEquals(listOf(false, false), state.spaceGroups[0].rows.map { it.canDelete })
            assertEquals(listOf("u1"), family.askedFor)
            assertTrue(state.unavailableSpaces.isEmpty())
        }

    @Test fun `a space that fails is named and left out while the others show`() = runTest(dispatcher) {
        family.today = RepositoryResult.Content(listOf(spaceTask("f1")))
        team.today = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

        val vm = tasks()
        runCurrent()

        assertEquals(listOf("Rodina"), vm.state.value.spaceGroups.map { it.spaceName })
        assertEquals(listOf("Tým"), vm.state.value.unavailableSpaces)
    }

    @Test fun `a space the person lost takes its rows and its notice away`() = runTest(dispatcher) {
        family.today = RepositoryResult.Content(listOf(spaceTask("f1")))
        team.today = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val vm = tasks()
        runCurrent()

        lost.tryEmit(FAMILY.id)
        runCurrent()
        lost.tryEmit(TEAM.id)
        runCurrent()

        assertTrue(vm.state.value.spaceGroups.isEmpty())
        assertTrue(vm.state.value.unavailableSpaces.isEmpty())
    }

    @Test fun `no space is listed on another tab or without a signed in person`() = runTest(dispatcher) {
        family.today = RepositoryResult.Content(listOf(spaceTask("f1")))

        val anonymous = tasks(me = null)
        runCurrent()
        assertTrue(anonymous.state.value.spaceGroups.isEmpty())

        val planned = tasks()
        runCurrent()
        planned.onAction(TasksAction.SelectTab(TasksTab.PLANNED))
        runCurrent()
        assertTrue(planned.state.value.spaceGroups.isEmpty())
    }

    @Test fun `a task of a space is completed in its space and registers no undo`() = runTest(dispatcher) {
        family.today = RepositoryResult.Content(listOf(spaceTask("f1")))
        val vm = tasks()
        runCurrent()

        val recorded = mutableListOf<UndoKind>()
        val collecting = launch { fake.undo.recorded.collect { recorded += it } }
        vm.onAction(TasksAction.ToggleDone("f1"))
        runCurrent()

        assertEquals(listOf("f1"), family.updates.map { it.first })
        assertEquals(ItemChange.Done(true), family.updates.single().second)
        assertTrue(fake.updates.isEmpty())
        assertTrue(team.updates.isEmpty())
        assertTrue(recorded.isEmpty())
        collecting.cancel()
    }

    @Test fun `every change of a task of a space is written in its space also after a reload of the old version`() =
        runTest(dispatcher) {
            listOf(false, true).forEach { reloads ->
                family.updates.clear()
                family.today = RepositoryResult.Content(listOf(spaceTask("f1")))
                fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.NOT_FOUND) }
                val recorded = mutableListOf<UndoKind>()
                val collecting = launch { fake.undo.recorded.collect { recorded += it } }
                val vm = tasks()
                runCurrent()

                vm.onAction(TasksAction.ToggleDone("f1"))
                runCurrent()
                if (reloads) {
                    changed.tryEmit(Unit)
                    runCurrent()
                }
                vm.onAction(TasksAction.FlagTask("f1", true))
                runCurrent()

                assertEquals(
                    listOf("f1" to ItemChange.Done(true), "f1" to ItemChange.Flagged(true)),
                    family.updates,
                    "reloads=$reloads",
                )
                assertTrue(fake.updates.isEmpty())
                assertNull(vm.state.value.notice)
                assertTrue(recorded.isEmpty())
                collecting.cancel()
                vm.close()
            }
        }

    @Test fun `a personal task and one on the space's own tasks screen record their undo`() = runTest(dispatcher) {
        listOf(null, SpaceAccess { SpaceRole.EDITOR }).forEach { access ->
            fake.updates.clear()
            fake.onTasks = { RepositoryResult.Content(listOf(aTask("a"))) }
            val recorded = mutableListOf<UndoKind>()
            val collecting = launch { fake.undo.recorded.collect { recorded += it } }
            val vm = (if (access == null) fake.factory(spaces = spaceTasks()) else fake.factory(access))
                .tasksViewModel({ WORK_TODAY }, TasksStart())
            runCurrent()

            vm.onAction(TasksAction.ToggleDone("a"))
            runCurrent()

            assertEquals(1, fake.updates.size)
            assertEquals(1, recorded.size, "inSpace=${access != null}")
            collecting.cancel()
            vm.close()
        }
    }

    @Test fun `the rows of a viewer do not change`() = runTest(dispatcher) {
        team.today = RepositoryResult.Content(listOf(spaceTask("t1")))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.ToggleDone("t1"))
        vm.onAction(TasksAction.Rename("t1", "Other"))
        runCurrent()

        assertTrue(team.updates.isEmpty())
        assertTrue(fake.updates.isEmpty())
    }

    @Test fun `a task of a space opens in its space and a personal one in none`() = runTest(dispatcher) {
        fake.onTasks = { RepositoryResult.Content(listOf(aTask("mine"))) }
        family.today = RepositoryResult.Content(listOf(spaceTask("f1")))
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.OpenDetails("f1"))
        vm.onAction(TasksAction.OpenDetails("mine"))
        val opened = mutableListOf<TasksEffect>()
        val collecting = launch { vm.effects.collect { opened += it } }
        runCurrent()

        assertEquals(
            listOf<TasksEffect>(TasksEffect.OpenDetails("f1", FAMILY.id), TasksEffect.OpenDetails("mine", null)),
            opened,
        )
        collecting.cancel()
        vm.close()
    }

    @Test fun `a change the server reports in a space loads the today tab again`() = runTest(dispatcher) {
        family.today = RepositoryResult.Content(listOf(spaceTask("f1")))
        val vm = tasks()
        runCurrent()
        family.today = RepositoryResult.Content(listOf(spaceTask("f1"), spaceTask("f3")))

        changed.tryEmit(Unit)
        runCurrent()

        assertEquals(listOf("f1", "f3"), vm.state.value.spaceGroups.single().rows.map { it.id })
    }

    @Test fun `a change the server reports in a space leaves another tab alone`() = runTest(dispatcher) {
        family.today = RepositoryResult.Content(listOf(spaceTask("f1")))
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.SelectTab(TasksTab.PLANNED))
        runCurrent()
        val loads = fake.taskQueries.size

        changed.tryEmit(Unit)
        runCurrent()

        assertEquals(loads, fake.taskQueries.size)
        assertTrue(vm.state.value.spaceGroups.isEmpty())
    }

    @Test fun `the tenant of a listed task is its space`() = runTest(dispatcher) {
        family.today = RepositoryResult.Content(listOf(spaceTask("f1")))

        val read = spaceTasks().today()

        assertEquals(Tenant.Space(FAMILY.id), (read.first().tasks as RepositoryResult.Content).value.single().tenant)
    }

    @Test fun `a drag in the personal list writes no task of a space and is undone`() = runTest(dispatcher) {
        val section = TaskSectionKind.TODAY
        val moves = listOf(
            TasksAction.MoveTask("a", section, afterTaskId = "b", beforeTaskId = null, ontoTaskId = null),
            TasksAction.MoveTasks(listOf("a"), section, afterTaskId = "b", beforeTaskId = null, ontoTaskId = null),
        )
        (moves + TasksAction.Batch(moves.take(1))).forEach { move ->
            fake.updates.clear()
            fake.onTasks = {
                RepositoryResult.Content(listOf(aTask("a").copy(manualOrder = 1.0), aTask("b").copy(manualOrder = 2.0)))
            }
            family.today = RepositoryResult.Content(listOf(spaceTask("f1").copy(title = "Z", manualOrder = 2.0)))
            val recorded = mutableListOf<UndoKind>()
            val collecting = launch { fake.undo.recorded.collect { recorded += it } }
            val vm = tasks()
            runCurrent()

            vm.onAction(move)
            runCurrent()

            assertEquals(setOf("a"), fake.updates.map { it.first.id }.toSet(), "$move")
            assertTrue(family.updates.isEmpty(), "$move")
            assertEquals(1, recorded.size, "$move")
            collecting.cancel()
            vm.close()
        }
    }

    @Test fun `tasks dragged together with one of a space follow each other`() = runTest(dispatcher) {
        fake.onTasks = {
            RepositoryResult.Content(
                listOf(
                    aTask("a", date = "2027-03-01").copy(manualOrder = 1.0),
                    aTask("p1").copy(manualOrder = 1.0),
                    aTask("p2").copy(manualOrder = 2.0),
                ),
            )
        }
        family.today = RepositoryResult.Content(listOf(spaceTask("f1")))
        val vm = tasks()
        runCurrent()

        val dragged = listOf("p1", "f1", "p2")
        vm.onAction(TasksAction.MoveTasks(dragged, TaskSectionKind.LATER, "a", beforeTaskId = null, ontoTaskId = null))
        runCurrent()

        val days = fake.updates.associate { (item, change) ->
            item.id to (change as ItemChange.Arrange).schedule?.date.toString()
        }
        assertEquals(mapOf("p1" to "2027-03-01", "p2" to "2027-03-01"), days)
        assertTrue(family.updates.isEmpty())
        vm.close()
    }
}
