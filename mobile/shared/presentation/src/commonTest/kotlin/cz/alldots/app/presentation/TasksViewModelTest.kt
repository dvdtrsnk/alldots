package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.core.TasksTab
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.TaskScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class TasksViewModelTest : MainDispatcherTest() {
    private val fake = FakeWork()

    private fun tasks(start: TasksStart = TasksStart()) = fake.factory().tasksViewModel({ WORK_TODAY }, start)

    private fun TasksViewModel.rows(kind: TaskSectionKind): List<TaskRow> =
        state.value.groups.firstOrNull { it.kind == kind }?.rows.orEmpty()

    private fun content(vararg items: cz.alldots.app.domain.WorkItem) {
        fake.onTasks = { RepositoryResult.Content(items.toList()) }
    }

    @Test fun `a dragged task shows in its new place at once and its order and day are written`() =
        runTest(dispatcher) {
            content(
                aTask("a").copy(manualOrder = 1.0),
                aTask("b").copy(manualOrder = 2.0),
                aTask("late", "2026-10-13").copy(manualOrder = 1.0),
            )
            val gate = CompletableDeferred<Unit>()
            fake.onUpdate = { item, _ ->
                gate.await()
                RepositoryResult.Content(item)
            }
            val vm = tasks()
            runCurrent()

            vm.onAction(
                TasksAction.MoveTask(
                    "b",
                    TaskSectionKind.TODAY,
                    afterTaskId = null,
                    beforeTaskId = "a",
                    ontoTaskId = null,
                ),
            )
            vm.onAction(
                TasksAction.MoveTask(
                    "late",
                    TaskSectionKind.TODAY,
                    afterTaskId = "b",
                    beforeTaskId = "a",
                    ontoTaskId = null,
                ),
            )

            assertEquals(listOf("b", "late", "a"), vm.rows(TaskSectionKind.TODAY).map { it.id })
            gate.complete(Unit)
            runCurrent()
            assertEquals(
                listOf(
                    ItemChange.Arrange(0.0),
                    ItemChange.Arrange(0.5, Schedule(WORK_TODAY, null, null)),
                ),
                fake.updates.map { it.second },
            )
        }

    @Test fun `a move the server refuses puts the task back with a notice`() = runTest(dispatcher) {
        content(aTask("a").copy(manualOrder = 1.0), aTask("b").copy(manualOrder = 2.0))
        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }
        val vm = tasks()
        runCurrent()

        vm.onAction(
            TasksAction.MoveTask(
                "b",
                TaskSectionKind.TODAY,
                afterTaskId = null,
                beforeTaskId = "a",
                ontoTaskId = null,
            ),
        )
        runCurrent()

        assertEquals(listOf("a", "b"), vm.rows(TaskSectionKind.TODAY).map { it.id })
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
    }

    @Test fun `a row shows the colour the catalog gives its project rather than the one the task was loaded with`() =
        runTest(dispatcher) {
            content(aTask("a", project = WORK_PROJECT.copy(color = "#0A84FF")), aTask("b", project = WORK_PROJECT))
            val vm = tasks()
            runCurrent()

            assertEquals(
                listOf("#007AFF", "#007AFF"),
                vm.rows(TaskSectionKind.TODAY).map { it.projectColor },
            )
        }

    @Test fun `loads the tasks of the tab and groups them by day`() = runTest(dispatcher) {
        content(
            aTask("late", "2026-10-13", effective = WORK_TODAY, project = WORK_PROJECT),
            aTask("a", from = "14:00", project = WORK_PROJECT, flagged = true),
            aTask("b", from = "9:00"),
        )
        val vm = tasks()
        assertEquals(TasksPhase.LOADING, vm.state.value.phase)
        runCurrent()

        val state = vm.state.value
        assertEquals(TasksPhase.CONTENT, state.phase)
        assertEquals(listOf(TaskScope.TODAY), fake.scopes)
        assertEquals(listOf(TaskSectionKind.TODAY), state.groups.map { it.kind })
        assertEquals(listOf("b", "a", "late"), vm.rows(TaskSectionKind.TODAY).map { it.id })
        val late = vm.rows(TaskSectionKind.TODAY).last()
        assertEquals("2026-10-13", late.movedFrom)
        assertEquals("Alldots iOS", late.projectTitle)
        assertEquals("p-work", late.projectId)
        assertNull(vm.rows(TaskSectionKind.TODAY).first { it.id == "b" }.projectId)
        assertEquals("#007AFF", late.projectColor)
        assertNull(vm.rows(TaskSectionKind.TODAY).first { it.id == "b" }.projectColor)
        assertFalse(late.overdue)
        assertEquals(3, state.openCount)
        assertEquals(
            listOf(
                TaskFilterOption("p-work", "Alldots iOS", "#007AFF", 2),
                TaskFilterOption("p-home", "Koupelna", "#AF52DE", 0),
            ),
            state.projectOptions,
        )
        assertEquals(3, state.projectAllCount)
        vm.close()
    }

    @Test fun `today is always a group and a task still open from before is overdue`() = runTest(dispatcher) {
        content(aTask("old", "2026-10-10", effective = "2026-10-10"))
        val vm = tasks()
        runCurrent()

        assertEquals(listOf(TaskSectionKind.LATE, TaskSectionKind.TODAY), vm.state.value.groups.map { it.kind })
        assertTrue(vm.rows(TaskSectionKind.LATE).single().overdue)
        assertTrue(vm.rows(TaskSectionKind.TODAY).isEmpty())
        vm.close()
    }

    @Test fun `a repeating task that was missed is marked`() = runTest(dispatcher) {
        content(aTask("m", status = TaskStatus.MISSED).copy(repeat = TaskRepeat.DAILY))
        val vm = tasks()
        runCurrent()

        val row = vm.rows(TaskSectionKind.TODAY).single()
        assertTrue(row.missed)
        assertEquals(TaskRepeat.DAILY, row.repeat)
        vm.close()
    }

    @Test fun `a failed load is an error and retry loads again`() = runTest(dispatcher) {
        fake.onTasks = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = tasks()
        runCurrent()
        assertEquals(TasksPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)

        content(aTask("a"))
        vm.onAction(TasksAction.Retry)
        assertEquals(TasksPhase.LOADING, vm.state.value.phase)
        runCurrent()
        assertEquals(TasksPhase.CONTENT, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a failed catalog or an unexpected exception is an error`() = runTest(dispatcher) {
        fake.projectAnswer = RepositoryResult.Failure(FailureKind.INVALID_DATA)
        val projects = tasks()
        runCurrent()
        assertEquals(FailureKind.INVALID_DATA, projects.state.value.failure)
        assertTrue(fake.scopes.isEmpty())

        fake.projectAnswer = RepositoryResult.Content(listOf(WORK_PROJECT))
        fake.onTasks = { error("boom") }
        val crashed = tasks()
        runCurrent()
        assertEquals(TasksPhase.ERROR, crashed.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, crashed.state.value.failure)
        projects.close()
        crashed.close()
    }

    @Test fun `the catalogs load once and a tab loads its own scope`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.SelectTab(TasksTab.PLANNED))
        runCurrent()
        vm.onAction(TasksAction.SelectTab(TasksTab.PLANNED))
        runCurrent()
        vm.onAction(TasksAction.SelectTab(TasksTab.ALL))
        runCurrent()

        assertEquals(listOf(TaskScope.TODAY, TaskScope.PLANNED, TaskScope.ALL), fake.scopes)
        assertEquals(1, fake.catalogCalls)
        assertEquals(TasksTab.ALL, vm.state.value.tab)
        vm.close()
    }

    @Test fun `the start sets the tab the hidden tasks and the filter`() = runTest(dispatcher) {
        content(
            aTask("a", project = WORK_PROJECT),
            aTask("b", project = WORK_PROJECT, status = TaskStatus.DONE),
            aTask("c", project = HOME_PROJECT),
        )
        val vm = tasks(TasksStart(TasksTab.ALL, hideDone = true, projectId = "p-work"))
        runCurrent()

        val state = vm.state.value
        assertEquals(TasksTab.ALL, state.tab)
        assertEquals(listOf(TaskScope.ALL), fake.scopes)
        assertEquals(listOf("a"), vm.rows(TaskSectionKind.TODAY).map { it.id })
        assertEquals(1, state.openCount)
        assertEquals("p-work", state.projectId)
        assertTrue(state.filterActive)
        vm.close()
    }

    @Test fun `hiding done tasks leaves the open ones and showing them brings them back`() = runTest(dispatcher) {
        content(aTask("a"), aTask("b", status = TaskStatus.DONE))
        val vm = tasks()
        runCurrent()
        assertEquals(listOf("a", "b"), vm.rows(TaskSectionKind.TODAY).map { it.id })
        assertTrue(vm.rows(TaskSectionKind.TODAY).last().done)

        vm.onAction(TasksAction.ToggleHideDone)
        assertEquals(listOf("a"), vm.rows(TaskSectionKind.TODAY).map { it.id })
        vm.onAction(TasksAction.ToggleHideDone)
        assertEquals(2, vm.rows(TaskSectionKind.TODAY).size)
        assertEquals(1, vm.state.value.openCount)
        vm.close()
    }

    @Test fun `the filter narrows the list and says when it hides everything`() = runTest(dispatcher) {
        content(aTask("a", project = WORK_PROJECT, flagged = true), aTask("b", project = HOME_PROJECT), aTask("c"))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.SetProject("p-home"))
        assertEquals(listOf("b"), vm.rows(TaskSectionKind.TODAY).map { it.id })
        assertEquals(listOf(1, 1), vm.state.value.projectOptions.map { it.count })
        assertEquals(3, vm.state.value.projectAllCount)
        vm.onAction(TasksAction.SetFlaggedOnly(true))
        assertTrue(vm.state.value.matchesNothing)
        assertEquals(0, vm.state.value.openCount)

        vm.onAction(TasksAction.ClearFilters)
        assertFalse(vm.state.value.filterActive)
        assertFalse(vm.state.value.matchesNothing)
        assertEquals(3, vm.rows(TaskSectionKind.TODAY).size)
        vm.close()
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

    @Test fun `every project stays offered and choosing none shows every task again`() = runTest(dispatcher) {
        content(aTask("a", project = WORK_PROJECT), aTask("b", project = HOME_PROJECT))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.SetProject("p-work"))
        assertEquals(listOf("p-work", "p-home"), vm.state.value.projectOptions.map { it.id })
        assertEquals(listOf("a"), vm.rows(TaskSectionKind.TODAY).map { it.id })
        vm.onAction(TasksAction.SetProject(null))
        assertNull(vm.state.value.projectId)
        assertFalse(vm.state.value.filterActive)
        assertEquals(2, vm.rows(TaskSectionKind.TODAY).size)
        vm.close()
    }

    @Test fun `ticking a task shows at once is written and loads the list again`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()
        val gate = CompletableDeferred<Unit>()
        fake.onUpdate = { item, _ ->
            gate.await()
            RepositoryResult.Content(item.copy(status = TaskStatus.DONE, version = "v2"))
        }

        vm.onAction(TasksAction.ToggleDone("a"))
        assertTrue(vm.rows(TaskSectionKind.TODAY).single().done)
        assertEquals(0, vm.state.value.openCount)
        gate.complete(Unit)
        runCurrent()

        assertEquals(ItemChange.Done(true), fake.updates.single().second)
        assertEquals("v1", fake.updates.single().first.version)
        assertEquals(2, fake.scopes.size, "A done task is loaded again, as the server may have moved a repeating one")
        assertNull(vm.state.value.notice)
        vm.close()
    }

    @Test fun `a task done is ticked off again`() = runTest(dispatcher) {
        content(aTask("a", status = TaskStatus.DONE))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.ToggleDone("a"))
        assertFalse(vm.rows(TaskSectionKind.TODAY).single().done)
        runCurrent()

        assertEquals(ItemChange.Done(false), fake.updates.single().second)
        vm.close()
    }

    @Test fun `a second quick tap skips the task and a tap on a skipped task reopens it`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.SkipTask("a"))
        assertTrue(vm.rows(TaskSectionKind.TODAY).single().skipped)
        assertFalse(vm.rows(TaskSectionKind.TODAY).single().done)
        assertEquals(0, vm.state.value.openCount)
        runCurrent()
        assertEquals(ItemChange.WontDo, fake.updates.single().second)

        content(aTask("a", status = TaskStatus.WONT_DO))
        vm.onAction(TasksAction.Refresh)
        runCurrent()
        vm.onAction(TasksAction.ToggleDone("a"))
        runCurrent()
        assertEquals(ItemChange.Done(false), fake.updates.last().second)
        vm.close()
    }

    @Test fun `a tap after a tick is written against the tick's version even when the list still reads the old one`() =
        runTest(dispatcher) {
            content(aTask("a"))
            val vm = tasks()
            runCurrent()
            fake.onUpdate = { item, change ->
                val status = if (change == ItemChange.WontDo) TaskStatus.WONT_DO else TaskStatus.DONE
                RepositoryResult.Content(item.copy(status = status, version = item.version + "+"))
            }

            vm.onAction(TasksAction.ToggleDone("a"))
            runCurrent()
            assertTrue(vm.rows(TaskSectionKind.TODAY).single().done)
            vm.onAction(TasksAction.SkipTask("a"))
            runCurrent()

            assertEquals(listOf("v1", "v1+"), fake.updates.map { it.first.version })
            assertEquals(listOf(ItemChange.Done(true), ItemChange.WontDo), fake.updates.map { it.second })
            vm.close()
        }

    @Test fun `a list read from before either of two quick writes keeps what the second left`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()
        fake.onUpdate = { item, change ->
            val status = if (change == ItemChange.WontDo) TaskStatus.WONT_DO else TaskStatus.DONE
            RepositoryResult.Content(item.copy(status = status, version = item.version + "+"))
        }
        vm.onAction(TasksAction.ToggleDone("a"))
        runCurrent()
        vm.onAction(TasksAction.SkipTask("a"))
        runCurrent()

        for (stale in listOf("v1", "v1+")) {
            content(aTask("a", version = stale))
            vm.onAction(TasksAction.Refresh)
            runCurrent()
            assertTrue(vm.rows(TaskSectionKind.TODAY).single().skipped, stale)
        }
        vm.close()
    }

    @Test fun `a list read with a newer version replaces what a write left`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()
        fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(status = TaskStatus.DONE, version = "v2")) }
        vm.onAction(TasksAction.ToggleDone("a"))
        runCurrent()

        content(aTask("a", version = "v3"))
        vm.onAction(TasksAction.Refresh)
        runCurrent()

        assertFalse(vm.rows(TaskSectionKind.TODAY).single().done)
        vm.close()
    }

    @Test fun `a refused tick is undone with a notice`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()
        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }

        vm.onAction(TasksAction.ToggleDone("a"))
        runCurrent()

        assertFalse(vm.rows(TaskSectionKind.TODAY).single().done)
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
        vm.onAction(TasksAction.DismissNotice)
        assertNull(vm.state.value.notice)
        assertEquals(1, fake.scopes.size)
        vm.close()
    }

    @Test fun `an unexpected exception in a write is an unavailable notice`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()
        fake.onUpdate = { _, _ -> error("boom") }

        vm.onAction(TasksAction.ToggleDone("a"))
        runCurrent()

        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        assertFalse(vm.rows(TaskSectionKind.TODAY).single().done)
        vm.close()
    }

    @Test fun `a task that is no longer there is not ticked`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.ToggleDone("gone"))
        vm.onAction(TasksAction.Rename("gone", "X"))
        runCurrent()

        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `renaming writes the trimmed title and ignores a blank or unchanged one`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.Rename("a", "  "))
        vm.onAction(TasksAction.Rename("a", "Task a"))
        assertTrue(fake.updates.isEmpty())
        vm.onAction(TasksAction.Rename("a", " Nový název "))
        assertEquals("Nový název", vm.rows(TaskSectionKind.TODAY).single().title)
        runCurrent()

        assertEquals(ItemChange.Title("Nový název"), fake.updates.single().second)
        assertEquals(1, fake.scopes.size)
        vm.close()
    }

    @Test fun `a renamed title with line breaks is written on one line`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.Rename("a", "Nový\nnázev"))
        runCurrent()

        assertEquals(ItemChange.Title("Nový název"), fake.updates.single().second)
        vm.close()
    }

    @Test fun `a new task is created for today in the chosen project and the list loads again`() = runTest(dispatcher) {
        content(aTask("a"))
        fake.onCreate = { RepositoryResult.Content(aTask("n")) }
        val vm = tasks(TasksStart(projectId = "p-work"))
        runCurrent()

        vm.onAction(vm.typed("   "))
        vm.onAction(vm.typed(" Koupit mléko "))
        runCurrent()

        assertEquals(1, fake.created.size)
        assertEquals("Koupit mléko", fake.created.single().title)
        assertEquals(WORK_TODAY, fake.created.single().date)
        assertEquals("p-work", fake.created.single().projectId)
        assertEquals(2, fake.scopes.size)
        vm.close()
    }

    @Test fun `a task that could not be created is a notice`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()

        vm.onAction(vm.typed("Nový"))
        runCurrent()
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)

        fake.onCreate = { error("boom") }
        vm.onAction(TasksAction.DismissNotice)
        vm.onAction(vm.typed("Nový"))
        runCurrent()
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        vm.close()
    }

    @Test fun `opening the details of a task is an effect`() = runTest(dispatcher) {
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.OpenDetails("a"))

        val received = mutableListOf<TasksEffect>()
        val job = launch { vm.effects.collect { received += it } }
        runCurrent()
        job.cancel()
        assertEquals(listOf<TasksEffect>(TasksEffect.OpenDetails("a")), received)
        vm.close()
    }

    @Test fun `a refresh keeps the list and a failed refresh is a notice`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()

        content(aTask("a"), aTask("b"))
        vm.onAction(TasksAction.Refresh)
        assertEquals(TasksPhase.CONTENT, vm.state.value.phase)
        runCurrent()
        assertEquals(2, vm.rows(TaskSectionKind.TODAY).size)

        fake.onTasks = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        vm.onAction(TasksAction.Refresh)
        runCurrent()
        assertEquals(TasksPhase.CONTENT, vm.state.value.phase)
        assertEquals(2, vm.rows(TaskSectionKind.TODAY).size)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        vm.close()
    }

    @Test fun `a change made elsewhere loads the list again`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()

        content(aTask("a"), aTask("b"))
        fake.changes.announce()
        runCurrent()

        assertEquals(2, vm.rows(TaskSectionKind.TODAY).size)
        vm.close()
    }

    @Test fun `a project created or renamed elsewhere is named in the filter`() = runTest(dispatcher) {
        val created = ProjectRef("p-new", "Garden", "#34C759")
        fake.projectAnswer = RepositoryResult.Content(listOf(WORK_PROJECT))
        content(aTask("a", project = WORK_PROJECT))
        val vm = tasks(TasksStart(projectId = "p-new"))
        runCurrent()
        assertTrue(vm.state.value.projectOptions.none { it.id == "p-new" })

        fake.projectAnswer = RepositoryResult.Content(listOf(WORK_PROJECT.copy(title = "Alldots"), created))
        fake.elsewhere.emit(Unit)
        runCurrent()

        assertEquals(listOf("Alldots", "Garden"), vm.state.value.projectOptions.map { it.title })
        vm.close()
    }

    @Test fun `a chosen project the catalog does not offer is named by its tasks`() = runTest(dispatcher) {
        val archived = ProjectRef("p-old", "Old house", "#8E8E93")
        content(aTask("a", project = archived), aTask("b", project = WORK_PROJECT))
        val vm = tasks(TasksStart(projectId = "p-old"))
        runCurrent()

        assertEquals(
            TaskFilterOption("p-old", "Old house", "#8E8E93", 1),
            vm.state.value.projectOptions.single { it.id == "p-old" },
        )
        vm.onAction(TasksAction.SetProject("p-work"))
        assertTrue(vm.state.value.projectOptions.none { it.id == "p-old" })
        vm.close()
    }

    @Test fun `a newer load supersedes an older one that answers late`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        var calls = 0
        fake.onTasks = { scope ->
            calls += 1
            if (calls == 1) {
                withContext(NonCancellable) { gate.await() }
                RepositoryResult.Content(listOf(aTask("old")))
            } else {
                RepositoryResult.Content(listOf(aTask("new-${scope.name}")))
            }
        }
        val vm = tasks()
        runCurrent()
        vm.onAction(TasksAction.SelectTab(TasksTab.ALL))
        runCurrent()
        assertEquals(listOf("new-ALL"), vm.rows(TaskSectionKind.TODAY).map { it.id })

        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf("new-ALL"), vm.rows(TaskSectionKind.TODAY).map { it.id })
        vm.close()
    }

    @Test fun `closing ends everything and a late answer publishes nothing`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        fake.onTasks = {
            withContext(NonCancellable) { gate.await() }
            RepositoryResult.Content(listOf(aTask("a")))
        }
        val vm = tasks()
        runCurrent()
        vm.close()
        vm.close()
        assertTrue(vm.isClosed)

        gate.complete(Unit)
        runCurrent()
        vm.onAction(TasksAction.Retry)
        runCurrent()

        assertEquals(TasksPhase.LOADING, vm.state.value.phase)
        assertEquals(1, fake.scopes.size)
    }

    @Test fun `clearing the store ends the view model without close`() = runTest(dispatcher) {
        val store = ViewModelStore()
        val vm = store.provide { tasks() }
        runCurrent()

        store.clear()

        assertTrue(vm.isClosed)
        vm.onAction(TasksAction.ToggleHideDone)
        assertFalse(vm.state.value.hideDone)
    }
}
