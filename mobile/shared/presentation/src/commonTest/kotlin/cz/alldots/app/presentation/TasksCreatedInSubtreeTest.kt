package cz.alldots.app.presentation

import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private val PARENT = treeProject("p1", "Parent project")
private val CHILD = treeProject("p2", "Child project", parentId = "p1")
private val OTHER = treeProject("p3", "Other project")
private const val ADDED = "Change oil"

/**
 * A task added in the Tasks list of a project that has a subproject. It belongs to the project of the list the person
 * adds it in, whether the list holds the subprojects' tasks or only the project's own: never to a subproject of it and
 * never to two projects. It then shows in the lists it belongs in, the parent's among them when it is a subproject's,
 * and in no other.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class TasksCreatedInSubtreeTest : MainDispatcherTest() {
    private val server = SubtreeTaskServer(listOf(PARENT, CHILD, OTHER))
    private val work = FakeWork()
    private val opened = mutableListOf<TasksViewModel>()

    init {
        server.store("Parent task", listOf("p1"))
        server.store("Child task", listOf("p2"))
        server.store("Other task", listOf("p3"))
        work.projectAnswer = RepositoryResult.Content(server.tree.ids.mapNotNull(server.tree::refOf))
        work.projectTreeAnswer = RepositoryResult.Content(server.tree)
        work.onTasks = { RepositoryResult.Content(server.tasks.map(server::asWork)) }
        work.onCreate = { draft ->
            RepositoryResult.Content(server.asWork(server.store(draft.title, listOfNotNull(draft.projectId))))
        }
    }

    @AfterTest fun closeTheLists() = opened.forEach(TasksViewModel::close)

    private fun TestScope.open(projectId: String?, includeSubprojects: Boolean = true): TasksViewModel {
        val start = TasksStart(projectId = projectId, includeSubprojects = includeSubprojects)
        val list = work.factory().tasksViewModel({ WORK_TODAY }, start)
        opened += list
        runCurrent()
        return list
    }

    private fun TestScope.add(list: TasksViewModel) {
        list.onAction(TasksAction.Add(ADDED))
        runCurrent()
    }

    /** A list of [projectId] in which a task was added. */
    private fun TestScope.openAndAdd(projectId: String, includeSubprojects: Boolean = true): TasksViewModel {
        val list = open(projectId, includeSubprojects)
        add(list)
        return list
    }

    private fun TasksViewModel.rows() = state.value.groups.flatMap { it.rows }

    private fun TasksViewModel.titles() = rows().map { it.title }.sorted()

    private fun TasksViewModel.row(title: String) = rows().single { it.title == title }

    private fun addedTo(projectId: String?) = listOf(NewTask(ADDED, WORK_TODAY, projectId))

    private fun assertOneEdge(projectId: String) {
        assertEquals(listOf(ADDED), server.tasks.drop(STORED_BEFORE).map { it.title })
        assertEquals(listOf(projectId), server.tasks.last().projectIds)
        assertTrue(work.updates.isEmpty())
    }

    @Test fun `a task added to a parent whose list holds its subprojects is written to the parent alone`() =
        runTest(dispatcher) {
            val parent = open("p1")
            assertEquals(listOf("Child task", "Parent task"), parent.titles())

            add(parent)

            assertEquals(addedTo("p1"), work.created)
            assertOneEdge("p1")
        }

    @Test fun `the task added to the parent shows in its list as its own among the tasks of its subprojects`() =
        runTest(dispatcher) {
            val parent = openAndAdd("p1")

            assertEquals(listOf("Change oil", "Child task", "Parent task"), parent.titles())
            assertEquals(
                mapOf(ADDED to false, "Child task" to true, "Parent task" to false),
                parent.rows().associate { it.title to it.fromSubproject },
            )
            assertEquals("Parent project", parent.row(ADDED).projectTitle)
        }

    @Test fun `the task added to the parent is not in the list of its subproject`() = runTest(dispatcher) {
        openAndAdd("p1")

        assertEquals(listOf("Child task"), open("p2").titles())
    }

    @Test fun `the task added to the parent is in the list of the parent that leaves its subprojects out`() =
        runTest(dispatcher) {
            openAndAdd("p1")

            assertEquals(listOf("Change oil", "Parent task"), open("p1", includeSubprojects = false).titles())
        }

    @Test fun `a task added to a parent whose list leaves its subprojects out is written to the parent alone`() =
        runTest(dispatcher) {
            val parent = open("p1", includeSubprojects = false)
            assertEquals(listOf("Parent task"), parent.titles())

            add(parent)

            assertEquals(addedTo("p1"), work.created)
            assertOneEdge("p1")
            assertEquals(listOf("Change oil", "Parent task"), parent.titles())
        }

    @Test fun `a task added after the list was switched to only this project is the parent's and not a subproject's`() =
        runTest(dispatcher) {
            val parent = open("p1")
            parent.onAction(TasksAction.SetIncludeSubprojects(false))

            add(parent)

            assertEquals(addedTo("p1"), work.created)
            assertOneEdge("p1")
            assertEquals(listOf("Change oil", "Parent task"), parent.titles())

            parent.onAction(TasksAction.SetIncludeSubprojects(true))

            assertFalse(parent.row(ADDED).fromSubproject)
            assertEquals(listOf("Change oil", "Child task", "Parent task"), parent.titles())
        }

    @Test fun `a task added to a parent with only this project on is not in the list of its subproject`() =
        runTest(dispatcher) {
            openAndAdd("p1", includeSubprojects = false)

            assertEquals(listOf("Child task"), open("p2").titles())
        }

    @Test fun `a task added to a subproject is written to the subproject and not to its parent`() =
        runTest(dispatcher) {
            val child = open("p2")
            assertEquals(listOf("Child task"), child.titles())

            add(child)

            assertEquals(addedTo("p2"), work.created)
            assertOneEdge("p2")
        }

    @Test fun `the task added to a subproject shows in the list of the subproject as its own`() = runTest(dispatcher) {
        val child = openAndAdd("p2")

        assertEquals(listOf("Change oil", "Child task"), child.titles())
        assertTrue(child.rows().none { it.fromSubproject })
        assertEquals("Child project", child.row(ADDED).projectTitle)
    }

    @Test fun `the task added to a subproject shows in the list of the parent under the name of the subproject`() =
        runTest(dispatcher) {
            openAndAdd("p2")

            val parent = open("p1")

            assertEquals(listOf("Change oil", "Child task", "Parent task"), parent.titles())
            assertTrue(parent.row(ADDED).fromSubproject)
            assertEquals("Child project", parent.row(ADDED).projectTitle)
        }

    @Test fun `the task added to a subproject is not in the list of the parent that leaves its subprojects out`() =
        runTest(dispatcher) {
            openAndAdd("p2")

            assertEquals(listOf("Parent task"), open("p1", includeSubprojects = false).titles())
        }

    @Test fun `a task added to a subproject with only this project on belongs to the subproject alone`() =
        runTest(dispatcher) {
            val child = openAndAdd("p2", includeSubprojects = false)

            assertEquals(addedTo("p2"), work.created)
            assertOneEdge("p2")
            assertEquals(listOf("Change oil", "Child task"), child.titles())
            assertEquals(listOf("Parent task"), open("p1", includeSubprojects = false).titles())
            assertEquals(listOf("Change oil", "Child task", "Parent task"), open("p1").titles())
        }

    @Test fun `a task added after the list was filtered to a subproject is the subproject's`() = runTest(dispatcher) {
        val parent = open("p1")
        parent.onAction(TasksAction.SetProject("p2"))

        add(parent)

        assertEquals(addedTo("p2"), work.created)
        assertOneEdge("p2")
        assertEquals(listOf("Change oil", "Child task"), parent.titles())
    }

    @Test fun `a task added after the project filter was cleared belongs to no project, whatever its subprojects`() =
        runTest(dispatcher) {
            val parent = open("p1")
            parent.onAction(TasksAction.ClearFilters)

            add(parent)

            assertEquals(addedTo(null), work.created)
            assertEquals(emptyList(), server.tasks.last().projectIds)
            assertEquals(listOf("Child task", "Parent task"), open("p1").titles())
            assertEquals(listOf("Child task"), open("p2").titles())
        }

    private companion object {
        /** The tasks the server holds before any test adds one. */
        const val STORED_BEFORE = 3
    }
}
