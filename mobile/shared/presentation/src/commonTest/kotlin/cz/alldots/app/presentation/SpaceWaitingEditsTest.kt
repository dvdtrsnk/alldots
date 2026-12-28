package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * What the screens do with an edit of an item that waits, also when its person becomes a viewer of the space meanwhile,
 * and with a refused change of the personal tenant.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SpaceWaitingEditsTest : MainDispatcherTest() {
    private val work = FakeWork()
    private val collections = FakeCollections()

    /** The task as the server holds it: a write that names another version is refused. */
    private var stored = aTask("t1").copy(title = "Plan", description = "Old", version = "1")

    private fun edited(edit: (WorkItem) -> WorkItem) {
        stored = edit(stored).copy(version = "${stored.version.toInt() + 1}")
    }

    private fun serveTask() {
        work.onLoad = { _, _ -> RepositoryResult.Content(stored) }
        work.onUpdate = { item, change ->
            if (item.version != stored.version) {
                RepositoryResult.Failure(FailureKind.REJECTED)
            } else {
                edited { if (change is ItemChange.Title) it.copy(title = change.text) else it }
                RepositoryResult.Content(stored)
            }
        }
    }

    private fun TestScope.sheet(access: SpaceAccess?): ItemDetailsViewModel {
        serveTask()
        val vm = work.factory(access, directoryOf()).itemDetailsViewModel(ItemKind.TASK, "t1")
        runCurrent()
        return vm
    }

    @Test fun `in the personal tenant the change is made again as today`() = runTest(dispatcher) {
        val vm = sheet(access = null)
        edited { it.copy(title = "On the web") }

        vm.onAction(ItemDetailsAction.SetTitle("Mine"))
        runCurrent()

        assertEquals("Mine", stored.title)
        assertNull(vm.state.value.notice)
        vm.close()
    }

    /** The project as the server holds it, for the page of an item. */
    private var project: CollectionItem = projectItem("p1", "Plan").copy(version = "1")

    private fun TestScope.page(access: SpaceAccess): ItemViewModel {
        collections.itemAnswer = { RepositoryResult.Content(project) }
        collections.updateAnswer = {
            val (_, version, changes) = collections.updates.last()
            if (version != project.version) {
                failure(FailureKind.REJECTED)
            } else {
                saved(changes)
                RepositoryResult.Content(project)
            }
        }
        val vm = CollectionViewModelFactory(
            collections,
            collections,
            items = work.itemRepository,
            undo = work.undo,
            access = access,
        ).itemViewModel("p1", "projects")
        runCurrent()
        return vm
    }

    private fun saved(changes: Map<String, FieldValue?>) {
        val left = project.values.filterKeys { it !in changes }
        val set = changes.mapNotNull { (key, value) -> value?.let { key to it } }
        project = project.copy(values = left + set, version = "${project.version.toInt() + 1}")
    }

    /** The [edit] waits behind a rename; [meanwhile] happens before the rename is answered. */
    private suspend fun TestScope.editBehindRename(
        edit: ItemAction.Edit = ItemAction.Edit.SetNumber("budget", 2000.0),
        meanwhile: (SpaceAccess) -> Unit,
    ): ItemViewModel {
        val access = accessAs(SpaceRole.EDITOR)
        val vm = page(access)
        val answer = collections.updateAnswer
        val sent = CompletableDeferred<Unit>()
        collections.updateAnswer = {
            val result = answer()
            sent.await()
            result
        }
        vm.onAction(ItemAction.Edit.Rename("Mine"))
        runCurrent()
        vm.onAction(edit)
        runCurrent()
        meanwhile(access)
        runCurrent()
        sent.complete(Unit)
        runCurrent()
        return vm
    }

    private val budgets get() = collections.updates.mapNotNull { it.third["budget"] }

    @Test fun `an edit that waits when its person becomes a viewer is said to be refused`() =
        runTest(dispatcher) {
            val vm = editBehindRename { it.writeRefused() }

            assertEquals("budget", vm.state.value.writeFailure?.propertyKey)
            assertTrue(budgets.isEmpty(), "$budgets")
            vm.close()
        }

    @Test fun `a new choice that waits when its person becomes a viewer fails as a change of the choices`() =
        runTest(dispatcher) {
            val vm = editBehindRename(ItemAction.Edit.AddChoice("tags", "Client")) { it.writeRefused() }

            assertEquals(ItemWriteFailure("tags", FailureKind.REJECTED), vm.state.value.choiceFailure)
            assertNull(vm.state.value.writeFailure)
            assertTrue(collections.calls.none { it.startsWith("addOption") })
            vm.close()
        }

    @Test fun `an edit that waits is written when its person can still edit`() = runTest(dispatcher) {
        val vm = editBehindRename { }

        assertEquals(listOf<FieldValue>(FieldValue.Number(2000.0)), budgets)
        assertNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `an edit that waited behind one of the same property is written over the person's own value`() =
        runTest(dispatcher) {
            val vm = page(accessAs(SpaceRole.EDITOR))
            vm.onAction(ItemAction.Edit.SetNumber("budget", 1000.0))
            vm.onAction(ItemAction.Edit.SetNumber("budget", 2000.0))
            runCurrent()

            assertEquals(listOf<FieldValue>(FieldValue.Number(1000.0), FieldValue.Number(2000.0)), budgets)
            assertEquals(FieldValue.Number(2000.0), project.values["budget"])
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `an edit that waited keeps another property that a member changed meanwhile`() =
        runTest(dispatcher) {
            val vm = editBehindRename { saved(mapOf("status" to FieldValue.Choices(listOf("done")))) }

            assertEquals(FieldValue.Number(2000.0), project.values["budget"])
            assertEquals(FieldValue.Choices(listOf("done")), project.values["status"])
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }
}
