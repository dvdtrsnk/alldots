package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class TasksUndoTest : MainDispatcherTest() {
    private val fake = FakeWork()

    private fun tasks() = fake.factory().tasksViewModel({ WORK_TODAY }, TasksStart())

    private fun content(vararg items: WorkItem) {
        fake.onTasks = { RepositoryResult.Content(items.toList()) }
        fake.onLoad = { _, id ->
            items.firstOrNull { it.id == id }?.let { RepositoryResult.Content(it) }
                ?: RepositoryResult.Failure(FailureKind.NOT_FOUND)
        }
    }

    private fun recordedKinds(scope: CoroutineScope): MutableList<UndoKind> {
        val kinds = mutableListOf<UndoKind>()
        scope.launch { fake.undo.recorded.collect { kinds += it } }
        return kinds
    }

    private val changes get() = fake.updates.map { (item, change) -> item.id to change }

    @Test fun `a change is taken back by undo and repeated by redo`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        val kinds = recordedKinds(backgroundScope)
        runCurrent()

        vm.onAction(TasksAction.FlagTask("a", flagged = true))
        runCurrent()
        fake.undo.undo()
        runCurrent()
        fake.undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.FLAG_TASK), kinds)
        assertEquals(
            listOf(
                "a" to ItemChange.Flagged(true),
                "a" to ItemChange.Flagged(false),
                "a" to ItemChange.Flagged(true),
            ),
            changes,
        )
        vm.close()
    }

    @Test fun `undo and redo with nothing to take back write nothing`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()

        fake.undo.undo()
        fake.undo.redo()
        runCurrent()

        assertTrue(fake.updates.isEmpty())
        assertTrue(fake.restored.isEmpty())
        vm.close()
    }

    @Test fun `the change of a closed screen is still taken back`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.FlagTask("a", flagged = true))
        runCurrent()
        vm.close()

        fake.undo.undo()
        runCurrent()

        assertEquals(ItemChange.Flagged(false), fake.updates.last().second)
    }

    @Test fun `the fields of one gesture are one step taken back in reverse order`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        val kinds = recordedKinds(backgroundScope)
        runCurrent()

        vm.onAction(
            TasksAction.Batch(listOf(TasksAction.Rename("a", "New"), TasksAction.FlagTask("a", flagged = true))),
        )
        runCurrent()
        fake.undo.undo()
        runCurrent()

        assertEquals(listOf(UndoKind.EDIT_TASK), kinds)
        assertEquals(
            listOf(
                "a" to ItemChange.Title("New"),
                "a" to ItemChange.Flagged(true),
                "a" to ItemChange.Flagged(false),
                "a" to ItemChange.Title("Task a"),
            ),
            changes,
        )
        vm.close()
    }

    @Test fun `a gesture with a refused write is not recorded`() = runTest(dispatcher) {
        content(aTask("a"))
        fake.onUpdate = { _, change ->
            when (change) {
                is ItemChange.Flagged -> RepositoryResult.Failure(FailureKind.REJECTED)
                else -> RepositoryResult.Content(aTask("a"))
            }
        }
        val vm = tasks()
        val kinds = recordedKinds(backgroundScope)
        runCurrent()

        vm.onAction(
            TasksAction.Batch(listOf(TasksAction.Rename("a", "New"), TasksAction.FlagTask("a", flagged = true))),
        )
        runCurrent()
        fake.undo.undo()
        runCurrent()

        assertTrue(kinds.isEmpty())
        assertEquals(2, fake.updates.size)
        vm.close()
    }

    @Test fun `a delete is taken back by restoring and repeated by deleting again`() = runTest(dispatcher) {
        content(aTask("a"), aTask("b"))
        val vm = tasks()
        val kinds = recordedKinds(backgroundScope)
        runCurrent()

        vm.onAction(TasksAction.DeleteTask("a"))
        runCurrent()
        fake.undo.undo()
        runCurrent()
        fake.undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.DELETE_TASK), kinds)
        assertEquals(listOf("a", "a"), fake.deleted)
        assertEquals(listOf("a"), fake.restored)
        vm.close()
    }

    @Test fun `a created task is taken back by deleting it and repeated by restoring it`() = runTest(dispatcher) {
        content(aTask("a"))
        fake.onCreate = { RepositoryResult.Content(aTask("new")) }
        val vm = tasks()
        val kinds = recordedKinds(backgroundScope)
        runCurrent()

        vm.onAction(vm.typed("Buy milk"))
        runCurrent()
        fake.undo.undo()
        runCurrent()
        fake.undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.ADD_TASK), kinds)
        assertEquals(listOf("new"), fake.deleted)
        assertEquals(listOf("new"), fake.restored)
        vm.close()
    }

    @Test fun `the offer to bring back a deleted task ends when a newer change is stored`() = runTest(dispatcher) {
        content(aTask("a"), aTask("b"))
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.DeleteTask("a"))
        runCurrent()
        assertEquals(DeletedTask("a", "Task a"), vm.state.value.deleted)

        vm.onAction(TasksAction.FlagTask("b", flagged = true))
        runCurrent()

        assertNull(vm.state.value.deleted)
        vm.close()
    }

    @Test fun `a newer change ends the redo of an undone one`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.FlagTask("a", flagged = true))
        runCurrent()
        fake.undo.undo()
        runCurrent()
        vm.onAction(TasksAction.Rename("a", "New"))
        runCurrent()
        val written = fake.updates.size

        fake.undo.redo()
        runCurrent()

        assertEquals(written, fake.updates.size)
        vm.close()
    }

    @Test fun `an undo lost to the network is reported and kept for another try`() = runTest(dispatcher) {
        content(aTask("a"))
        val failures = mutableListOf<FailureKind>()
        backgroundScope.launch { fake.undo.failed.collect { failures += it } }
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.FlagTask("a", flagged = true))
        runCurrent()
        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

        fake.undo.undo()
        runCurrent()
        fake.onUpdate = { item, _ -> RepositoryResult.Content(item) }
        fake.undo.undo()
        runCurrent()

        assertEquals(listOf(FailureKind.UNAVAILABLE), failures)
        assertEquals(
            listOf(
                "a" to ItemChange.Flagged(true),
                "a" to ItemChange.Flagged(false),
                "a" to ItemChange.Flagged(false),
            ),
            changes,
        )
        vm.close()
    }

    @Test fun `an undo the server refuses is reported and dropped`() = runTest(dispatcher) {
        content(aTask("a"))
        val failures = mutableListOf<FailureKind>()
        backgroundScope.launch { fake.undo.failed.collect { failures += it } }
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.FlagTask("a", flagged = true))
        runCurrent()
        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }

        fake.undo.undo()
        runCurrent()
        fake.undo.undo()
        runCurrent()

        assertEquals(listOf(FailureKind.REJECTED), failures)
        assertEquals(2, fake.updates.size)
        vm.close()
    }

    @Test fun `moves completions and the project are recorded with their own kind`() = runTest(dispatcher) {
        content(aTask("a"), aTask("b"))
        val vm = tasks()
        val kinds = recordedKinds(backgroundScope)
        runCurrent()

        vm.onAction(TasksAction.ToggleDone("a"))
        runCurrent()
        vm.onAction(TasksAction.IndentTask("b"))
        runCurrent()
        vm.onAction(TasksAction.MoveToProject("a", WORK_PROJECT.id))
        runCurrent()

        assertEquals(listOf(UndoKind.COMPLETE_TASK, UndoKind.MOVE_TASK, UndoKind.EDIT_TASK), kinds)
        vm.close()
    }

    @Test fun `a repeating task or a skip cannot be taken back`() = runTest(dispatcher) {
        content(aTask("a").copy(repeat = TaskRepeat.DAILY), aTask("b"))
        val vm = tasks()
        val kinds = recordedKinds(backgroundScope)
        runCurrent()

        vm.onAction(TasksAction.ToggleDone("a"))
        vm.onAction(TasksAction.SkipTask("b"))
        runCurrent()

        assertTrue(kinds.isEmpty())
        vm.close()
    }

    @Test fun `a reschedule is taken back to the old day`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.Reschedule("a", "2026-10-20", null, null))
        runCurrent()
        fake.undo.undo()
        runCurrent()

        assertEquals(
            listOf(
                "a" to ItemChange.Reschedule(Schedule("2026-10-20", null, null)),
                "a" to ItemChange.Reschedule(Schedule(WORK_TODAY, null, null)),
            ),
            changes,
        )
        vm.close()
    }
}
