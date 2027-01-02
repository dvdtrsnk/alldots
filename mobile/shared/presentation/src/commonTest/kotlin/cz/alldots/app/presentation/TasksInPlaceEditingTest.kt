package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TaskSectionKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.core.TasksTab
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val TOMORROW = "2026-10-17"

@OptIn(ExperimentalCoroutinesApi::class)
class TasksInPlaceEditingTest : MainDispatcherTest() {
    private val fake = FakeWork()

    private fun tasks(start: TasksStart = TasksStart()) = fake.factory().tasksViewModel({ WORK_TODAY }, start)

    private fun content(vararg items: WorkItem) {
        fake.onTasks = { RepositoryResult.Content(items.toList()) }
    }

    private fun TasksViewModel.rows(kind: TaskSectionKind): List<TaskRow> =
        state.value.groups.firstOrNull { it.kind == kind }?.rows.orEmpty()

    private fun TasksViewModel.ids() = state.value.groups.flatMap { it.rows }.map { it.id }

    private fun add(
        title: String = "Nový",
        notes: String = "",
        date: String? = null,
        timeFrom: String? = null,
        projectId: String? = null,
        flagged: Boolean = false,
        openDetails: Boolean = false,
    ) = TasksAction.Add(title, notes, date, timeFrom, projectId, flagged, openDetails)

    @Test fun `switching the tab keeps the list until the tasks of the new tab arrive`() = runTest(dispatcher) {
        content(aTask("today"))
        val vm = tasks()
        runCurrent()
        val gate = CompletableDeferred<Unit>()
        fake.onTasks = {
            withContext(NonCancellable) { gate.await() }
            RepositoryResult.Content(listOf(aTask("today"), aTask("later", date = "2026-11-30", effective = null)))
        }

        vm.onAction(TasksAction.SelectTab(TasksTab.ALL))
        runCurrent()

        assertEquals(TasksPhase.CONTENT, vm.state.value.phase)
        assertEquals(TasksTab.ALL, vm.state.value.tab)
        assertTrue(vm.state.value.switching)
        assertEquals(listOf("today"), vm.ids())

        gate.complete(Unit)
        runCurrent()

        assertFalse(vm.state.value.switching)
        assertEquals(listOf("today", "later"), vm.ids())
        vm.close()
    }

    @Test fun `a tab that cannot be loaded is an error and no longer switching`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks()
        runCurrent()
        fake.onTasks = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

        vm.onAction(TasksAction.SelectTab(TasksTab.PLANNED))
        runCurrent()

        assertEquals(TasksPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        assertFalse(vm.state.value.switching)
        vm.close()
    }

    @Test fun `a task added on a tab starts today except on the tab of every task`() = runTest(dispatcher) {
        content(aTask("a"))
        val vm = tasks(TasksStart(tab = TasksTab.ALL))
        assertNull(vm.state.value.newTaskDate)
        runCurrent()
        assertNull(vm.state.value.newTaskDate)

        vm.onAction(TasksAction.SelectTab(TasksTab.PLANNED))
        assertEquals(WORK_TODAY, vm.state.value.newTaskDate)
        runCurrent()
        vm.onAction(TasksAction.SelectTab(TasksTab.TODAY))
        assertEquals(WORK_TODAY, vm.state.value.newTaskDate)
        runCurrent()
        vm.onAction(TasksAction.SelectTab(TasksTab.ALL))
        assertNull(vm.state.value.newTaskDate)
        runCurrent()
        assertNull(vm.state.value.newTaskDate)
        vm.close()
    }

    @Test fun `the search keeps the tasks whose title notes or project hold the text in any case and accents`() =
        runTest(dispatcher) {
            content(
                aTask("a").copy(title = "Umýt koupelnu"),
                aTask("b").copy(title = "Zaplatit", description = "Nájem za ŘÍJEN"),
                aTask("c", project = WORK_PROJECT).copy(title = "Poslat fakturu"),
                aTask("d").copy(title = "Bez shody"),
            )
            val vm = tasks()
            runCurrent()

            vm.onAction(TasksAction.Search("  UMYT "))
            assertEquals(listOf("a"), vm.ids())
            assertEquals("UMYT", vm.state.value.search)
            vm.onAction(TasksAction.Search("rijen"))
            assertEquals(listOf("b"), vm.ids())
            vm.onAction(TasksAction.Search("alldots"))
            assertEquals(listOf("c"), vm.ids())
            assertFalse(vm.state.value.matchesNothing)

            vm.onAction(TasksAction.Search("nic takového"))
            assertTrue(vm.ids().isEmpty() || vm.state.value.groups.all { it.rows.isEmpty() })
            assertTrue(vm.state.value.matchesNothing)

            vm.onAction(TasksAction.Search(""))
            assertEquals(listOf("a", "b", "c", "d"), vm.ids().sorted())
            assertFalse(vm.state.value.matchesNothing)
            vm.close()
        }

    @Test fun `the search works with the filter and keeps the counts of the projects`() = runTest(dispatcher) {
        content(
            aTask("a", project = WORK_PROJECT).copy(title = "Umýt auto"),
            aTask("b").copy(title = "Umýt okno"),
        )
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.Search("umyt"))
        vm.onAction(TasksAction.SetProject(WORK_PROJECT.id))

        assertEquals(listOf("a"), vm.ids())
        assertEquals(1, vm.state.value.projectOptions.first { it.id == WORK_PROJECT.id }.count)
        vm.close()
    }

    @Test fun `a row carries the notes of its task without the blanks around them`() = runTest(dispatcher) {
        content(aTask("a").copy(description = "  Dvě věty. Druhá věta.\n"), aTask("b"))
        val vm = tasks()
        runCurrent()

        assertEquals("Dvě věty. Druhá věta.", vm.rows(TaskSectionKind.TODAY).first { it.id == "a" }.notes)
        assertEquals("", vm.rows(TaskSectionKind.TODAY).first { it.id == "b" }.notes)
        vm.close()
    }

    @Test fun `a row carries the words of the notes beside the notes as they are stored`() = runTest(dispatcher) {
        val stored = "**Koupit** mléko\n\n<!-- alldots:block type=text indent=0 -->\n\n- dvě&#x20;"
        val empty = "<!-- alldots:block type=text indent=0 -->"
        val typed = "24. 11. 2026 zavolat"
        content(
            aTask("a").copy(description = stored),
            aTask("b").copy(description = empty),
            aTask("c").copy(description = typed),
        )
        val vm = tasks()
        runCurrent()

        val rows = vm.rows(TaskSectionKind.TODAY).associateBy { it.id }
        assertEquals(stored to "Koupit mléko\ndvě ", rows["a"]?.let { it.notes to it.notesText })
        assertEquals(empty to "", rows["b"]?.let { it.notes to it.notesText })
        assertEquals(typed to typed, rows["c"]?.let { it.notes to it.notesText })
        vm.close()
    }

    @Test fun `a new task is created with the notes the day the start time the project and the flag it was given`() =
        runTest(dispatcher) {
            content(aTask("a"))
            fake.onCreate = { RepositoryResult.Content(aTask("n")) }
            val vm = tasks()
            runCurrent()

            vm.onAction(add(" Koupit\nmléko ", " Dvě věty. ", TOMORROW, "18:00", "p-work", flagged = true))
            runCurrent()

            assertEquals(
                listOf(NewTask("Koupit mléko", TOMORROW, "p-work", "18:00", flagged = true, description = "Dvě věty.")),
                fake.created,
            )
            assertEquals(2, fake.scopes.size)
            vm.close()
        }

    @Test fun `a start time without a day is not created`() = runTest(dispatcher) {
        fake.onCreate = { RepositoryResult.Content(aTask("n")) }
        val vm = tasks()
        runCurrent()

        vm.onAction(add(date = null, timeFrom = "09:00"))
        runCurrent()

        assertEquals(listOf(NewTask("Nový", null, null)), fake.created)
        vm.close()
    }

    @Test fun `a blank title creates nothing even with other properties`() = runTest(dispatcher) {
        val vm = tasks()
        runCurrent()

        vm.onAction(add(title = " \n ", notes = "Poznámka", date = WORK_TODAY, flagged = true))
        runCurrent()

        assertTrue(fake.created.isEmpty())
        vm.close()
    }

    @Test fun `a task added to open its details sends the effect with the id the server gave it`() =
        runTest(dispatcher) {
            fake.onCreate = { RepositoryResult.Content(aTask("created-1")) }
            val vm = tasks()
            runCurrent()
            val received = mutableListOf<TasksEffect>()
            val collecting = launch { vm.effects.collect { received += it } }

            vm.onAction(add(openDetails = false))
            runCurrent()
            assertEquals(listOf<TasksEffect>(TasksEffect.Added), received)
            received.clear()

            vm.onAction(add(openDetails = true))
            runCurrent()

            assertEquals(listOf<TasksEffect>(TasksEffect.OpenDetails("created-1")), received)
            collecting.cancel()
            vm.close()
        }

    @Test fun `a refused new task comes back as it was sent with a notice`() = runTest(dispatcher) {
        fake.onCreate = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = tasks()
        runCurrent()
        val received = mutableListOf<TasksEffect>()
        val collecting = launch { vm.effects.collect { received += it } }
        val sent = add(title = "Koupit mléko", notes = "Dvě věty.", date = TOMORROW, timeFrom = "18:00")

        vm.onAction(sent)
        runCurrent()

        assertEquals(listOf<TasksEffect>(TasksEffect.AddRefused(sent)), received)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        assertFalse(vm.state.value.saving)
        collecting.cancel()
        vm.close()
    }

    @Test fun `a task added to open its details opens nothing when the screen closed before the server answered`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            fake.onCreate = {
                withContext(NonCancellable) { gate.await() }
                RepositoryResult.Content(aTask("created-1"))
            }
            val vm = tasks()
            runCurrent()
            val loads = fake.scopes.size
            val received = mutableListOf<TasksEffect>()
            val collecting = launch { vm.effects.collect { if (it is TasksEffect.OpenDetails) received += it } }

            vm.onAction(add(openDetails = true))
            runCurrent()
            vm.close()
            gate.complete(Unit)
            runCurrent()

            assertTrue(received.isEmpty())
            assertEquals(loads, fake.scopes.size)
            assertFalse(vm.state.value.saving)
            collecting.cancel()
        }

    @Test fun `a delete answered after the screen closed changes nothing`() = runTest(dispatcher) {
        fake.onTasks = { RepositoryResult.Content(listOf(aTask("a"), aTask("b"))) }
        val gate = CompletableDeferred<Unit>()
        fake.onDelete = { _, _ ->
            withContext(NonCancellable) { gate.await() }
            RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        }
        val vm = fake.factory().tasksViewModel({ WORK_TODAY }, TasksStart())
        runCurrent()
        vm.onAction(TasksAction.DeleteTask("a"))
        runCurrent()
        val before = vm.state.value
        val loads = fake.scopes.size

        vm.close()
        gate.complete(Unit)
        runCurrent()

        assertTrue(before.saving)
        assertEquals(before.copy(saving = false), vm.state.value)
        assertNull(vm.state.value.notice)
        assertEquals(loads, fake.scopes.size)
    }

    @Test fun `the state says saving from the moment a task is created or changed until the server answers`() =
        runTest(dispatcher) {
            content(aTask("a"))
            val gate = CompletableDeferred<Unit>()
            fake.onUpdate = { item, _ ->
                gate.await()
                RepositoryResult.Content(item.copy(version = "v2"))
            }
            fake.onCreate = { task ->
                gate.await()
                RepositoryResult.Content(aTask("created-1").copy(title = task.title))
            }
            val vm = tasks()
            runCurrent()
            assertFalse(vm.state.value.saving)

            vm.onAction(TasksAction.Rename("a", "Nový název"))
            vm.onAction(add())
            assertTrue(vm.state.value.saving)
            runCurrent()
            assertTrue(vm.state.value.saving)

            gate.complete(Unit)
            runCurrent()

            assertFalse(vm.state.value.saving)
            vm.close()
        }

    @Test fun `a task that could not be created is no longer saving`() = runTest(dispatcher) {
        val vm = tasks()
        runCurrent()

        vm.onAction(add())
        runCurrent()

        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `details open only after the writes asked for before them are answered`() = runTest(dispatcher) {
        content(aTask("a"))
        val gate = CompletableDeferred<Unit>()
        fake.onUpdate = { item, _ ->
            gate.await()
            RepositoryResult.Content(item.copy(version = "v2"))
        }
        val vm = tasks()
        runCurrent()
        val received = mutableListOf<TasksEffect>()
        val collecting = launch { vm.effects.collect { if (it is TasksEffect.OpenDetails) received += it } }

        vm.onAction(TasksAction.Rename("a", "Nový název"))
        vm.onAction(TasksAction.OpenDetails("a"))
        runCurrent()
        assertTrue(received.isEmpty())

        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf<TasksEffect>(TasksEffect.OpenDetails("a")), received)
        collecting.cancel()
        vm.close()
    }

    @Test fun `a task that could not be created opens no details`() = runTest(dispatcher) {
        val vm = tasks()
        runCurrent()
        val received = mutableListOf<TasksEffect>()
        val collecting = launch { vm.effects.collect { if (it is TasksEffect.OpenDetails) received += it } }

        vm.onAction(add(openDetails = true))
        runCurrent()

        assertTrue(received.isEmpty())
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.notice)
        collecting.cancel()
        vm.close()
    }

    @Test fun `notes are written trimmed shown at once and skipped when they did not change`() = runTest(dispatcher) {
        content(aTask("a").copy(description = "Stará"))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.SetNotes("a", " Stará "))
        runCurrent()
        assertTrue(fake.updates.isEmpty())

        vm.onAction(TasksAction.SetNotes("a", " Nová poznámka\n"))
        assertEquals("Nová poznámka", vm.rows(TaskSectionKind.TODAY).single().notes)
        runCurrent()

        assertEquals(ItemChange.Description("Nová poznámka"), fake.updates.single().second)
        vm.close()
    }

    @Test fun `a flag is written once and a flag the task already has writes nothing`() = runTest(dispatcher) {
        content(aTask("a"), aTask("b", flagged = true))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.FlagTask("b", flagged = true))
        vm.onAction(TasksAction.FlagTask("a", flagged = true))
        assertTrue(vm.rows(TaskSectionKind.TODAY).first { it.id == "a" }.flagged)
        runCurrent()

        assertEquals(listOf(ItemChange.Flagged(true)), fake.updates.map { it.second })
        assertEquals("a", fake.updates.single().first.id)
        vm.close()
    }

    @Test fun `a new day moves the task to its group and the times follow the day`() = runTest(dispatcher) {
        content(aTask("a", from = "14:00").copy(schedule = Schedule(WORK_TODAY, "14:00", "15:30")))
        val vm = tasks(TasksStart(tab = TasksTab.ALL))
        runCurrent()

        vm.onAction(TasksAction.Reschedule("a", TOMORROW, "14:00", "15:30"))
        assertEquals(listOf("a"), vm.rows(TaskSectionKind.TOMORROW).map { it.id })
        runCurrent()

        assertEquals(
            ItemChange.Reschedule(Schedule(TOMORROW, "14:00", "15:30")),
            fake.updates.single().second,
        )
        vm.close()
    }

    @Test fun `an end that does not come after the start is dropped and no day drops both times`() =
        runTest(dispatcher) {
            content(aTask("a").copy(schedule = Schedule(WORK_TODAY, "14:00", "15:30")))
            val vm = tasks()
            runCurrent()

            vm.onAction(TasksAction.Reschedule("a", WORK_TODAY, "16:00", "15:30"))
            runCurrent()
            assertEquals(ItemChange.Reschedule(Schedule(WORK_TODAY, "16:00", null)), fake.updates.last().second)

            vm.onAction(TasksAction.Reschedule("a", null, "16:00", "17:00"))
            runCurrent()
            assertEquals(ItemChange.Reschedule(Schedule(null, null, null)), fake.updates.last().second)
            assertEquals(2, fake.updates.size)
            vm.close()
        }

    @Test fun `the same day and times write nothing`() = runTest(dispatcher) {
        content(aTask("a").copy(schedule = Schedule(WORK_TODAY, "14:00", null)))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.Reschedule("a", WORK_TODAY, "14:00", null))
        runCurrent()

        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `a task moves to a project of the catalog or out of its project`() = runTest(dispatcher) {
        content(aTask("a"), aTask("b", project = WORK_PROJECT))
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.MoveToProject("a", HOME_PROJECT.id))
        assertEquals(HOME_PROJECT.title, vm.rows(TaskSectionKind.TODAY).first { it.id == "a" }.projectTitle)
        vm.onAction(TasksAction.MoveToProject("b", null))
        assertNull(vm.rows(TaskSectionKind.TODAY).first { it.id == "b" }.projectTitle)
        runCurrent()

        assertEquals(
            listOf(ItemChange.Project(HOME_PROJECT.id), ItemChange.Project(null)),
            fake.updates.map { it.second },
        )
        vm.close()
    }

    @Test fun `the project a task already has and a project the catalog does not know write nothing`() =
        runTest(dispatcher) {
            content(aTask("a", project = WORK_PROJECT))
            val vm = tasks()
            runCurrent()

            vm.onAction(TasksAction.MoveToProject("a", WORK_PROJECT.id))
            vm.onAction(TasksAction.MoveToProject("a", "unknown"))
            runCurrent()

            assertTrue(fake.updates.isEmpty())
            vm.close()
        }

    @Test fun `a refused edit is undone with a notice`() = runTest(dispatcher) {
        content(aTask("a"))
        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.FlagTask("a", flagged = true))
        runCurrent()

        assertFalse(vm.rows(TaskSectionKind.TODAY).single().flagged)
        assertEquals(FailureKind.REJECTED, vm.state.value.notice)
        vm.close()
    }

    @Test fun `a task closed while done tasks are hidden stays a moment and then leaves`() = runTest(dispatcher) {
        content(aTask("a"), aTask("b"))
        fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(status = TaskStatus.DONE, version = "v2")) }
        val vm = tasks(TasksStart(hideDone = true))
        runCurrent()

        vm.onAction(TasksAction.ToggleDone("a"))
        runCurrent()
        assertEquals(listOf("a", "b"), vm.ids())
        assertTrue(vm.rows(TaskSectionKind.TODAY).first { it.id == "a" }.done)

        advanceTimeBy(1_499)
        runCurrent()
        assertEquals(listOf("a", "b"), vm.ids())

        advanceTimeBy(2)
        runCurrent()
        assertEquals(listOf("b"), vm.ids())
        vm.close()
    }

    @Test fun `a skipped task stays a moment too`() = runTest(dispatcher) {
        content(aTask("a"))
        fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(status = TaskStatus.WONT_DO, version = "v2")) }
        val vm = tasks(TasksStart(hideDone = true))
        runCurrent()

        vm.onAction(TasksAction.SkipTask("a"))
        runCurrent()
        assertEquals(listOf("a"), vm.ids())

        advanceTimeBy(1_501)
        runCurrent()
        assertTrue(vm.ids().isEmpty())
        vm.close()
    }

    @Test fun `a task opened again during the pause stays and each task leaves after its own pause`() =
        runTest(dispatcher) {
            content(aTask("a"), aTask("b"))
            fake.onUpdate = { item, change ->
                val status = if (change == ItemChange.Done(true)) TaskStatus.DONE else TaskStatus.NOT_DONE
                RepositoryResult.Content(item.copy(status = status, version = item.version + "+"))
            }
            val vm = tasks(TasksStart(hideDone = true))
            runCurrent()

            vm.onAction(TasksAction.ToggleDone("a"))
            runCurrent()
            advanceTimeBy(1_000)
            vm.onAction(TasksAction.ToggleDone("b"))
            runCurrent()
            vm.onAction(TasksAction.ToggleDone("a"))
            runCurrent()
            assertFalse(vm.rows(TaskSectionKind.TODAY).first { it.id == "a" }.done)

            advanceTimeBy(1_000)
            runCurrent()
            assertEquals(listOf("a", "b"), vm.ids())

            advanceTimeBy(600)
            runCurrent()
            assertEquals(listOf("a"), vm.ids())
            vm.close()
        }

    @Test fun `a closed task stays where it is when done tasks are shown`() = runTest(dispatcher) {
        content(aTask("a"))
        fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(status = TaskStatus.DONE, version = "v2")) }
        val vm = tasks()
        runCurrent()

        vm.onAction(TasksAction.ToggleDone("a"))
        runCurrent()
        advanceTimeBy(5_000)
        runCurrent()

        assertEquals(listOf("a"), vm.ids())
        vm.close()
    }
}
