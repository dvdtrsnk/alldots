package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The mark of a shared project on the project of the sheet's item, which the item's own answer does not carry. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsSharedMarkTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private var reads = 0
    private var onRead: suspend () -> Unit = {}

    init {
        SharedProjectsFixture(fake)
    }

    private val catalog = object : CatalogRepository by fake.catalog {
        override suspend fun projects(): RepositoryResult<List<ProjectRef>> {
            heldBack()?.let { return it }
            reads += 1
            onRead()
            return fake.catalog.projects()
        }
    }

    private fun TestScope.open(item: WorkItem, own: Tenant): ItemDetailsViewModel {
        var stored = item
        fake.onLoad = { _, _ -> RepositoryResult.Content(stored) }
        // A write answers with the item as it is stored, which names another project without saying what it is.
        fake.onUpdate = { current, change ->
            if (change is ItemChange.Project) {
                val chosen = listOf(SHARED_PROJECT, SHARED_SUBPROJECT).first { it.id == change.projectId }
                stored = current.copy(project = named(chosen))
            }
            RepositoryResult.Content(stored)
        }
        val vm = fake.factory(choices = ProjectChoices(own, catalog, FakeMoves()))
            .itemDetailsViewModel(item.kind, item.id)
        runCurrent()
        return vm
    }

    /** The project as the item's own answer names it, without saying whether it is shared. */
    private fun named(project: ProjectRef) = ProjectRef(project.id, project.title, project.color)

    private fun shared(kind: ItemKind, project: ProjectRef?) =
        aTask("t", project = project).copy(kind = kind).inSpace()

    @Test fun `the mark stays after an edit and after the project is chosen again`() = runTest(dispatcher) {
        listOf(ItemKind.TASK, ItemKind.EVENT).forEach { kind ->
            val vm = open(shared(kind, named(SHARED_PROJECT)), Tenant.Space("s1"))
            assertEquals(true, vm.state.value.project?.isShared, "$kind")

            vm.onAction(ItemDetailsAction.SetTitle("New"))
            runCurrent()
            assertEquals(true, vm.state.value.project?.isShared, "$kind edited")

            vm.onAction(ItemDetailsAction.SelectProject(SHARED_SUBPROJECT.id))
            runCurrent()
            assertEquals(false, vm.state.value.project?.isShared, "$kind in the subproject")

            vm.onAction(ItemDetailsAction.SelectProject(SHARED_PROJECT.id))
            runCurrent()
            assertEquals(true, vm.state.value.project?.isShared, "$kind chosen again")
            vm.close()
        }
    }

    @Test fun `an item without a project and one of the person's own ask nothing`() = runTest(dispatcher) {
        open(shared(ItemKind.TASK, project = null), Tenant.Space("s1")).close()
        open(aTask("t", project = named(OWN_PROJECT)), Tenant.Personal).close()

        assertEquals(0, reads)
    }

    @Test fun `a catalog that cannot be read gives no mark and no notice`() = runTest(dispatcher) {
        fake.projectAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

        val vm = open(shared(ItemKind.TASK, named(SHARED_PROJECT)), Tenant.Space("s1"))

        assertEquals(1, reads)
        assertEquals(false, vm.state.value.project?.isShared)
        assertNull(vm.state.value.notice)
    }

    @Test fun `a failed read is not repeated until the page is opened again`() = runTest(dispatcher) {
        onRead = { error("broken") }
        val vm = open(shared(ItemKind.TASK, named(SHARED_PROJECT)), Tenant.Space("s1"))
        onRead = {}

        vm.onAction(ItemDetailsAction.SetTitle("New"))
        runCurrent()

        assertEquals(1, reads)
        val again = open(shared(ItemKind.TASK, named(SHARED_PROJECT)), Tenant.Space("s1"))
        assertEquals(2, reads)
        assertEquals(true, again.state.value.project?.isShared)
    }

    @Test fun `a catalog that throws leaves the project unmarked`() = runTest(dispatcher) {
        onRead = { error("broken") }

        val vm = open(shared(ItemKind.TASK, named(SHARED_PROJECT)), Tenant.Space("s1"))

        assertEquals(false, vm.state.value.project?.isShared)
        assertNull(vm.state.value.notice)
    }

    @Test fun `an answer that comes after the sheet closed changes nothing`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        onRead = { withContext(NonCancellable) { gate.await() } }
        val vm = open(shared(ItemKind.TASK, named(SHARED_PROJECT)), Tenant.Space("s1"))
        val shown = vm.state.value

        vm.close()
        gate.complete(Unit)
        runCurrent()

        assertEquals(shown, vm.state.value)
    }
}
