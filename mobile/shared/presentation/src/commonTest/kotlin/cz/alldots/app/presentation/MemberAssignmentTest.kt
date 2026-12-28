package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.TasksTab
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Assigning members to the items of a space, and listing the tasks assigned to the signed-in member. */
@OptIn(ExperimentalCoroutinesApi::class)
class MemberAssignmentTest : MainDispatcherTest() {
    private val collections = FakeCollections()
    private val work = FakeWork()

    private fun TestScope.item(role: SpaceRole, assignees: List<String>? = null): ItemViewModel {
        collections.schemaAnswer = { RepositoryResult.Content(memberSchema) }
        collections.itemAnswer = { RepositoryResult.Content(memberProject(assignees)) }
        val vm = CollectionViewModelFactory(
            collections,
            collections,
            access = accessAs(role),
            directory = directoryOf(),
        ).itemViewModel("p1", "projects")
        runCurrent()
        return vm
    }

    private fun TestScope.sheet(
        task: WorkItem,
        access: SpaceAccess? = accessAs(SpaceRole.EDITOR),
    ): ItemDetailsViewModel {
        work.onLoad = { _, _ -> RepositoryResult.Content(task) }
        work.onUpdate = { item, change ->
            val written = if (change is ItemChange.Assignees) item.copy(assignees = change.userIds) else item
            RepositoryResult.Content(written)
        }
        val vm = work.factory(access, directoryOf()).itemDetailsViewModel(task.kind, task.id)
        runCurrent()
        return vm
    }

    private fun TestScope.tasks(
        access: SpaceAccess?,
        directory: SpaceDirectory?,
        start: TasksStart = TasksStart(),
    ) = work.factory(access, directory).tasksViewModel({ WORK_TODAY }, start).also { runCurrent() }

    private fun ItemViewModel.assigneeField() = state.value.fields.first { it.propertyKey == "assignees" }

    @Test fun `edits that waited are not written once the member can only read`() = runTest(dispatcher) {
        val access = accessAs(SpaceRole.EDITOR)
        collections.schemaAnswer = { RepositoryResult.Content(memberSchema) }
        collections.itemAnswer = { RepositoryResult.Content(memberProject(null)) }
        val vm = CollectionViewModelFactory(collections, collections, access = access, directory = directoryOf())
            .itemViewModel("p1", "projects")
        runCurrent()
        val write = CompletableDeferred<Unit>()
        collections.updateAnswer = {
            write.await()
            RepositoryResult.Content(memberProject(null))
        }

        vm.onAction(ItemAction.Edit.Rename("Beta"))
        runCurrent()
        vm.onAction(ItemAction.Edit.SetMembers("assignees", listOf("u1")))
        vm.onAction(ItemAction.Edit.AddTarget("person", "u"))
        vm.onAction(ItemAction.Edit.RemoveTarget("person", "u"))
        access.writeRefused()
        write.complete(Unit)
        runCurrent()

        assertEquals(1, collections.updates.size)
        assertTrue(collections.calls.none { it.startsWith("link:") || it.startsWith("setRelation:") })
        assertTrue(collections.calls.none { it.startsWith("unlinkEdge:") })
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `members chosen again while they wait are written once`() = runTest(dispatcher) {
        val vm = item(SpaceRole.EDITOR)
        val write = CompletableDeferred<Unit>()
        collections.updateAnswer = {
            write.await()
            RepositoryResult.Content(memberProject(null))
        }

        vm.onAction(ItemAction.Edit.Rename("Beta"))
        runCurrent()
        vm.onAction(ItemAction.Edit.SetMembers("assignees", listOf("u1")))
        vm.onAction(ItemAction.Edit.SetMembers("assignees", listOf("u3")))
        write.complete(Unit)
        runCurrent()

        assertEquals(
            listOf<Map<String, FieldValue?>>(mapOf("assignees" to FieldValue.Members(listOf("u3")))),
            collections.updates.drop(1).map { it.third },
        )
        vm.close()
    }

    @Test fun `an editor assigns two members and removes one of an item`() = runTest(dispatcher) {
        val vm = item(SpaceRole.EDITOR)
        assertTrue(vm.assigneeField().editable)

        vm.onAction(ItemAction.Edit.SetMembers("assignees", listOf("u1", "u3", "u1")))
        runCurrent()
        vm.onAction(ItemAction.Edit.SetMembers("assignees", listOf("u3")))
        runCurrent()
        vm.onAction(ItemAction.Edit.SetMembers("assignees", emptyList()))
        runCurrent()

        assertEquals(
            listOf<Map<String, FieldValue?>>(
                mapOf("assignees" to FieldValue.Members(listOf("u1", "u3"))),
                mapOf("assignees" to FieldValue.Members(listOf("u3"))),
                mapOf("assignees" to FieldValue.Members(emptyList())),
            ),
            collections.updates.map { it.third },
        )
        vm.close()
    }

    @Test fun `a viewer sees the assignees by name and cannot change them`() = runTest(dispatcher) {
        val vm = item(SpaceRole.VIEWER, listOf("u1", "u4"))
        assertEquals(FieldContent.Members(listOf(JANA, KAREL_FORMER)), vm.assigneeField().content)
        assertFalse(vm.assigneeField().editable)

        vm.onAction(ItemAction.Edit.SetMembers("assignees", listOf("u3")))
        runCurrent()

        assertTrue(collections.updates.isEmpty())
        vm.close()
    }

    @Test fun `an editor assigns two members of a task and removes one through the sheet`() = runTest(dispatcher) {
        val vm = sheet(aTask("t1"))
        assertEquals(emptyList(), vm.state.value.assignees)

        vm.onAction(ItemDetailsAction.SetAssignees(listOf("u1", "u3", "u1")))
        runCurrent()
        assertEquals(listOf(JANA, EVA_MEMBER), vm.state.value.assignees)
        vm.onAction(ItemDetailsAction.SetAssignees(listOf("u1")))
        runCurrent()
        assertEquals(listOf(JANA), vm.state.value.assignees)

        assertEquals(
            listOf(ItemChange.Assignees(listOf("u1", "u3")), ItemChange.Assignees(listOf("u1"))),
            work.updates.map { it.second },
        )
        vm.close()
    }

    @Test fun `a former member who is still assigned is named as former and can be removed`() = runTest(dispatcher) {
        val vm = sheet(aTask("t1", assignees = listOf("u4", "u3")))
        assertEquals(listOf(KAREL_FORMER, EVA_MEMBER), vm.state.value.assignees)

        vm.onAction(ItemDetailsAction.SetAssignees(listOf("u3")))
        runCurrent()

        assertEquals(listOf(EVA_MEMBER), vm.state.value.assignees)
        assertEquals(listOf(ItemChange.Assignees(listOf("u3"))), work.updates.map { it.second })
        vm.close()
    }

    @Test fun `the sheet writes nothing for the same members and nothing for a viewer or an event`() =
        runTest(dispatcher) {
            val same = sheet(aTask("t1", assignees = listOf("u1", "u3")))
            same.onAction(ItemDetailsAction.SetAssignees(listOf("u3", "u1")))
            runCurrent()
            same.close()

            val viewer = sheet(aTask("t1"), accessAs(SpaceRole.VIEWER))
            viewer.onAction(ItemDetailsAction.SetAssignees(listOf("u1")))
            runCurrent()
            viewer.close()

            val event = sheet(aTask("e1").copy(kind = ItemKind.EVENT))
            event.onAction(ItemDetailsAction.SetAssignees(listOf("u1")))
            runCurrent()
            event.close()

            assertTrue(work.updates.isEmpty(), "${work.updates}")
        }

    @Test fun `the tasks assigned to me are asked for with the signed-in member and the other lists with none`() =
        runTest(dispatcher) {
            work.onTasksOf = { _, assignee ->
                RepositoryResult.Content(
                    if (assignee == "u1") listOf(aTask("mine")) else listOf(aTask("mine"), aTask("theirs")),
                )
            }
            val vm = tasks(accessAs(SpaceRole.EDITOR), directoryOf(me = "u1"))
            val ids = { vm.state.value.groups.flatMap { g -> g.rows.map { it.id } } }
            assertEquals(listOf("mine", "theirs"), ids())

            vm.onAction(TasksAction.SelectTab(TasksTab.ASSIGNED_TO_ME))
            runCurrent()
            assertEquals(TasksTab.ASSIGNED_TO_ME, vm.state.value.tab)
            assertEquals(listOf("mine"), ids())

            vm.onAction(TasksAction.SelectTab(TasksTab.ALL))
            runCurrent()
            vm.onAction(TasksAction.SelectTab(TasksTab.PLANNED))
            runCurrent()

            assertEquals(
                listOf<Pair<TaskScope, String?>>(
                    TaskScope.TODAY to null,
                    TaskScope.ALL to "u1",
                    TaskScope.ALL to null,
                    TaskScope.PLANNED to null,
                ),
                work.taskQueries,
            )
            vm.close()
        }

    @Test fun `a list of the tasks assigned to me is not offered outside a space`() = runTest(dispatcher) {
        val vm = tasks(null, null)

        vm.onAction(TasksAction.SelectTab(TasksTab.ASSIGNED_TO_ME))
        runCurrent()

        assertEquals(TasksTab.TODAY, vm.state.value.tab)
        assertEquals(listOf<Pair<TaskScope, String?>>(TaskScope.TODAY to null), work.taskQueries)
        vm.close()
    }

    @Test fun `a list of the tasks assigned to me is not the start of a screen without a directory`() =
        runTest(dispatcher) {
            val start = TasksStart(tab = TasksTab.ASSIGNED_TO_ME)
            val withoutAccess = tasks(null, null, start)
            val withoutDirectory = tasks(accessAs(SpaceRole.EDITOR), null, start)

            assertEquals(TasksTab.ALL, withoutAccess.state.value.tab)
            assertEquals(TasksTab.ALL, withoutDirectory.state.value.tab)
            withoutDirectory.onAction(TasksAction.SelectTab(TasksTab.ASSIGNED_TO_ME))
            runCurrent()

            assertEquals(TasksTab.ALL, withoutDirectory.state.value.tab)
            assertEquals(TasksPhase.CONTENT, withoutDirectory.state.value.phase)
            assertEquals(List<Pair<TaskScope, String?>>(2) { TaskScope.ALL to null }, work.taskQueries)
            withoutAccess.close()
            withoutDirectory.close()
        }
}
