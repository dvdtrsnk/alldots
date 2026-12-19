package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The habit mark of a task row and the habits filter of the Tasks screen. */
@OptIn(ExperimentalCoroutinesApi::class)
class TasksHabitsTest : MainDispatcherTest() {
    private val fake = FakeWork()

    private fun tasks(start: TasksStart = TasksStart()) = fake.factory().tasksViewModel({ WORK_TODAY }, start)

    private fun TasksViewModel.rows(kind: TaskSectionKind): List<TaskRow> =
        state.value.groups.firstOrNull { it.kind == kind }?.rows.orEmpty()

    private fun content(vararg items: WorkItem) {
        fake.onTasks = { RepositoryResult.Content(items.toList()) }
    }

    @Test fun `a task of a running habit is marked and the habits filter leaves only those`() = runTest(dispatcher) {
        fake.trackedSeries += "s-run"
        fake.endedHabitSeries += "s-ended"
        content(
            aTask("a", seriesId = "s-run"),
            aTask("b", seriesId = "s-ended"),
            aTask("c", seriesId = "s-plain"),
            aTask("d"),
        )
        val vm = tasks()
        runCurrent()
        assertEquals(listOf("a"), vm.rows(TaskSectionKind.TODAY).filter { it.habit }.map { it.id })

        vm.onAction(TasksAction.SetHabitsOnly(true))
        assertEquals(listOf("a"), vm.rows(TaskSectionKind.TODAY).map { it.id })
        assertTrue(vm.state.value.habitsOnly)
        assertTrue(vm.state.value.filterActive)
        assertEquals(1, vm.state.value.openCount)

        vm.onAction(TasksAction.ClearFilters)
        assertFalse(vm.state.value.habitsOnly)
        assertFalse(vm.state.value.filterActive)
        assertEquals(4, vm.rows(TaskSectionKind.TODAY).size)
        vm.close()
    }

    @Test fun `while Habits is off no row is marked and the filter is off and the habits are not read`() =
        runTest(dispatcher) {
            fake.enabledAppModules.value = emptySet()
            fake.trackedSeries += "s-run"
            content(aTask("a", seriesId = "s-run"), aTask("b"))
            val vm = tasks()
            runCurrent()
            assertFalse(vm.state.value.habitsEnabled)
            assertEquals(0, fake.habitReads)
            assertTrue(vm.rows(TaskSectionKind.TODAY).none { it.habit })

            vm.onAction(TasksAction.SetHabitsOnly(true))
            assertFalse(vm.state.value.habitsOnly)
            assertFalse(vm.state.value.filterActive)
            assertEquals(2, vm.rows(TaskSectionKind.TODAY).size)

            fake.enabledAppModules.value = setOf(AppModuleKey.HABITS)
            runCurrent()
            assertTrue(vm.state.value.habitsEnabled)
            assertEquals(listOf("a"), vm.rows(TaskSectionKind.TODAY).filter { it.habit }.map { it.id })
            vm.onAction(TasksAction.SetHabitsOnly(true))
            assertEquals(listOf("a"), vm.rows(TaskSectionKind.TODAY).map { it.id })

            fake.enabledAppModules.value = emptySet()
            runCurrent()
            assertFalse(vm.state.value.habitsOnly)
            assertEquals(2, vm.rows(TaskSectionKind.TODAY).size)
            assertTrue(vm.rows(TaskSectionKind.TODAY).none { it.habit })
            vm.close()
        }

    @Test fun `the habits filter narrows together with the project and says when nothing is left`() =
        runTest(dispatcher) {
            fake.trackedSeries += "s-run"
            content(aTask("a", seriesId = "s-run", project = WORK_PROJECT), aTask("b", project = HOME_PROJECT))
            val vm = tasks()
            runCurrent()

            vm.onAction(TasksAction.SetHabitsOnly(true))
            vm.onAction(TasksAction.SetProject("p-home"))
            assertTrue(vm.state.value.matchesNothing)
            vm.onAction(TasksAction.SetProject("p-work"))
            assertEquals(listOf("a"), vm.rows(TaskSectionKind.TODAY).map { it.id })
            vm.close()
        }

    @Test fun `a failed read of the habits leaves the list without marks and keeps what was known`() =
        runTest(dispatcher) {
            fake.trackedSeries += "s-run"
            content(aTask("a", seriesId = "s-run"))
            val vm = tasks()
            runCurrent()
            assertTrue(vm.rows(TaskSectionKind.TODAY).single().habit)

            fake.onLoadHabits = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
            vm.onAction(TasksAction.Refresh)
            runCurrent()
            assertEquals(TasksPhase.CONTENT, vm.state.value.phase)
            assertTrue(vm.rows(TaskSectionKind.TODAY).single().habit)
            vm.close()
        }
}
