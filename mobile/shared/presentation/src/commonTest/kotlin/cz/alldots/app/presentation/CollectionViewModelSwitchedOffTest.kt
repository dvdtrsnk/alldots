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
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The collection screen of an app module that is switched off while the screen is open. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionViewModelSwitchedOffTest : MainDispatcherTest() {
    private val fake = FakeCollections().apply { schemaAnswer = { RepositoryResult.Content(appModulesSchema) } }
    private val switched = SwitchedOff()
    private val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    private val factory = CollectionViewModelFactory(fake, fake, changes, switched.flow)

    private fun TestScope.open(key: String): Pair<CollectionViewModel, List<CollectionEffect>> =
        open(CollectionTarget.Whole(key, null))

    /**
     * Opens the database of [module] as the app opens an overview row: by its id, without a key, with the module that
     * owns it as the row names it, or without that when [named] is `false`.
     */
    private fun TestScope.openById(
        module: AppModuleKey,
        named: Boolean = true,
    ): Pair<CollectionViewModel, List<CollectionEffect>> =
        open(CollectionTarget.Whole(null, moduleDb(module).id, if (named) module.wireKey else null))

    private fun TestScope.open(target: CollectionTarget): Pair<CollectionViewModel, List<CollectionEffect>> {
        val seen = mutableListOf<CollectionEffect>()
        val vm = factory.collectionViewModel(target)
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

    @Test fun `a collection of every app module leaves for its own module and for no other`() = runTest(dispatcher) {
        val opened = AppModuleKey.entries.associateWith { module ->
            fake.queryAnswer = { _, _ -> page(moduleItem(module, "i-${module.wireKey}", "Row")) }
            open(module.wireKey)
        }
        val left = mutableSetOf<AppModuleKey>()
        for (module in AppModuleKey.entries) {
            switched.switchOff(module)
            runCurrent()
            left += module
            opened.forEach { (other, screen) ->
                val (vm, seen) = screen
                if (other in left) {
                    assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen, "$other leaves")
                    assertTrue(vm.isClosed)
                } else {
                    assertTrue(seen.isEmpty(), "$other stays while $left are off")
                    assertEquals(CollectionPhase.CONTENT, vm.state.value.phase)
                }
            }
        }
        opened.values.forEach { it.first.close() }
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

    @Test fun `a collection that is still opening is not asked to leave by the switch itself`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            fake.schemaAnswer = {
                gate.await()
                RepositoryResult.Content(appModulesSchema)
            }
            fake.queryAnswer = { _, _ -> page(bookItem("b1", "Dune")) }
            val (vm, seen) = open("books")
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertTrue(seen.isEmpty())
            assertEquals(CollectionPhase.LOADING, vm.state.value.phase)
            vm.close()
        }

    /**
     * Opens Books while [gate] holds its first read, switches Books off, lets the read answer, and checks that the
     * collection left without a state that shows Books or a failure.
     */
    private fun TestScope.leavesWhenItsFirstReadAnswersAfterTheSwitch(gate: CompletableDeferred<Unit>) {
        val (vm, seen) = open("books")
        val shown = mutableListOf<CollectionState>()
        backgroundScope.launch { vm.state.collect { shown += it } }
        runCurrent()
        switched.switchOff(AppModuleKey.BOOKS)
        runCurrent()
        assertTrue(seen.isEmpty(), "nothing is sent before the read answers")
        gate.complete(Unit)
        runCurrent()
        assertEquals(CollectionState(), vm.state.value)
        assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen)
        assertTrue(vm.isClosed)
        assertTrue(shown.none { it.phase != CollectionPhase.LOADING || it.header != null || it.failure != null })
        vm.close()
    }

    @Test fun `rows read before the switch and arriving after it are not shown and the collection leaves`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            fake.queryAnswer = { _, _ ->
                gate.await()
                page(bookItem("b1", "Dune"))
            }
            leavesWhenItsFirstReadAnswersAfterTheSwitch(gate)
        }

    @Test fun `a schema that no longer lists the database after the switch leaves and shows no error`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            fake.schemaAnswer = {
                gate.await()
                RepositoryResult.Content(closedModulesSchema)
            }
            leavesWhenItsFirstReadAnswersAfterTheSwitch(gate)
        }

    @Test fun `a first query that finds the database gone after the switch leaves and shows no error`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            fake.queryAnswer = { _, _ ->
                gate.await()
                failure(FailureKind.NOT_FOUND)
            }
            leavesWhenItsFirstReadAnswersAfterTheSwitch(gate)
        }

    @Test fun `a collection opened by its id leaves for its own module whose schema read is still in flight`() =
        runTest(dispatcher) {
            AppModuleKey.entries.forEach { module ->
                val gate = CompletableDeferred<Unit>()
                fake.schemaAnswer = {
                    gate.await()
                    RepositoryResult.Content(closedModulesSchema)
                }
                val (vm, seen) = openById(module)
                val shown = mutableListOf<CollectionState>()
                backgroundScope.launch { vm.state.collect { shown += it } }
                runCurrent()
                switched.switchOff(module)
                runCurrent()
                assertTrue(seen.isEmpty(), "$module: nothing is sent before the read answers")
                gate.complete(Unit)
                runCurrent()
                assertEquals(CollectionState(), vm.state.value, "$module")
                assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen, "$module")
                assertTrue(vm.isClosed)
                assertTrue(shown.none { it.phase != CollectionPhase.LOADING || it.failure != null }, "$module")
                switched.switchOn(module)
                runCurrent()
            }
        }

    @Test fun `a collection opened by its id leaves when its schema read finds its database gone on a retry`() =
        runTest(dispatcher) {
            fake.schemaAnswer = { failure(FailureKind.UNAVAILABLE) }
            val (vm, seen) = openById(AppModuleKey.BOOKS)
            assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertTrue(seen.isEmpty())
            fake.schemaAnswer = { RepositoryResult.Content(closedModulesSchema) }
            vm.onAction(CollectionAction.Retry)
            runCurrent()
            assertEquals(CollectionState(), vm.state.value)
            assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen)
            assertTrue(vm.isClosed)
        }

    @Test fun `a collection opened by its id that found its database remembers its module for a retry`() =
        runTest(dispatcher) {
            fake.queryAnswer = { _, _ -> failure(FailureKind.UNAVAILABLE) }
            val (vm, seen) = openById(AppModuleKey.BOOKS, named = false)
            assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertTrue(seen.isEmpty())
            fake.schemaAnswer = { RepositoryResult.Content(closedModulesSchema) }
            vm.onAction(CollectionAction.Retry)
            runCurrent()
            assertEquals(CollectionState(), vm.state.value)
            assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen)
        }

    @Test fun `a collection opened by its id leaves only for the module its row names`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        fake.schemaAnswer = {
            gate.await()
            RepositoryResult.Content(closedModulesSchema)
        }
        val (vm, seen) = openById(AppModuleKey.BOOKS)
        switched.switchOff(AppModuleKey.MOVIES, AppModuleKey.RECIPES)
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)
        assertTrue(seen.isEmpty())
        assertFalse(vm.isClosed)
        vm.close()
    }

    @Test fun `a collection opened by its id with no module named shows the failure of a database it never found`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            fake.schemaAnswer = {
                gate.await()
                RepositoryResult.Content(closedModulesSchema)
            }
            val (vm, seen) = openById(AppModuleKey.BOOKS, named = false)
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            gate.complete(Unit)
            runCurrent()
            assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)
            assertTrue(seen.isEmpty())
            vm.close()
        }

    @Test fun `a collection of no app module opened by its id shows the failure of a database that is gone`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            fake.schemaAnswer = {
                gate.await()
                RepositoryResult.Content(CollectionSchema("2026-10-16", listOf(projectsDb)))
            }
            val (vm, seen) = open(CollectionTarget.Whole(null, peopleDb.id, peopleDb.key))
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            gate.complete(Unit)
            runCurrent()
            assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)
            assertTrue(seen.isEmpty())
            assertFalse(vm.isClosed)
            vm.close()
        }

    @Test fun `the module of the database an open found replaces the one the target named`() = runTest(dispatcher) {
        fake.schemaAnswer = { RepositoryResult.Content(closedModulesSchema) }
        fake.queryAnswer = { _, _ -> page(alpha) }
        val (vm, seen) = open(CollectionTarget.Whole(null, projectsDb.id, AppModuleKey.BOOKS.wireKey))
        assertEquals(CollectionPhase.CONTENT, vm.state.value.phase)
        switched.switchOff(AppModuleKey.BOOKS)
        runCurrent()
        assertTrue(seen.isEmpty())
        fake.schemaAnswer = { RepositoryResult.Content(CollectionSchema("2026-10-16", listOf(peopleDb))) }
        vm.onAction(CollectionAction.Retry)
        runCurrent()
        assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
        assertTrue(seen.isEmpty())
        vm.close()
    }

    @Test fun `a collection opened while its app module is off already shows the failure of its read`() =
        runTest(dispatcher) {
            switched.switchOff(AppModuleKey.BOOKS)
            fake.schemaAnswer = { RepositoryResult.Content(closedModulesSchema) }
            val (vm, seen) = open("books")
            assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
            assertEquals(FailureKind.NOT_FOUND, vm.state.value.failure)
            vm.onAction(CollectionAction.Retry)
            runCurrent()
            assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
            assertTrue(seen.isEmpty())
            assertFalse(vm.isClosed)
            vm.close()
        }

    @Test fun `a collection that went off after it failed and was opened on leaves when it is tried again`() =
        runTest(dispatcher) {
            fake.schemaAnswer = { failure(FailureKind.UNAVAILABLE) }
            val (vm, seen) = open("books")
            assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            assertTrue(seen.isEmpty())
            fake.schemaAnswer = { RepositoryResult.Content(closedModulesSchema) }
            vm.onAction(CollectionAction.Retry)
            runCurrent()
            assertEquals(CollectionState(), vm.state.value)
            assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen)
            vm.close()
        }

    @Test fun `a collection opened while its app module was off leaves when it went on and off again`() =
        runTest(dispatcher) {
            switched.switchOff(AppModuleKey.BOOKS)
            fake.schemaAnswer = { RepositoryResult.Content(closedModulesSchema) }
            val (vm, seen) = open("books")
            assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
            switched.switchOn(AppModuleKey.BOOKS)
            runCurrent()
            switched.switchOff(AppModuleKey.BOOKS)
            runCurrent()
            vm.onAction(CollectionAction.Retry)
            runCurrent()
            assertEquals(listOf<CollectionEffect>(CollectionEffect.Close), seen)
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
