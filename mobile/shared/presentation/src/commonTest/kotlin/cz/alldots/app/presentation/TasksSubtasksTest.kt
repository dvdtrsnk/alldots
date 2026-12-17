package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val TOMORROW = "2026-10-17"

/** A task [id] below the task [parent], on [date]. */
private fun aSubtask(id: String, parent: WorkItem, date: String? = WORK_TODAY): WorkItem =
    aTask(id, date = date).copy(parent = EntityRef(parent.id, parent.title))

@OptIn(ExperimentalCoroutinesApi::class)
class TasksSubtasksTest : MainDispatcherTest() {
    private val fake = FakeWork()

    private fun tasks() = fake.factory().tasksViewModel({ WORK_TODAY }, TasksStart())

    private fun content(vararg items: WorkItem) {
        fake.onTasks = { RepositoryResult.Content(items.toList()) }
    }

    private fun TasksViewModel.rows(kind: TaskSectionKind = TaskSectionKind.TODAY): List<TaskRow> =
        state.value.groups.firstOrNull { it.kind == kind }?.rows.orEmpty()

    private fun TasksViewModel.row(id: String): TaskRow = state.value.groups.flatMap { it.rows }.single { it.id == id }

    @Test fun `a subtask of a task of its group is shown right under it one level deeper`() = runTest(dispatcher) {
        val parent = aTask("p")
        val child = aSubtask("c", parent)
        val grandchild = aSubtask("g", child)
        content(child, aTask("other"), grandchild, parent)
        val vm = tasks()
        runCurrent()

        val rows = vm.rows()
        val parentAt = rows.indexOfFirst { it.id == "p" }
        assertEquals(listOf("p", "c", "g"), rows.subList(parentAt, parentAt + 3).map { it.id })
        assertEquals(listOf(0, 1, 2), rows.subList(parentAt, parentAt + 3).map { it.depth })
        assertEquals(listOf(true, true, false), rows.subList(parentAt, parentAt + 3).map { it.hasSubtasks })
        assertTrue(rows.all { it.parentTrail.isEmpty() })
        vm.close()
    }

    @Test fun `a subtask on another day is at the top of its own day with the tasks above it named`() =
        runTest(dispatcher) {
            val grandparent = aTask("gp", date = TOMORROW)
            val parent = aSubtask("p", grandparent, date = TOMORROW)
            val child = aSubtask("c", parent)
            val orphan = aTask("o").copy(parent = EntityRef("unloaded", "Not loaded"))
            content(grandparent, parent, child, orphan)
            val vm = tasks()
            runCurrent()

            assertEquals(0, vm.row("c").depth)
            assertEquals(listOf("Task gp", "Task p"), vm.row("c").parentTrail)
            assertEquals(listOf("Not loaded"), vm.row("o").parentTrail)
            vm.close()
        }

    @Test fun `a task can be indented only under a task above it on its level when neither repeats`() =
        runTest(dispatcher) {
            val first = aTask("a")
            content(
                first,
                aSubtask("a1", first),
                aTask("b"),
                aTask("c").copy(repeat = TaskRepeat.DAILY),
                aTask("d"),
            )
            val vm = tasks()
            runCurrent()

            val canIndent = vm.rows().associate { it.id to it.canIndent }
            assertEquals(mapOf("a" to false, "a1" to false, "b" to true, "c" to false, "d" to false), canIndent)
            assertEquals(listOf("a1"), vm.rows().filter { it.canOutdent }.map { it.id })
            vm.close()
        }

    @Test fun `a task can be dropped onto every task of its group but itself its subtasks and repeating ones`() =
        runTest(dispatcher) {
            val first = aTask("a")
            val child = aSubtask("a1", first)
            content(first, child, aSubtask("a2", child), aTask("r").copy(repeat = TaskRepeat.DAILY), aTask("b"))
            val vm = tasks()
            runCurrent()

            assertEquals(listOf("b"), vm.row("a").nestTargets)
            assertEquals(listOf("a", "b"), vm.row("a1").nestTargets)
            assertEquals(listOf("a", "a1", "b"), vm.row("a2").nestTargets)
            assertEquals(emptyList(), vm.row("r").nestTargets)
            assertEquals(listOf("a", "a1", "a2"), vm.row("b").nestTargets)
            vm.close()
        }

    @Test fun `indenting writes the task above as the parent and shows the task under it at once`() =
        runTest(dispatcher) {
            content(aTask("a"), aTask("b"))
            val vm = tasks()
            runCurrent()

            vm.onAction(TasksAction.IndentTask("b"))

            assertEquals(1, vm.row("b").depth)
            runCurrent()
            assertEquals(ItemChange.Parent("a"), fake.updates.single().second)
            assertEquals("b", fake.updates.single().first.id)
            vm.close()
        }

    @Test fun `a task that cannot be indented writes nothing`() = runTest(dispatcher) {
        content(aTask("a"), aTask("b").copy(repeat = TaskRepeat.WEEKLY))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.IndentTask("a"))
        vm.onAction(TasksAction.IndentTask("b"))
        runCurrent()

        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `outdenting puts a subtask under its parent's parent or at the top`() = runTest(dispatcher) {
        val top = aTask("t")
        val middle = aSubtask("m", top)
        content(top, middle, aSubtask("l", middle))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.OutdentTask("l"))
        runCurrent()
        vm.onAction(TasksAction.OutdentTask("m"))
        runCurrent()
        vm.onAction(TasksAction.OutdentTask("t"))
        runCurrent()

        assertEquals(
            listOf("l" to ItemChange.Parent("t"), "m" to ItemChange.Parent(null)),
            fake.updates.map { (item, change) -> item.id to change },
        )
        vm.close()
    }

    private fun move(id: String, after: String? = null, before: String? = null, onto: String? = null) =
        TasksAction.MoveTask(id, TaskSectionKind.TODAY, afterTaskId = after, beforeTaskId = before, ontoTaskId = onto)

    private fun parentWrites() = fake.updates.mapNotNull { (item, change) ->
        (change as? ItemChange.Parent)?.let { item.id to it }
    }

    @Test fun `dropping a task onto another makes it that task's last subtask at once`() = runTest(dispatcher) {
        val first = aTask("a")
        content(first, aSubtask("a1", first), aTask("b"))
        val vm = tasks()
        runCurrent()

        vm.onAction(move("b", onto = "a"))

        assertEquals(listOf("a" to 0, "a1" to 1, "b" to 1), vm.rows().map { it.id to it.depth })
        runCurrent()
        assertEquals(listOf("b" to ItemChange.Parent("a")), parentWrites())
        vm.close()
    }

    @Test fun `a task put between tasks takes the level of the task below it`() = runTest(dispatcher) {
        val first = aTask("a")
        val subtask = aSubtask("a1", first)
        val cases = listOf(
            move("b", after = "a", before = "a1") to listOf("b" to ItemChange.Parent("a")),
            move("a1", after = "b") to listOf("a1" to ItemChange.Parent(null)),
        )
        cases.forEach { (action, expected) ->
            fake.updates.clear()
            content(first, subtask, aTask("b"))
            val vm = tasks()
            runCurrent()

            vm.onAction(action)
            runCurrent()

            assertEquals(expected, parentWrites())
            vm.close()
        }
    }

    @Test fun `a subtask shown on its own day keeps its parent when it is moved there`() = runTest(dispatcher) {
        val parent = aTask("p", date = TOMORROW)
        content(parent, aSubtask("c", parent), aTask("k"))
        val vm = tasks()
        runCurrent()

        vm.onAction(move("c", after = "k"))
        runCurrent()

        assertTrue(parentWrites().isEmpty())
        vm.close()
    }

    @Test fun `a task dropped onto its own subtask or a repeating task writes nothing`() = runTest(dispatcher) {
        val first = aTask("a")
        content(first, aSubtask("a1", first), aTask("r").copy(repeat = TaskRepeat.DAILY), aTask("b"))
        val vm = tasks()
        runCurrent()

        vm.onAction(move("a", onto = "a1"))
        vm.onAction(move("b", onto = "r"))
        runCurrent()

        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `deleting takes the task and its subtasks away at once and offers it back for a moment`() =
        runTest(dispatcher) {
            val parent = aTask("p")
            content(parent, aSubtask("c", parent, date = TOMORROW), aTask("k"))
            val vm = tasks()
            runCurrent()
            content(aTask("k"))

            vm.onAction(TasksAction.DeleteTask("p"))

            assertEquals(listOf("k"), vm.state.value.groups.flatMap { it.rows }.map { it.id })
            runCurrent()
            assertEquals(listOf("p"), fake.deleted)
            assertEquals(DeletedTask("p", "Task p"), vm.state.value.deleted)

            advanceTimeBy(5_001)
            assertNull(vm.state.value.deleted)
            vm.close()
        }

    @Test fun `undo restores the deleted task and reads the tasks again`() = runTest(dispatcher) {
        content(aTask("a"), aTask("b"))
        val vm = tasks()
        runCurrent()
        content(aTask("b"))
        vm.onAction(TasksAction.DeleteTask("a"))
        runCurrent()
        content(aTask("a"), aTask("b"))

        fake.undo.undo()
        runCurrent()

        assertNull(vm.state.value.deleted)
        assertEquals(listOf("a"), fake.restored)
        assertEquals(setOf("a", "b"), vm.rows().map { it.id }.toSet())
        vm.close()
    }

    @Test fun `a refused delete brings the tasks back with a notice and offers nothing`() = runTest(dispatcher) {
        val parent = aTask("p")
        content(parent, aSubtask("c", parent))
        fake.onDelete = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.DeleteTask("p"))
        runCurrent()

        assertEquals(listOf("p", "c"), vm.rows().map { it.id })
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
        assertNull(vm.state.value.deleted)
        vm.close()
    }

    @Test fun `a refused restore is reported by the undo center`() = runTest(dispatcher) {
        content(aTask("a"))
        fake.onRestore = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val failures = mutableListOf<FailureKind>()
        backgroundScope.launch { fake.undo.failed.collect { failures += it } }
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.DeleteTask("a"))
        runCurrent()

        fake.undo.undo()
        runCurrent()

        assertEquals(listOf(FailureKind.UNAVAILABLE), failures)
        assertFalse(vm.state.value.deleted != null)
        vm.close()
    }
}
