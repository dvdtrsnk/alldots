package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

/** The Podrobnosti sheet reading its item again after a change made outside its window. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsChangesTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val task = aTask("t1").copy(title = "Odeslat fakturu")

    private fun serving(title: String) {
        fake.onLoad = { _, _ -> RepositoryResult.Content(task.copy(title = title)) }
    }

    private fun sheet(): ItemDetailsViewModel = fake.factory().itemDetailsViewModel(task.kind, task.id)

    @Test fun `a change on the server shows the item as it is now`() = runTest(dispatcher) {
        serving("Odeslat fakturu")
        val vm = sheet()
        runCurrent()
        serving("Renamed elsewhere")
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals("Renamed elsewhere", vm.state.value.title)
        vm.close()
    }

    @Test fun `a change the window learns of from outside shows the item as it is now`() = runTest(dispatcher) {
        serving("Odeslat fakturu")
        val vm = sheet()
        runCurrent()
        serving("Renamed on another device")
        fake.elsewhere.emit(Unit)
        runCurrent()
        assertEquals("Renamed on another device", vm.state.value.title)
        vm.close()
    }

    @Test fun `a write announced in the window is not read back`() = runTest(dispatcher) {
        serving("Odeslat fakturu")
        val vm = sheet()
        runCurrent()
        var reads = 0
        fake.onLoad = { _, _ ->
            reads += 1
            RepositoryResult.Content(task.copy(title = "Read back"))
        }
        fake.changes.announce()
        runCurrent()
        assertEquals(0, reads)
        assertEquals("Odeslat fakturu", vm.state.value.title)
        vm.close()
    }

    @Test fun `an item deleted elsewhere closes the sheet`() = runTest(dispatcher) {
        serving("Odeslat fakturu")
        val vm = sheet()
        val received = mutableListOf<ItemDetailsEffect>()
        backgroundScope.launch { vm.effects.collect { received += it } }
        runCurrent()
        fake.onLoad = { _, _ -> RepositoryResult.Failure(FailureKind.NOT_FOUND) }
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals(listOf<ItemDetailsEffect>(ItemDetailsEffect.Deleted), received)
        vm.close()
    }

    @Test fun `a reread that fails otherwise keeps the item shown`() = runTest(dispatcher) {
        serving("Odeslat fakturu")
        val vm = sheet()
        val received = mutableListOf<ItemDetailsEffect>()
        backgroundScope.launch { vm.effects.collect { received += it } }
        runCurrent()
        fake.onLoad = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals("Odeslat fakturu", vm.state.value.title)
        assertEquals(ItemDetailsPhase.CONTENT, vm.state.value.phase)
        assertEquals(emptyList(), received)
        vm.close()
    }

    @Test fun `a reread answering while the sheet writes is dropped`() = runTest(dispatcher) {
        serving("Odeslat fakturu")
        val vm = sheet()
        runCurrent()
        val reread = CompletableDeferred<Unit>()
        fake.onLoad = { _, _ ->
            reread.await()
            RepositoryResult.Content(task.copy(title = "Old version from the server"))
        }
        fake.serverChanges.emit(Unit)
        runCurrent()
        val written = CompletableDeferred<Unit>()
        fake.onUpdate = { item, _ ->
            written.await()
            RepositoryResult.Content(item.copy(title = "Mine"))
        }
        vm.onAction(ItemDetailsAction.SetTitle("Mine"))
        runCurrent()
        reread.complete(Unit)
        runCurrent()
        assertEquals("Mine", vm.state.value.title)
        serving("Mine")
        written.complete(Unit)
        runCurrent()
        assertEquals("Mine", vm.state.value.title)
        vm.close()
    }

    @Test fun `the reload after a failed write does not overwrite an edit whose write is still under way`() =
        runTest(dispatcher) {
            serving("Odeslat fakturu")
            val vm = sheet()
            runCurrent()
            val reload = CompletableDeferred<Unit>()
            val secondWrite = CompletableDeferred<Unit>()
            fake.onLoad = { _, _ ->
                reload.await()
                RepositoryResult.Content(task)
            }
            fake.onUpdate = { item, change ->
                if (change == ItemChange.Title("Second")) {
                    secondWrite.await()
                    RepositoryResult.Content(item.copy(title = "Second"))
                } else {
                    RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                }
            }

            vm.onAction(ItemDetailsAction.SetPlace("Office"))
            vm.onAction(ItemDetailsAction.SetTitle("Second"))
            runCurrent()
            reload.complete(Unit)
            runCurrent()

            assertEquals("Second", vm.state.value.title)
            secondWrite.complete(Unit)
            runCurrent()
            assertEquals("Second", vm.state.value.title)
            assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.notice)
            vm.close()
        }

    @Test fun `an item read before an edit that is stored first does not replace it`() = runTest(dispatcher) {
        val reloads: List<Pair<String, suspend (ItemDetailsViewModel) -> Unit>> = listOf(
            "after a change elsewhere" to { _ -> fake.serverChanges.emit(Unit) },
            "after a refused edit" to { vm -> vm.onAction(ItemDetailsAction.SetPlace("Refused")) },
        )
        for ((name, reload) in reloads) {
            serving("Odeslat fakturu")
            val vm = sheet()
            runCurrent()
            val answer = CompletableDeferred<Unit>()
            fake.onLoad = { _, _ ->
                answer.await()
                RepositoryResult.Content(task)
            }
            fake.onUpdate = { item, change ->
                if (change == ItemChange.Title("Mine")) {
                    RepositoryResult.Content(item.copy(title = "Mine"))
                } else {
                    RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                }
            }
            reload(vm)
            runCurrent()
            vm.onAction(ItemDetailsAction.SetTitle("Mine"))
            runCurrent()
            assertFalse(vm.state.value.saving, name)

            answer.complete(Unit)
            runCurrent()
            assertEquals("Mine", vm.state.value.title, name)
            vm.close()
        }
    }

    @Test fun `a change while the sheet writes is not read`() = runTest(dispatcher) {
        serving("Odeslat fakturu")
        val vm = sheet()
        runCurrent()
        val written = CompletableDeferred<Unit>()
        fake.onUpdate = { item, _ ->
            written.await()
            RepositoryResult.Content(item.copy(title = "Mine"))
        }
        vm.onAction(ItemDetailsAction.SetTitle("Mine"))
        runCurrent()
        var reads = 0
        fake.onLoad = { _, _ ->
            reads += 1
            RepositoryResult.Content(task.copy(title = "Old version from the server"))
        }
        fake.serverChanges.emit(Unit)
        runCurrent()
        assertEquals(0, reads)
        serving("Mine")
        written.complete(Unit)
        runCurrent()
        assertEquals("Mine", vm.state.value.title)
        vm.close()
    }
}
