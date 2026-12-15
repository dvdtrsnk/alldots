package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private val PARENT = ProjectRef("p-parent", "Parent project")
private val CHILD = ProjectRef("p-child", "Child project", parentId = "p-parent", ancestors = listOf("Parent project"))
private val OTHER = ProjectRef("p-other", "Other project")

/** The Tasks list of a project, which holds the tasks of the projects below it unless the person says otherwise. */
@OptIn(ExperimentalCoroutinesApi::class)
class TasksSubprojectsTest : MainDispatcherTest() {
    private val fake = FakeWork()

    init {
        fake.projectAnswer = RepositoryResult.Content(listOf(PARENT, CHILD, OTHER))
        fake.projectTreeAnswer = RepositoryResult.Content(
            ProjectTree.of(
                listOf(
                    ProjectNode("p-parent", "Parent project", null),
                    ProjectNode("p-child", "Child project", "p-parent"),
                    ProjectNode("p-other", "Other project", null),
                ),
            ),
        )
        fake.onTasks = {
            RepositoryResult.Content(
                listOf<WorkItem>(
                    aTask("parent", project = PARENT),
                    aTask("child", project = CHILD),
                    aTask("other", project = OTHER),
                    aTask("none"),
                ),
            )
        }
    }

    private fun tasks(start: TasksStart) = fake.factory().tasksViewModel({ WORK_TODAY }, start)

    private fun TasksViewModel.rows(): List<TaskRow> =
        state.value.groups.first { it.kind == TaskSectionKind.TODAY }.rows

    private fun TasksViewModel.ids() = rows().map { it.id }.sorted()

    @Test fun `the list of a project holds the tasks of its subprojects too`() = runTest(dispatcher) {
        val vm = tasks(TasksStart(projectId = "p-parent"))
        runCurrent()

        assertEquals(listOf("child", "parent"), vm.ids())
        assertTrue(vm.state.value.includeSubprojects)
        vm.close()
    }

    @Test fun `a task of a subproject is marked and a task of the project itself is not`() = runTest(dispatcher) {
        val vm = tasks(TasksStart(projectId = "p-parent"))
        runCurrent()

        assertEquals(mapOf("child" to true, "parent" to false), vm.rows().associate { it.id to it.fromSubproject })
        vm.close()
    }

    @Test fun `only this project leaves the tasks of the subprojects out`() = runTest(dispatcher) {
        val vm = tasks(TasksStart(projectId = "p-parent"))
        runCurrent()

        vm.onAction(TasksAction.SetIncludeSubprojects(false))

        assertEquals(listOf("parent"), vm.ids())
        assertFalse(vm.state.value.includeSubprojects)
        assertFalse(vm.rows().single().fromSubproject)
        vm.close()
    }

    @Test fun `choosing the subprojects again brings their tasks back`() = runTest(dispatcher) {
        val vm = tasks(TasksStart(projectId = "p-parent"))
        runCurrent()
        vm.onAction(TasksAction.SetIncludeSubprojects(false))

        vm.onAction(TasksAction.SetIncludeSubprojects(true))

        assertEquals(listOf("child", "parent"), vm.ids())
        vm.close()
    }

    @Test fun `a list that starts as only this project is not wider until the person says so`() =
        runTest(dispatcher) {
            val vm = tasks(TasksStart(projectId = "p-parent", includeSubprojects = false))
            runCurrent()

            assertEquals(listOf("parent"), vm.ids())
            assertFalse(vm.state.value.includeSubprojects)
            vm.close()
        }

    @Test fun `each project of the filter carries the names above it so same named projects can be told apart`() =
        runTest(dispatcher) {
            val vm = tasks(TasksStart())
            runCurrent()

            assertEquals(
                listOf("p-parent" to emptyList(), "p-child" to listOf("Parent project"), "p-other" to emptyList()),
                vm.state.value.projectOptions.map { it.id to it.ancestors },
            )
            vm.close()
        }

    @Test fun `the count of a project in the filter follows the subprojects it holds`() = runTest(dispatcher) {
        val vm = tasks(TasksStart())
        runCurrent()

        assertEquals(
            listOf("p-parent" to 2, "p-child" to 1, "p-other" to 1),
            vm.state.value.projectOptions.map { it.id to it.count },
        )
        assertEquals(4, vm.state.value.projectAllCount)

        vm.onAction(TasksAction.SetIncludeSubprojects(false))

        assertEquals(
            listOf("p-parent" to 1, "p-child" to 1, "p-other" to 1),
            vm.state.value.projectOptions.map { it.id to it.count },
        )
        vm.close()
    }

    @Test fun `a list that is not filtered to a project marks no task as from a subproject`() = runTest(dispatcher) {
        val vm = tasks(TasksStart())
        runCurrent()

        assertEquals(listOf("child", "none", "other", "parent"), vm.ids())
        assertTrue(vm.rows().none { it.fromSubproject })
        vm.close()
    }

    @Test fun `a task of the chosen project itself is not from a subproject even when the project has a parent`() =
        runTest(dispatcher) {
            val vm = tasks(TasksStart(projectId = "p-child"))
            runCurrent()

            assertEquals(listOf("child"), vm.ids())
            assertFalse(vm.rows().single().fromSubproject)
            vm.close()
        }

    @Test fun `clearing the filters leaves the choice of the subprojects as it is`() = runTest(dispatcher) {
        val vm = tasks(TasksStart(projectId = "p-parent"))
        runCurrent()
        vm.onAction(TasksAction.SetIncludeSubprojects(false))

        vm.onAction(TasksAction.ClearFilters)

        assertFalse(vm.state.value.includeSubprojects)
        assertEquals(4, vm.rows().size)
        vm.close()
    }

    @Test fun `a failed read of the project tree is an error with its kind`() = runTest(dispatcher) {
        fake.projectTreeAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

        val vm = tasks(TasksStart(projectId = "p-parent"))
        runCurrent()

        assertEquals(TasksPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        vm.close()
    }
}
