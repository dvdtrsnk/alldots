package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.core.TasksTab
import cz.alldots.app.core.TimelineVisibility
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.TaskList
import cz.alldots.app.domain.TaskLists
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val YESTERDAY = "2026-10-15"
private const val TOMORROW = "2026-10-20"

@OptIn(ExperimentalCoroutinesApi::class)
class TasksSharedProjectsTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val shared = SharedProjectsFixture(fake)
    private val lost = MutableSharedFlow<String>(extraBufferCapacity = 1)
    private val tenants = ItemTenants()
    private val effects = mutableListOf<TasksEffect>()

    private fun TestScope.tasks(tab: TasksTab = TasksTab.TODAY, me: String? = "u1"): TasksViewModel {
        val vm = fake.factory(
            lists = shared.lists,
            tenants = tenants,
            me = { me },
            directoryOf = shared::directoryOf,
            lostSpaces = lost,
        ).tasksViewModel({ WORK_TODAY }, TasksStart(tab))
        backgroundScope.launch { vm.effects.collect { effects += it } }
        runCurrent()
        return vm
    }

    private fun TasksViewModel.rows() = state.value.groups.flatMap { it.rows }
    private fun TasksViewModel.ids() = rows().map { it.id }

    private fun sample(project: cz.alldots.app.core.ProjectRef, mine: List<String>): List<WorkItem> {
        val parent = aTask("parent", project = project, assignees = mine)
        return listOf(
            parent.copy(manualOrder = 2.0),
            aTask("sub", project = project, assignees = mine).copy(parent = EntityRef("parent", "Task parent")),
            aTask("late", date = YESTERDAY, project = project, assignees = mine),
            aTask("repeats", project = project, assignees = mine).copy(repeat = TaskRepeat.DAILY),
            aTask("first", project = project, assignees = mine).copy(manualOrder = 1.0),
            aTask("done", status = TaskStatus.DONE, project = project, assignees = mine),
            aTask("later", date = TOMORROW, project = project, assignees = mine),
        )
    }

    @Test fun `the same tasks look the same once their project is shared`() = runTest(dispatcher) {
        listOf(TasksTab.TODAY, TasksTab.PLANNED, TasksTab.ALL).forEach { tab ->
            shared.tasks = sample(SHARED_PROJECT.copy(spaceId = null, isShared = false), emptyList())
            val personal = tasks(tab)
            val before = personal.state.value
            shared.tasks = sample(SHARED_PROJECT, listOf("u1")).map { it.inSpace() }
            val after = tasks(tab).state.value

            fun TasksState.plain() = groups.map { group ->
                group.kind to group.rows.map { it.copy(spaceId = null, projectShared = false, assignees = emptyList()) }
            }
            assertEquals(before.plain(), after.plain(), "$tab")
            assertEquals(before.openCount, after.openCount, "$tab")
            assertEquals(setOf("s1"), after.groups.flatMap { it.rows }.map { it.spaceId }.toSet())
            assertTrue(after.groups.flatMap { it.rows }.all { it.projectShared })
        }
    }

    @Test fun `today and planned hold the tasks of the person and of nobody, all holds every one`() =
        runTest(dispatcher) {
            val cases = listOf(
                "nobody" to emptyList(),
                "mine" to listOf("u1"),
                "both" to listOf("u1", "u2"),
                "theirs" to listOf("u2"),
            )
            listOf(WORK_TODAY, YESTERDAY, TOMORROW).forEach { date ->
                shared.tasks = cases.map { (id, who) ->
                    aTask(id, date = date, project = SHARED_PROJECT, assignees = who).inSpace()
                }
                val tab = if (date == TOMORROW) TasksTab.PLANNED else TasksTab.TODAY

                assertEquals(setOf("nobody", "mine", "both"), tasks(tab).ids().toSet(), date)
                val all = tasks(TasksTab.ALL)
                assertEquals(setOf("nobody", "mine", "both", "theirs"), all.ids().toSet(), date)
                assertEquals(listOf("u2"), all.rows().first { it.id == "theirs" }.assignees.map { it.userId })
            }
        }

    @Test fun `the person's own choice of their day overrules the assignees`() = runTest(dispatcher) {
        val parent = aTask("theirs", project = SHARED_PROJECT, assignees = listOf("u2")).inSpace()
        shared.tasks = listOf(
            parent,
            aTask("sub", project = SHARED_PROJECT).inSpace().copy(parent = EntityRef("theirs", "old title")),
            aTask("taken", project = SHARED_PROJECT, assignees = listOf("u2")).inSpace()
                .copy(timelineVisibility = TimelineVisibility.SHOWN),
            aTask("hidden", project = SHARED_PROJECT).inSpace().copy(timelineVisibility = TimelineVisibility.HIDDEN),
        )
        val today = tasks()

        assertEquals(setOf("sub", "taken"), today.ids().toSet())
        assertEquals(listOf("Task theirs"), today.rows().first { it.id == "sub" }.parentTrail)
        assertEquals(4, tasks(TasksTab.ALL).rows().size)
    }

    @Test fun `giving a task to somebody else takes it out of today and undo brings it back`() = runTest(dispatcher) {
        shared.tasks = listOf(aTask("t", project = SHARED_PROJECT, assignees = listOf("u1")).inSpace())
        val vm = tasks()
        val all = tasks(TasksTab.ALL)

        fake.onLoad = { _, _ -> RepositoryResult.Content(shared.tasks.single()) }

        vm.onAction(TasksAction.SetAssignees("t", listOf("u2")))
        assertTrue(vm.ids().isEmpty())
        assertEquals(0, vm.state.value.openCount)
        runCurrent()
        assertEquals(listOf<ItemChange>(ItemChange.Assignees(listOf("u2"))), fake.updates.map { it.second })
        shared.tasks = listOf(aTask("t", project = SHARED_PROJECT, assignees = listOf("u2"), version = "v2").inSpace())
        all.onAction(TasksAction.Refresh)
        runCurrent()
        assertEquals(listOf("t"), all.ids())

        fake.undo.undo()
        advanceUntilIdle()
        assertEquals(ItemChange.Assignees(listOf("u1")), fake.updates.last().second)
    }

    @Test fun `assignees are written to tasks of a shared project only`() = runTest(dispatcher) {
        shared.tasks = listOf(aTask("own", project = OWN_PROJECT))
        val vm = tasks(TasksTab.ALL)

        vm.onAction(TasksAction.SetAssignees("own", listOf("u2")))
        runCurrent()

        assertTrue(fake.updates.isEmpty())
    }

    @Test fun `the filter of the tasks assigned to the person`() = runTest(dispatcher) {
        shared.tasks = listOf(
            aTask("nobody", project = SHARED_PROJECT).inSpace(),
            aTask("mine", project = SHARED_PROJECT, assignees = listOf("u1")).inSpace(),
        )
        val vm = tasks()
        assertTrue(vm.state.value.offersAssignedToMe)

        vm.onAction(TasksAction.SetAssignedToMeOnly(true))
        assertEquals(listOf("mine"), vm.ids())
        assertTrue(vm.state.value.filterActive)
        vm.onAction(TasksAction.SetAssignees("mine", listOf("u2")))
        assertTrue(vm.ids().isEmpty())
        vm.onAction(TasksAction.ClearFilters)
        assertEquals(listOf("nobody"), vm.ids())
    }

    @Test fun `without a shared project no filter is offered and nothing is narrowed`() = runTest(dispatcher) {
        val own = SharedProjectsFixture(fake, listOf(OWN_PROJECT))
        own.tasks = listOf(aTask("own", project = OWN_PROJECT))
        val vm = fake.factory(lists = own.lists, me = { "u1" }).tasksViewModel({ WORK_TODAY }, TasksStart())
        runCurrent()

        vm.onAction(TasksAction.SetAssignedToMeOnly(true))

        assertEquals(false, vm.state.value.offersAssignedToMe)
        assertEquals(false, vm.state.value.assignedToMeOnly)
        assertEquals(listOf("own"), vm.state.value.groups.flatMap { it.rows }.map { it.id })
    }

    @Test fun `a lost project's rows leave at once and an unanswered project is named`() = runTest(dispatcher) {
        shared.tasks = listOf(aTask("own", project = OWN_PROJECT), aTask("t", project = SHARED_PROJECT).inSpace())
        shared.unavailable = listOf("Klub")
        val vm = tasks()
        assertEquals(listOf("Klub"), vm.state.value.unavailableProjects)

        shared.tasks = listOf(aTask("own", project = OWN_PROJECT))
        lost.tryEmit("s1")
        runCurrent()

        assertEquals(listOf("own"), vm.ids())
    }

    @Test fun `a viewer's task takes nothing but a new place in the order`() = runTest(dispatcher) {
        shared.tasks = listOf(
            aTask("v", project = READ_ONLY_PROJECT).inSpace("s2"),
            aTask("own", project = OWN_PROJECT),
        )
        val vm = tasks()
        val row = vm.rows().first { it.id == "v" }
        assertTrue(row.readOnly)
        assertFalse(vm.rows().first { it.id == "own" }.readOnly)
        assertEquals(false, row.canDelete)

        vm.onAction(TasksAction.ToggleDone("v"))
        vm.onAction(TasksAction.Rename("v", "X"))
        vm.onAction(TasksAction.DeleteTask("v"))
        vm.onAction(TasksAction.MoveToProject("v", OWN_PROJECT.id))
        runCurrent()
        assertTrue(fake.updates.isEmpty())
        assertTrue(fake.deleted.isEmpty())

        vm.onAction(TasksAction.MoveTask("v", TaskSectionKind.TODAY, null, "own", null))
        runCurrent()
        assertTrue(fake.updates.isNotEmpty())
        assertTrue(fake.updates.all { (it.second as ItemChange.Arrange).schedule == null })
    }

    @Test fun `a task goes under a task of the same tenant only`() = runTest(dispatcher) {
        shared.tasks = listOf(
            aTask("own", project = OWN_PROJECT).copy(manualOrder = 1.0),
            aTask("shared", project = SHARED_PROJECT).inSpace().copy(manualOrder = 2.0),
        )
        val vm = tasks()

        assertTrue(vm.rows().all { it.nestTargets.isEmpty() && !it.canIndent })
        vm.onAction(TasksAction.MoveTask("shared", TaskSectionKind.TODAY, null, null, "own"))
        runCurrent()
        assertTrue(fake.updates.none { it.second is ItemChange.Parent })
    }

    @Test fun `ticking, renaming and deleting a shared task keep its tenant`() = runTest(dispatcher) {
        shared.tasks = listOf(aTask("t", project = SHARED_PROJECT).inSpace())
        tenants.learn(listOf("t"), Tenant.Space("s1"))
        val vm = tasks()

        vm.onAction(TasksAction.Rename("t", "New"))
        runCurrent()
        assertEquals("s1", vm.rows().single().spaceId)
        vm.onAction(TasksAction.ToggleDone("t"))
        runCurrent()
        vm.onAction(TasksAction.DeleteTask("t"))
        runCurrent()
        assertEquals(listOf("t"), fake.deleted)
        fake.undo.undo()
        advanceUntilIdle()
        assertEquals(listOf("t"), fake.restored)
    }

    @Test fun `a new task goes to the tenant of its project and names whom the person chose`() = runTest(dispatcher) {
        val cases = listOf(
            Triple(SHARED_PROJECT.id, null, Tenant.Space("s1") to null),
            Triple(SHARED_PROJECT.id, listOf("u1", "u2"), Tenant.Space("s1") to listOf("u1", "u2")),
            Triple(SHARED_PROJECT.id, emptyList(), Tenant.Space("s1") to emptyList()),
            Triple(OWN_PROJECT.id, listOf("u2"), Tenant.Personal to null),
            Triple(null, null, Tenant.Personal to null),
        )
        val vm = tasks()
        cases.forEach { (project, chosen, expected) ->
            fake.created.clear()
            fake.onCreate = { task -> RepositoryResult.Content(aTask("new").copy(tenant = task.tenant)) }

            vm.onAction(TasksAction.Add("New", "", WORK_TODAY, null, project, false, false, chosen))
            runCurrent()

            val created = fake.created.single()
            assertEquals(expected.first, created.tenant)
            assertEquals(expected.second, created.assignees)
        }
    }

    @Test
    fun `a new shared task without a choice is the person's at once and after the answer`() = runTest(dispatcher) {
        fake.onCreate = { task ->
            val made = aTask("new", project = SHARED_PROJECT).copy(tenant = task.tenant)
            shared.tasks = listOf(made)
            RepositoryResult.Content(made)
        }
        val vm = tasks()
        vm.onAction(TasksAction.SetAssignedToMeOnly(true))

        vm.onAction(TasksAction.Add("New", "", WORK_TODAY, null, SHARED_PROJECT.id, false, true))
        runCurrent()

        assertEquals(listOf("new"), vm.ids())
        assertEquals(listOf("Jana"), vm.rows().single().assignees.map { it.name })
        assertEquals(listOf<TasksEffect>(TasksEffect.OpenDetails("new", "s1")), effects)
    }

    @Test fun `a task added while its project is not known is added and opens where it was made`() =
        runTest(dispatcher) {
            // The repository names the space the server made the task in.
            fake.onCreate = { RepositoryResult.Content(aTask("new").inSpace()) }
            shared.tasks = listOf(aTask("new").inSpace())
            val vm = tasks()

            vm.onAction(TasksAction.Add("New", "", WORK_TODAY, null, "unknown", false, false))
            vm.onAction(TasksAction.Add("New", "", WORK_TODAY, null, "unknown", false, true))
            runCurrent()

            assertEquals(listOf(Tenant.Personal, Tenant.Personal), fake.created.map { it.tenant })
            assertEquals(listOf(TasksEffect.Added, TasksEffect.OpenDetails("new", "s1")), effects)
            // A task made in a space without a choice of assignees is the person's until a read names others.
            assertEquals(listOf("u1"), vm.rows().single { it.id == "new" }.assignees.map { it.userId })
        }

    @Test fun `a task for a project the person can only read is refused`() = runTest(dispatcher) {
        val vm = tasks()

        vm.onAction(TasksAction.Add("New", "", WORK_TODAY, null, READ_ONLY_PROJECT.id, false, false))
        runCurrent()

        assertTrue(fake.created.isEmpty())
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
        assertNull(effects.filterIsInstance<TasksEffect.Added>().firstOrNull())
        assertEquals(1, effects.filterIsInstance<TasksEffect.AddRefused>().size)
    }

    @Test fun `the details of an unknown task open in the tenant that holds it`() = runTest(dispatcher) {
        tenants.learn(listOf("x"), Tenant.Space("s1"))
        val vm = tasks()

        vm.onAction(TasksAction.OpenDetails("x"))
        runCurrent()

        assertEquals(listOf<TasksEffect>(TasksEffect.OpenDetails("x", "s1")), effects)
    }

    @Test fun `the list of one space keeps what is not in the person's day`() = runTest(dispatcher) {
        fake.onTasks = { RepositoryResult.Content(listOf(aTask("theirs", assignees = listOf("u2")))) }
        val vm = fake.factory(accessAs(SpaceRole.EDITOR), directoryOf()).tasksViewModel({ WORK_TODAY }, TasksStart())
        runCurrent()

        assertEquals(listOf("theirs"), vm.state.value.groups.flatMap { it.rows }.map { it.id })
    }

    @Test fun `a fresh catalog asked for is read even when a quiet load supersedes the one that asked`() =
        runTest(dispatcher) {
            var gate = CompletableDeferred(Unit)
            val slow = object : TaskLists {
                override suspend fun list(scope: TaskScope): RepositoryResult<TaskList> {
                    gate.await()
                    return shared.lists.list(scope)
                }
            }
            val spaceChanges = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
            val vm = fake.factory(lists = slow, spaceChanges = spaceChanges)
                .tasksViewModel({ WORK_TODAY }, TasksStart())
            runCurrent()
            val read = fake.catalogCalls

            gate = CompletableDeferred()
            fake.elsewhere.tryEmit(Unit)
            runCurrent()
            spaceChanges.tryEmit(Unit)
            runCurrent()
            val superseding = fake.catalogCalls
            gate.complete(Unit)
            runCurrent()

            // Both loads read the projects: the one that asked and the one that took its place.
            assertEquals(read + 2, superseding)
            assertEquals(TasksPhase.CONTENT, vm.state.value.phase)
        }

    @Test fun `a load that supersedes the first one shows its failure as the screen`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val failing = object : TaskLists {
            override suspend fun list(scope: TaskScope): RepositoryResult<TaskList> {
                gate.await()
                return RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
        }
        val vm = fake.factory(lists = failing, lostSpaces = lost).tasksViewModel({ WORK_TODAY }, TasksStart())
        runCurrent()

        lost.tryEmit("s1")
        runCurrent()
        gate.complete(Unit)
        runCurrent()

        assertEquals(TasksPhase.ERROR, vm.state.value.phase)
    }
}
