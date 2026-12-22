package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

@OptIn(ExperimentalCoroutinesApi::class)
class TasksBulkTest : MainDispatcherTest() {
    private val fake = FakeWork()

    private fun open(vararg items: WorkItem): TasksViewModel {
        fake.onTasks = { RepositoryResult.Content(items.toList()) }
        fake.onLoad = { _, id -> RepositoryResult.Content(items.first { it.id == id }) }
        return fake.factory().tasksViewModel({ WORK_TODAY }, TasksStart())
    }

    private fun ordered(id: String, order: Double) = aTask(id).copy(manualOrder = order)

    private fun TasksViewModel.shown() =
        state.value.groups.first { it.kind == TaskSectionKind.TODAY }.rows.map { it.id to it.depth }

    @Test fun `tasks deleted together are offered back and restored as one step`() = runTest(dispatcher) {
        val child = aTask("child").copy(parent = EntityRef("a", "Task a"))
        val vm = open(aTask("a"), child, aTask("b"), aTask("c"))
        runCurrent()

        // The answer of the fake still holds the tasks, so the list is compared before it is read again.
        fake.onTasks = { RepositoryResult.Content(listOf(aTask("c"))) }
        vm.onAction(TasksAction.DeleteTasks(listOf("a", "child", "b")))
        assertEquals(listOf("c" to 0), vm.shown())
        runCurrent()

        assertEquals(listOf("a", "b"), fake.deleted)
        assertEquals(DeletedTask("a", "Task a", count = 3), vm.state.value.deleted)
        fake.undo.undo()
        runCurrent()
        assertEquals(listOf("a", "b"), fake.restored)
        assertNull(vm.state.value.deleted)
        vm.close()
    }

    @Test fun `a refused delete puts back only the tasks that were not deleted`() = runTest(dispatcher) {
        val vm = open(aTask("a"), aTask("b"), aTask("c"))
        runCurrent()
        fake.onDelete = { _, id ->
            if (id == "b") RepositoryResult.Failure(FailureKind.REJECTED) else RepositoryResult.Content(Unit)
        }

        vm.onAction(TasksAction.DeleteTasks(listOf("a", "b", "c")))
        runCurrent()

        assertEquals(listOf("b" to 0, "c" to 0), vm.shown())
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
        fake.undo.undo()
        runCurrent()
        assertEquals(listOf("a"), fake.restored)
        vm.close()
    }

    @Test fun `tasks dragged together follow each other and move back as one step`() = runTest(dispatcher) {
        val vm = open(ordered("a", 1.0), ordered("b", 2.0), ordered("c", 3.0), ordered("d", 4.0))
        runCurrent()

        vm.onAction(TasksAction.MoveTasks(listOf("a", "b"), TaskSectionKind.TODAY, "c", "d", null))
        assertEquals(listOf("c", "a", "b", "d"), vm.shown().map { it.first })
        advanceUntilIdle()
        val moves = fake.updates.map { (item, change) -> item.id to change }
        assertEquals(listOf("a" to ItemChange.Arrange(3.5), "b" to ItemChange.Arrange(3.75)), moves)

        fake.updates.clear()
        fake.undo.undo()
        advanceUntilIdle()
        assertEquals(
            listOf("b" to ItemChange.Arrange(2.0), "a" to ItemChange.Arrange(1.0)),
            fake.updates.map { (item, change) -> item.id to change },
        )
        vm.close()
    }

    @Test fun `tasks dropped onto a task become its subtasks in their order`() = runTest(dispatcher) {
        val vm = open(ordered("a", 1.0), ordered("b", 2.0), ordered("c", 3.0))
        runCurrent()

        vm.onAction(TasksAction.MoveTasks(listOf("a", "b"), TaskSectionKind.TODAY, null, null, "c"))

        assertEquals(listOf("c" to 0, "a" to 1, "b" to 1), vm.shown())
        vm.close()
    }

    @Test fun `a task dragged with its parent stays below it`() = runTest(dispatcher) {
        val child = ordered("child", 2.0).copy(parent = EntityRef("a", "Task a"))
        val vm = open(ordered("a", 1.0), child, ordered("b", 3.0))
        runCurrent()

        vm.onAction(TasksAction.MoveTasks(listOf("a", "child"), TaskSectionKind.TODAY, "b", null, null))

        assertEquals(listOf("b" to 0, "a" to 0, "child" to 1), vm.shown())
        vm.close()
    }

    @Test fun `a picker finds a project by its own name and by a name above it`() {
        val path = listOf("Rekonstrukce", "Kuchyň")
        assertEquals(true, ProjectPathSearch.matches(path, "KUCHYŇ"))
        assertEquals(true, ProjectPathSearch.matches(path, "rekon"))
        assertEquals(true, ProjectPathSearch.matches(path, " "))
        assertEquals(false, ProjectPathSearch.matches(path, "zahrada"))
    }
}
