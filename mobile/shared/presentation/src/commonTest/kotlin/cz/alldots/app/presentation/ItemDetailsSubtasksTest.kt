package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsSubtasksTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val parent = aTask("p", project = WORK_PROJECT).copy(parent = EntityRef("top", "Top"))
    private val stored = mutableListOf(parent, below("a", "p"), below("a1", "a"), below("b", "p"), aTask("other"))

    private fun below(id: String, parentId: String) = aTask(id).copy(parent = EntityRef(parentId, "Task $parentId"))

    private fun open(item: WorkItem = parent): ItemDetailsViewModel {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
        fake.onTasks = { RepositoryResult.Content(stored.toList()) }
        return fake.factory().itemDetailsViewModel(item.kind, item.id)
    }

    private fun ItemDetailsViewModel.shown() = state.value.subtasks.map { it.id to it.depth }

    @Test fun `subtasks are read only once a sheet asks and show nested under the task`() = runTest(dispatcher) {
        val vm = open()
        runCurrent()
        assertTrue(fake.scopes.isEmpty())
        assertEquals(EntityRef("top", "Top"), vm.state.value.parent)
        assertTrue(vm.state.value.canHaveSubtasks)

        vm.onAction(ItemDetailsAction.LoadSubtasks)
        runCurrent()

        assertEquals(listOf(TaskScope.ALL), fake.scopes)
        assertEquals(listOf("a" to 0, "a1" to 1, "b" to 0), vm.shown())
        vm.close()
    }

    @Test fun `a change elsewhere is read again`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(ItemDetailsAction.LoadSubtasks)
        runCurrent()

        stored += below("c", "p")
        fake.changes.announce()
        runCurrent()

        assertEquals(listOf("a", "a1", "b", "c"), vm.shown().map { it.first })
        vm.close()
    }

    @Test fun `a new subtask takes the day and the project of its parent and is undone`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(ItemDetailsAction.LoadSubtasks)
        runCurrent()
        fake.onCreate = { task ->
            val created = below("new", "p").copy(title = task.title)
            stored += created
            RepositoryResult.Content(created)
        }

        vm.onAction(ItemDetailsAction.AddSubtask("  "))
        vm.onAction(ItemDetailsAction.AddSubtask("Buy\nmilk"))
        runCurrent()

        val created = fake.created.single()
        assertEquals("Buy milk", created.title)
        assertEquals("p", created.parentId)
        assertEquals(WORK_TODAY, created.date)
        assertEquals(WORK_PROJECT.id, created.projectId)
        assertTrue(vm.shown().contains("new" to 0))
        fake.undo.undo()
        runCurrent()
        assertEquals(listOf("new"), fake.deleted)
        vm.close()
    }

    @Test fun `a new subtask is made in the tenant of its parent`() = runTest(dispatcher) {
        val space = Tenant.Space("s1")
        val cases = listOf(
            SubtaskTenant("a personal sheet, the registry has the space", Tenant.Personal, space, sent = space),
            SubtaskTenant("the sheet of a space, an empty registry", space, registry = null, sent = space),
            SubtaskTenant("an empty registry", Tenant.Personal, registry = null, sent = Tenant.Personal),
        )
        cases.forEach { case ->
            val tenants = ItemTenants()
            case.registry?.let { tenants.learn(listOf("p"), it) }
            val choices = ProjectChoices(case.sheet, fake.catalog, FakeMoves())
            fake.onLoad = { _, _ -> RepositoryResult.Content(parent) }
            fake.created.clear()
            val vm = fake.factory(tenants = tenants, choices = choices).itemDetailsViewModel(parent.kind, parent.id)
            runCurrent()

            vm.onAction(ItemDetailsAction.AddSubtask("Milk"))
            runCurrent()

            assertEquals(listOf(case.sent), fake.created.map { it.tenant }, case.name)
            vm.close()
        }
    }

    private class SubtaskTenant(val name: String, val sheet: Tenant, val registry: Tenant?, val sent: Tenant)

    @Test fun `a tick shows at once and a refused one goes back with a notice`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(ItemDetailsAction.LoadSubtasks)
        runCurrent()
        fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(status = TaskStatus.DONE, version = "v2")) }

        vm.onAction(ItemDetailsAction.ToggleSubtask("a"))
        assertTrue(vm.state.value.subtasks.first { it.id == "a" }.done)
        runCurrent()
        assertEquals(ItemChange.Done(true), fake.updates.single().second)

        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }
        vm.onAction(ItemDetailsAction.ToggleSubtask("b"))
        assertTrue(vm.state.value.subtasks.first { it.id == "b" }.done)
        runCurrent()
        assertFalse(vm.state.value.subtasks.first { it.id == "b" }.done)
        assertEquals(Failed(FailureKind.REJECTED), vm.state.value.notice)
        vm.close()
    }

    @Test fun `quick ticks are written one after the other on the version the last one left`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(ItemDetailsAction.LoadSubtasks)
        runCurrent()
        var version = 1
        fake.onUpdate = { item, change ->
            version += 1
            val status = if ((change as ItemChange.Done).done) TaskStatus.DONE else TaskStatus.NOT_DONE
            RepositoryResult.Content(item.copy(status = status, version = "v$version"))
        }

        vm.onAction(ItemDetailsAction.ToggleSubtask("a"))
        vm.onAction(ItemDetailsAction.ToggleSubtask("a"))
        runCurrent()

        assertEquals(
            listOf("v1" to ItemChange.Done(true), "v2" to ItemChange.Done(false)),
            fake.updates.map { (item, change) -> item.version to change },
        )
        assertFalse(vm.state.value.subtasks.first { it.id == "a" }.done)
        vm.close()
    }

    @Test fun `a repeating task and an event have no subtasks`() = runTest(dispatcher) {
        val repeating = open(parent.copy(repeat = TaskRepeat.DAILY))
        repeating.onAction(ItemDetailsAction.LoadSubtasks)
        runCurrent()
        assertFalse(repeating.state.value.canHaveSubtasks)
        repeating.onAction(ItemDetailsAction.AddSubtask("New"))
        runCurrent()
        assertTrue(fake.created.isEmpty())
        repeating.close()

        val event = open(parent.copy(kind = ItemKind.EVENT))
        runCurrent()
        assertFalse(event.state.value.canHaveSubtasks)
        event.close()
    }

    @Test fun `subtasks stand in the order of the task lists on the day it is`() = runTest(dispatcher) {
        fun on(id: String, date: String, order: Double?, status: TaskStatus = TaskStatus.NOT_DONE) =
            below(id, "p").let {
                val planned = it.schedule.copy(date = date)
                it.copy(schedule = planned, effectiveDate = null, manualOrder = order, status = status)
            }
        stored.clear()
        // A task done today stands on today, whatever day it was planned for, so the order given by hand decides.
        stored += listOf(on("done", "2026-10-01", 2.0, TaskStatus.DONE), on("open", WORK_TODAY, 1.0))
        val vm = open()

        vm.onAction(ItemDetailsAction.LoadSubtasks)
        runCurrent()

        assertEquals(listOf("open", "done"), vm.shown().map { it.first })
        vm.close()
    }

    @Test fun `a write that fails in a way nobody expects does not blame the server`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(ItemDetailsAction.LoadSubtasks)
        runCurrent()
        fake.onUpdate = { _, _ -> error("broken") }

        vm.onAction(ItemDetailsAction.ToggleSubtask("a"))
        runCurrent()

        assertFalse(vm.state.value.subtasks.first { it.id == "a" }.done)
        assertEquals(Failed(null), vm.state.value.notice)
        vm.close()
    }

    @Test fun `the sheet is saving until a subtask is written`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(ItemDetailsAction.LoadSubtasks)
        runCurrent()
        val created = RepositoryResult.Content(below("new", "p"))
        for (result in listOf(created, RepositoryResult.Failure(FailureKind.REJECTED))) {
            val gate = CompletableDeferred<Unit>()
            fake.onCreate = {
                gate.await()
                result
            }
            vm.onAction(ItemDetailsAction.AddSubtask("Buy milk"))
            runCurrent()
            assertTrue(vm.state.value.saving, "$result")
            gate.complete(Unit)
            runCurrent()
            assertFalse(vm.state.value.saving, "$result")
        }
        vm.close()
    }
}
