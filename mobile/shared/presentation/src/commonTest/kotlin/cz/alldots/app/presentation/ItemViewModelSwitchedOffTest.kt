package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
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
    private val fake = FakeCollections().apply { schemaAnswer = { RepositoryResult.Content(booksSchema) } }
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
}
