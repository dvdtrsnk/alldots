package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The item screen of an app module that is switched off while the screen is open. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemViewModelSwitchedOffTest : MainDispatcherTest() {
    private val fake = FakeCollections().apply { schemaAnswer = { RepositoryResult.Content(appModulesSchema) } }
    private val switched = SwitchedOff()
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    private val factory = CollectionViewModelFactory(fake, fake, changes, switched.flow)

    private fun TestScope.open(id: String, hint: String): Pair<ItemViewModel, List<ItemEffect>> {
        val seen = mutableListOf<ItemEffect>()
        val vm = factory.itemViewModel(id, hint)
        backgroundScope.launch { vm.effects.collect { seen += it } }
        runCurrent()
        return vm to seen
    }

    @Test fun `an item of an app module that is switched off leaves once and shows nothing of itself`() =
        runTest(dispatcher) {
            fake.itemAnswer = { RepositoryResult.Content(bookItem("b1", "Dune")) }
            val (vm, seen) = open("b1", "books")
            assertEquals("Dune", vm.state.value.header?.title)
            val shown = mutableListOf<ItemState>()
            backgroundScope.launch { vm.state.collect { shown += it } }
            runCurrent()
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertEquals(ItemState(deleted = true), vm.state.value)
            assertEquals(listOf<ItemEffect>(ItemEffect.Close), seen)
            assertTrue(vm.isClosed)
            assertTrue(shown.none { it.phase == ItemPhase.ERROR || it.failure != null })
            vm.close()
        }

    @Test fun `an item leaves once however many times its app module is reported off or it is read again`() =
        runTest(dispatcher) {
            fake.itemAnswer = { RepositoryResult.Content(bookItem("b1", "Dune")) }
            val (vm, seen) = open("b1", "books")
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            switched.switchOn(AppModuleKey.BOOKS)
            runCurrent()
            switched.switchOff(AppModuleKey.BOOKS, AppModuleKey.RECIPES)
            runCurrent()
            val reads = fake.itemReads
            changes.emit(Unit)
            vm.onAction(ItemAction.Retry)
            runCurrent()
            assertEquals(reads, fake.itemReads)
            assertEquals(listOf<ItemEffect>(ItemEffect.Close), seen)
            vm.close()
        }

    @Test fun `an item of another app module or of none stays when a module is switched off`() = runTest(dispatcher) {
        fake.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alldots iOS")) }
        val (project, projectSeen) = open("p1", "projects")
        fake.itemAnswer = { RepositoryResult.Content(bookItem("b1", "Dune")) }
        val (book, bookSeen) = open("b1", "books")
        switched.switchOff(AppModuleKey.MOVIES)
        runCurrent()
        assertTrue(projectSeen.isEmpty() && bookSeen.isEmpty())
        switched.switchOff(AppModuleKey.BOOKS)
        runCurrent()
        assertEquals("Alldots iOS", project.state.value.header?.title)
        assertFalse(project.state.value.deleted)
        assertTrue(projectSeen.isEmpty())
        assertEquals(listOf<ItemEffect>(ItemEffect.Close), bookSeen)
        project.close()
        book.close()
    }

    @Test fun `an item of every app module leaves for its own module and for no other`() = runTest(dispatcher) {
        val opened = AppModuleKey.entries.associateWith { module ->
            fake.itemAnswer = { RepositoryResult.Content(moduleItem(module, "i-${module.wireKey}", "Row")) }
            open("i-${module.wireKey}", module.wireKey)
        }
        val left = mutableSetOf<AppModuleKey>()
        for (module in AppModuleKey.entries) {
            switched.switchOff(module)
            runCurrent()
            left += module
            opened.forEach { (other, screen) ->
                val (vm, seen) = screen
                if (other in left) {
                    assertEquals(listOf<ItemEffect>(ItemEffect.Close), seen, "$other leaves")
                    assertTrue(vm.isClosed)
                } else {
                    assertTrue(seen.isEmpty(), "$other stays while $left are off")
                    assertFalse(vm.state.value.deleted)
                }
            }
        }
        opened.values.forEach { it.first.close() }
    }

    @Test fun `an item that is not read yet is not asked to leave`() = runTest(dispatcher) {
        fake.itemAnswer = {
            kotlinx.coroutines.awaitCancellation()
        }
        val (vm, seen) = open("b1", "books")
        switched.switchOff(AppModuleKey.BOOKS)
        runCurrent()
        assertEquals(ItemPhase.LOADING, vm.state.value.phase)
        assertFalse(vm.state.value.deleted)
        assertTrue(seen.isEmpty())
        vm.close()
    }

    @Test fun `an item that is gone for the server before the list says so closes once`() = runTest(dispatcher) {
        fake.itemAnswer = { RepositoryResult.Content(bookItem("b1", "Dune")) }
        val (vm, seen) = open("b1", "books")
        fake.itemAnswer = { failure(FailureKind.NOT_FOUND) }
        changes.emit(Unit)
        runCurrent()
        assertTrue(vm.state.value.deleted)
        assertEquals(ItemPhase.CONTENT, vm.state.value.phase)
        switched.switchOff(AppModuleKey.BOOKS)
        runCurrent()
        assertEquals(listOf<ItemEffect>(ItemEffect.Close), seen)
        vm.close()
    }

    /**
     * Opens the item of Books while [gate] holds its first read, switches Books off, lets the read answer, and checks
     * that the item left without a state that shows it or a failure.
     */
    private fun TestScope.leavesWhenItsFirstReadAnswersAfterTheSwitch(gate: CompletableDeferred<Unit>) {
        val (vm, seen) = open("b1", "books")
        val shown = mutableListOf<ItemState>()
        backgroundScope.launch { vm.state.collect { shown += it } }
        runCurrent()
        switched.switchOff(AppModuleKey.BOOKS)
        runCurrent()
        assertTrue(seen.isEmpty(), "nothing is sent before the read answers")
        gate.complete(Unit)
        runCurrent()
        assertEquals(ItemState(deleted = true), vm.state.value)
        assertEquals(listOf<ItemEffect>(ItemEffect.Close), seen)
        assertTrue(vm.isClosed)
        assertTrue(shown.drop(1).all { it == ItemState(deleted = true) }, "only the start and the end were shown")
        vm.close()
    }

    @Test fun `an item read before the switch and arriving after it is not shown and the item leaves`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            fake.itemAnswer = {
                gate.await()
                RepositoryResult.Content(bookItem("b1", "Dune"))
            }
            leavesWhenItsFirstReadAnswersAfterTheSwitch(gate)
        }

    @Test fun `a first read that finds the item gone after the switch leaves and shows no error`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            fake.itemAnswer = {
                gate.await()
                failure(FailureKind.NOT_FOUND)
            }
            leavesWhenItsFirstReadAnswersAfterTheSwitch(gate)
        }

    @Test fun `an item opened while its app module is off already shows the failure of its read`() =
        runTest(dispatcher) {
            switched.switchOff(AppModuleKey.BOOKS)
            fake.itemAnswer = { failure(FailureKind.NOT_FOUND) }
            val (vm, seen) = open("b1", "books")
            assertEquals(ItemPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)
            vm.onAction(ItemAction.Retry)
            runCurrent()
            assertEquals(ItemPhase.ERROR, vm.state.value.phase)
            assertTrue(seen.isEmpty())
            assertFalse(vm.isClosed)
            vm.close()
        }

    @Test fun `an item that went off after it failed to open leaves when it is tried again`() = runTest(dispatcher) {
        fake.itemAnswer = { failure(FailureKind.UNAVAILABLE) }
        val (vm, seen) = open("b1", "books")
        assertEquals(ItemPhase.ERROR, vm.state.value.phase)
        switched.switchOff(AppModuleKey.BOOKS)
        runCurrent()
        assertTrue(seen.isEmpty())
        fake.itemAnswer = { failure(FailureKind.NOT_FOUND) }
        vm.onAction(ItemAction.Retry)
        runCurrent()
        assertEquals(ItemState(deleted = true), vm.state.value)
        assertEquals(listOf<ItemEffect>(ItemEffect.Close), seen)
        vm.close()
    }

    @Test fun `an item opened while its app module was off leaves when it went on and off again`() =
        runTest(dispatcher) {
            switched.switchOff(AppModuleKey.BOOKS)
            fake.itemAnswer = { failure(FailureKind.NOT_FOUND) }
            val (vm, seen) = open("b1", "books")
            assertEquals(ItemPhase.ERROR, vm.state.value.phase)
            switched.switchOn(AppModuleKey.BOOKS)
            runCurrent()
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            vm.onAction(ItemAction.Retry)
            runCurrent()
            assertEquals(listOf<ItemEffect>(ItemEffect.Close), seen)
            vm.close()
        }
}
