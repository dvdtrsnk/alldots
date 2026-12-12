package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionSchema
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
import kotlin.test.assertTrue

/** The collection screen of an app module that is switched off while the screen is open. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionViewModelSwitchedOffTest : MainDispatcherTest() {
    private val fake = FakeCollections().apply { schemaAnswer = { RepositoryResult.Content(booksSchema) } }
    private val switched = SwitchedOff()
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    private val factory = CollectionViewModelFactory(fake, fake, changes, switched.flow)

    private fun TestScope.open(key: String): Pair<CollectionViewModel, List<CollectionEffect>> {
        val seen = mutableListOf<CollectionEffect>()
        val vm = factory.collectionViewModel(CollectionTarget.Whole(key, null))
        backgroundScope.launch { vm.effects.collect { seen += it } }
        runCurrent()
        return vm to seen
    }

    @Test fun `a collection of an app module that is switched off leaves once and shows nothing of itself`() =
        runTest(dispatcher) {
            fake.queryAnswer = { _, _ -> page(bookItem("b1", "Dune")) }
            val (vm, seen) = open("books")
            assertEquals(CollectionPhase.CONTENT, vm.state.value.phase)
            assertEquals("Books", vm.state.value.header?.name)
            val shown = mutableListOf<CollectionState>()
            backgroundScope.launch { vm.state.collect { shown += it } }
            runCurrent()
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertEquals(CollectionState(), vm.state.value)
            assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen)
            assertTrue(vm.isClosed)
            assertTrue(shown.none { it.phase == CollectionPhase.ERROR || it.failure != null })
            assertTrue(shown.drop(1).none { it.header != null })
            vm.close()
        }

    @Test fun `a collection leaves once however many times its app module is reported off`() = runTest(dispatcher) {
        fake.queryAnswer = { _, _ -> page(bookItem("b1", "Dune")) }
        val (vm, seen) = open("books")
        switched.switchOff(AppModuleKey.BOOKS)
        runCurrent()
        switched.switchOn(AppModuleKey.BOOKS)
        runCurrent()
        switched.switchOff(AppModuleKey.BOOKS, AppModuleKey.MOVIES)
        runCurrent()
        changes.emit(Unit)
        runCurrent()
        assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen)
        vm.close()
    }

    @Test fun `a collection that has left asks for nothing more`() = runTest(dispatcher) {
        fake.queryAnswer = { _, _ -> page(bookItem("b1", "Dune")) }
        val (vm, _) = open("books")
        switched.switchOff(AppModuleKey.BOOKS)
        runCurrent()
        val queries = fake.queries.size
        changes.emit(Unit)
        vm.onAction(CollectionAction.Retry)
        vm.onAction(CollectionAction.Search("x"))
        vm.onAction(CollectionAction.OpenItem("b1"))
        runCurrent()
        assertEquals(queries, fake.queries.size)
        assertEquals(CollectionState(), vm.state.value)
        vm.close()
    }

    @Test fun `a collection of another app module or of none stays when a module is switched off`() =
        runTest(dispatcher) {
            fake.queryAnswer = { _, _ -> page(alpha) }
            val (projects, projectsSeen) = open("projects")
            fake.queryAnswer = { _, _ -> page(bookItem("b1", "Dune")) }
            val (books, booksSeen) = open("books")
            switched.switchOff(AppModuleKey.MOVIES, AppModuleKey.RECIPES)
            runCurrent()
            assertEquals(CollectionPhase.CONTENT, projects.state.value.phase)
            assertEquals(CollectionPhase.CONTENT, books.state.value.phase)
            assertTrue(projectsSeen.isEmpty() && booksSeen.isEmpty())
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertEquals(CollectionPhase.CONTENT, projects.state.value.phase)
            assertEquals("Projects", projects.state.value.header?.name)
            assertTrue(projectsSeen.isEmpty())
            assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), booksSeen)
            projects.close()
            books.close()
        }

    @Test fun `a collection whose app module is on stays when the list changes without it`() = runTest(dispatcher) {
        fake.queryAnswer = { _, _ -> page(bookItem("b1", "Dune")) }
        val (vm, seen) = open("books")
        switched.switchOff(AppModuleKey.MOVIES)
        runCurrent()
        switched.switchOn(AppModuleKey.MOVIES)
        runCurrent()
        assertEquals(CollectionPhase.CONTENT, vm.state.value.phase)
        assertTrue(seen.isEmpty())
        vm.close()
    }

    @Test fun `a collection that has no rows to show yet is not asked to leave`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        fake.schemaAnswer = {
            gate.await()
            RepositoryResult.Content(booksSchema)
        }
        fake.queryAnswer = { _, _ -> page(bookItem("b1", "Dune")) }
        val seen = mutableListOf<CollectionEffect>()
        val vm = factory.collectionViewModel(CollectionTarget.Whole("books", null))
        backgroundScope.launch { vm.effects.collect { seen += it } }
        switched.switchOff(AppModuleKey.BOOKS)
        runCurrent()
        assertTrue(seen.isEmpty())
        assertEquals(CollectionPhase.LOADING, vm.state.value.phase)
        vm.close()
    }

    @Test fun `a quiet read that finds an app module database gone leaves instead of showing the error`() =
        runTest(dispatcher) {
            fake.queryAnswer = { _, _ -> page(bookItem("b1", "Dune")) }
            val (vm, seen) = open("books")
            val shown = mutableListOf<CollectionState>()
            backgroundScope.launch { vm.state.collect { shown += it } }
            runCurrent()
            fake.queryAnswer = { _, _ -> failure(FailureKind.NOT_FOUND) }
            changes.emit(Unit)
            runCurrent()
            assertEquals(CollectionState(), vm.state.value)
            assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen)
            assertTrue(shown.none { it.phase == CollectionPhase.ERROR || it.failure != null })
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen)
            vm.close()
        }

    @Test fun `a quiet read that finds another database gone still shows the error and stays`() =
        runTest(dispatcher) {
            fake.queryAnswer = { _, _ -> page(alpha) }
            val (vm, seen) = open("projects")
            fake.queryAnswer = { _, _ -> failure(FailureKind.NOT_FOUND) }
            changes.emit(Unit)
            runCurrent()
            assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)
            assertTrue(seen.isEmpty())
            vm.close()
        }

    @Test fun `opening an app module database that is already gone shows the error as before`() =
        runTest(dispatcher) {
            fake.schemaAnswer = { RepositoryResult.Content(CollectionSchema("2026-10-16", listOf(projectsDb))) }
            val (vm, seen) = open("books")
            assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)
            assertTrue(seen.isEmpty())
            vm.close()
        }

    private val alpha = projectItem("p1", "Alpha", "inProgress", "2027-01-31", person = "Work")
}
