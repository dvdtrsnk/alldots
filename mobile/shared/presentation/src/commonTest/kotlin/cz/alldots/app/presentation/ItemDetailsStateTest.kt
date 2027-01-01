package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What the sheet shows while its writes and its deletion end one after the other, and what it derives from the item. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsStateTest : MainDispatcherTest() {
    private val fake = FakeWork()

    @Test fun `a delete refused after a write that was refused meanwhile shows the server's item`() =
        runTest(dispatcher) {
            fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1").copy(title = "Odeslat fakturu")) }
            val vm = fake.factory().itemDetailsViewModel(ItemKind.TASK, "t1")
            runCurrent()
            val write = CompletableDeferred<Unit>()
            val delete = CompletableDeferred<Unit>()
            fake.onUpdate = { _, _ ->
                write.await()
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            fake.onDelete = { _, _ ->
                delete.await()
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            vm.onAction(ItemDetailsAction.SetTitle("Jiný"))
            vm.onAction(ItemDetailsAction.Delete)
            write.complete(Unit)
            runCurrent()
            assertEquals("Jiný", vm.state.value.title)
            assertTrue(vm.state.value.saving)

            delete.complete(Unit)
            runCurrent()
            assertEquals("Odeslat fakturu", vm.state.value.title)
            assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.notice)
            assertFalse(vm.state.value.saving)
            vm.close()
        }

    @Test fun `an occurrence names the id it is stored under once a change stored it`() = runTest(dispatcher) {
        for (kind in ItemKind.entries) {
            val projected = aTask("s1@2026-10-16", seriesId = "s1").copy(kind = kind)
            fake.onLoad = { _, _ -> RepositoryResult.Content(projected) }
            fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(id = "t9", version = "v2")) }
            val vm = fake.factory().itemDetailsViewModel(kind, projected.id)
            assertNull(vm.state.value.storedId, "$kind, before it is read")
            runCurrent()
            assertEquals(ItemDetailsPhase.CONTENT, vm.state.value.phase)
            assertNull(vm.state.value.storedId, "$kind")

            vm.onAction(ItemDetailsAction.SetDescription("Text"))
            assertNull(vm.state.value.storedId, "$kind, while it is being stored")
            runCurrent()
            assertEquals("t9", vm.state.value.storedId, "$kind")
            vm.close()
        }
    }

    @Test fun `a stored item names its own id`() = runTest(dispatcher) {
        fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1")) }
        val vm = fake.factory().itemDetailsViewModel(ItemKind.TASK, "t1")
        runCurrent()
        assertEquals("t1", vm.state.value.storedId)
        vm.close()
    }

    @Test fun `only the repeat of a closed occurrence is locked`() {
        val open = ItemDetailsState(repeat = TaskRepeat.DAILY)
        assertNull(open.repeatLock)
        assertEquals(RepeatLock.DONE, open.copy(done = true).repeatLock)
        assertEquals(RepeatLock.SKIPPED, open.copy(skipped = true).repeatLock)
        assertEquals(RepeatLock.MISSED, open.copy(missed = true).repeatLock)
        assertNull(ItemDetailsState(done = true).repeatLock)
    }
}
