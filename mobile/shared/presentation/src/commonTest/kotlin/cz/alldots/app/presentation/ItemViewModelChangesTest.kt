package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.DeleteImpact
import cz.alldots.app.domain.PageContent
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The item screen and the writes made elsewhere in its window. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemViewModelChangesTest : MainDispatcherTest() {
    private val fake = FakeCollections()

    @Test fun `a write elsewhere in the window reads the item again`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
        val vm = CollectionViewModelFactory(fake, fake, changes).itemViewModel("p1", "projects")
        runCurrent()
        assertEquals("Alldots iOS", vm.state.value.header?.title)
        val reads = fake.itemReads
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Renamed elsewhere")) }
        changes.emit(Unit)
        runCurrent()
        assertEquals(reads + 1, fake.itemReads)
        assertEquals("Renamed elsewhere", vm.state.value.header?.title)
        vm.close()
    }

    @Test fun `a write refused for an old version is retried by the person with the version read after it`() =
        runTest(dispatcher) {
            val project = projectItem("p1", "Alldots iOS")
            fake.itemAnswer = { RepositoryResult.Content(project) }
            val vm = CollectionViewModelFactory(fake, fake).itemViewModel("p1", "projects")
            runCurrent()
            fake.updateAnswer = { failure(FailureKind.REJECTED) }
            fake.itemAnswer = { RepositoryResult.Content(project.copy(version = "v2")) }
            vm.onAction(ItemAction.Edit.SetNumber("budget", 2000.0))
            runCurrent()
            assertEquals(ItemWriteFailure("budget", FailureKind.REJECTED), vm.state.value.writeFailure)
            fake.updateAnswer = { RepositoryResult.Content(project.copy(version = "v3")) }
            vm.onAction(ItemAction.Edit.SetNumber("budget", 2000.0))
            runCurrent()
            assertEquals(listOf(project.version, "v2"), fake.updates.map { it.second })
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `closing the confirmation while the deletion is sent does not call the deletion back`() =
        runTest(dispatcher) {
            fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
            fake.impactAnswer = { RepositoryResult.Content(DeleteImpact(emptyList(), 0, 0, 0, 0, 0, 0)) }
            val vm = CollectionViewModelFactory(fake, fake).itemViewModel("p1", "projects")
            runCurrent()
            vm.onAction(ItemAction.Deletion.Request)
            runCurrent()
            val gate = CompletableDeferred<Unit>()
            fake.unitAnswer = {
                gate.await()
                RepositoryResult.Content(Unit)
            }
            vm.onAction(ItemAction.Deletion.Confirm)
            runCurrent()
            // The system dialog closes as its button is tapped and reports that as a cancel.
            vm.onAction(ItemAction.Deletion.Cancel)
            assertTrue(vm.state.value.deletion?.deleting == true)
            gate.complete(Unit)
            runCurrent()
            assertTrue("delete:p1" in fake.calls)
            assertTrue(vm.state.value.deleted)
            assertNull(vm.state.value.deletion)
            vm.close()
        }

    @Test fun `a change elsewhere reads the page again in place and a new version replaces the one shown`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
            fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
            fake.pageAnswer = { RepositoryResult.Content(PageContent("First", "e1")) }
            val vm = CollectionViewModelFactory(fake, fake, changes).itemViewModel("p1", "projects")
            runCurrent()
            assertEquals(PageView(PageStatus.READY, "First", null, "e1"), vm.state.value.page)
            fake.pageAnswer = { RepositoryResult.Content(PageContent("Edited elsewhere", "e2")) }
            changes.emit(Unit)
            runCurrent()
            assertEquals(PageView(PageStatus.READY, "Edited elsewhere", null, "e2"), vm.state.value.page)
            vm.close()
        }

    @Test fun `changes during a reread of the page do not stop it and are followed by one more`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
        fake.pageAnswer = { RepositoryResult.Content(PageContent("First", "e1")) }
        val vm = CollectionViewModelFactory(fake, fake, changes).itemViewModel("p1", "projects")
        runCurrent()
        val gate = CompletableDeferred<Unit>()
        var reads = 0
        var ended = 0
        fake.pageAnswer = {
            reads += 1
            val read = reads
            gate.await()
            ended += 1
            RepositoryResult.Content(PageContent("Read $read", "r$read"))
        }
        repeat(3) {
            changes.emit(Unit)
            runCurrent()
        }
        assertEquals(1, reads)
        assertEquals("First", vm.state.value.page.markdown)
        gate.complete(Unit)
        runCurrent()
        assertEquals(2, reads)
        assertEquals(2, ended)
        assertEquals(PageView(PageStatus.READY, "Read 2", null, "r2"), vm.state.value.page)
        vm.close()
    }

    @Test fun `a change during the first read of an item still loads its page`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val vm = itemReadWhileAChangeArrives(changes) { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
        assertEquals(PageView(PageStatus.READY, "First", null, "e1"), vm.state.value.page)
        vm.close()
    }

    @Test fun `a change during the first read of an item shows the failure of the read after it`() =
        runTest(dispatcher) {
            val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
            val vm = itemReadWhileAChangeArrives(changes) { failure(FailureKind.UNAVAILABLE) }
            assertEquals(ItemPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
            vm.close()
        }

    /** An item whose first read is out when [changes] reports a change, and is refused; the read after it gets [second]. */
    private suspend fun TestScope.itemReadWhileAChangeArrives(
        changes: MutableSharedFlow<Unit>,
        second: () -> RepositoryResult<CollectionItem>,
    ): ItemViewModel {
        val gate = CompletableDeferred<Unit>()
        fake.itemAnswer = {
            gate.await()
            failure(FailureKind.REJECTED)
        }
        fake.pageAnswer = { RepositoryResult.Content(PageContent("First", "e1")) }
        val vm = CollectionViewModelFactory(fake, fake, changes).itemViewModel("p1", "projects")
        runCurrent()
        fake.itemAnswer = { second() }
        changes.emit(Unit)
        runCurrent()
        assertEquals(ItemPhase.LOADING, vm.state.value.phase)
        gate.complete(Unit)
        runCurrent()
        return vm
    }

    @Test fun `a page reread that fails keeps the page shown`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
        fake.pageAnswer = { RepositoryResult.Content(PageContent("First", "e1")) }
        val vm = CollectionViewModelFactory(fake, fake, changes).itemViewModel("p1", "projects")
        runCurrent()
        fake.pageAnswer = { failure(FailureKind.UNAVAILABLE) }
        changes.emit(Unit)
        runCurrent()
        assertEquals(PageView(PageStatus.READY, "First", null, "e1"), vm.state.value.page)
        vm.close()
    }

    @Test fun `a page that failed to load is not reread on a change`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
        fake.pageAnswer = { failure(FailureKind.UNAVAILABLE) }
        val vm = CollectionViewModelFactory(fake, fake, changes).itemViewModel("p1", "projects")
        runCurrent()
        assertEquals(PageStatus.ERROR, vm.state.value.page.status)
        fake.pageAnswer = { RepositoryResult.Content(PageContent("Later", "e2")) }
        changes.emit(Unit)
        runCurrent()
        assertEquals(PageStatus.ERROR, vm.state.value.page.status)
        vm.close()
    }

    @Test fun `an item deleted elsewhere closes its screen`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
        val vm = CollectionViewModelFactory(fake, fake, changes).itemViewModel("p1", "projects")
        val seen = mutableListOf<ItemEffect>()
        backgroundScope.launch { vm.effects.collect { seen += it } }
        runCurrent()
        fake.itemAnswer = { failure(FailureKind.NOT_FOUND) }
        changes.emit(Unit)
        runCurrent()
        assertTrue(vm.state.value.deleted)
        assertEquals(listOf<ItemEffect>(ItemEffect.Close), seen)
        vm.close()
    }

    @Test fun `a quiet read that fails otherwise keeps the item shown`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
        val vm = CollectionViewModelFactory(fake, fake, changes).itemViewModel("p1", "projects")
        runCurrent()
        fake.itemAnswer = { failure(FailureKind.UNAVAILABLE) }
        changes.emit(Unit)
        runCurrent()
        assertFalse(vm.state.value.deleted)
        assertEquals("Alldots iOS", vm.state.value.header?.title)
        vm.close()
    }

    @Test fun `a refresh keeps the item on screen and a newer read supersedes an older one`() = runTest(dispatcher) {
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
        val vm = CollectionViewModelFactory(fake, fake).itemViewModel("p1", "projects")
        runCurrent()
        val slow = CompletableDeferred<Unit>()
        var reads = 0
        fake.itemAnswer = {
            reads += 1
            if (reads == 1) withContext(NonCancellable) { slow.await() }
            RepositoryResult.Content(projectItem("p1", if (reads == 1) "Old" else "Newer"))
        }
        vm.onAction(ItemAction.Refresh)
        assertEquals("Alldots iOS", vm.state.value.header?.title)
        runCurrent()
        vm.onAction(ItemAction.Refresh)
        runCurrent()
        assertEquals("Newer", vm.state.value.header?.title)
        slow.complete(Unit)
        runCurrent()
        assertEquals("Newer", vm.state.value.header?.title)
        vm.close()
    }
}
