package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AppModule
import cz.alldots.app.domain.AppModulesRepository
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

private fun modules(
    books: Boolean = false,
    movies: Boolean = false,
    recipes: Boolean = false,
    transcripts: Boolean = false,
    finance: Boolean = false,
    habits: Boolean = false,
    appBlocking: Boolean = false,
) = listOf(
    AppModule(AppModuleKey.BOOKS, books),
    AppModule(AppModuleKey.MOVIES, movies),
    AppModule(AppModuleKey.RECIPES, recipes),
    AppModule(AppModuleKey.TRANSCRIPTS, transcripts),
    AppModule(AppModuleKey.FINANCE, finance),
    AppModule(AppModuleKey.HABITS, habits),
    AppModule(AppModuleKey.APP_BLOCKING, appBlocking),
)

private fun switches(
    books: Boolean = false,
    movies: Boolean = false,
    recipes: Boolean = false,
    transcripts: Boolean = false,
    finance: Boolean = false,
    habits: Boolean = false,
    appBlocking: Boolean = false,
) = listOf(
    AppModuleSwitch(AppModuleKey.BOOKS, books),
    AppModuleSwitch(AppModuleKey.MOVIES, movies),
    AppModuleSwitch(AppModuleKey.RECIPES, recipes),
    AppModuleSwitch(AppModuleKey.TRANSCRIPTS, transcripts),
    AppModuleSwitch(AppModuleKey.FINANCE, finance),
    AppModuleSwitch(AppModuleKey.HABITS, habits),
    AppModuleSwitch(AppModuleKey.APP_BLOCKING, appBlocking),
)

private fun everyModuleOn() =
    modules(
        books = true,
        movies = true,
        recipes = true,
        transcripts = true,
        finance = true,
        habits = true,
        appBlocking = true,
    )

private fun content(list: List<AppModuleSwitch>, saving: Boolean = false) =
    AppModulesSettingsState(AppModulesSettingsPhase.CONTENT, null, list, saving)

private class ScriptedAppModules(
    load: List<ScriptedStep<List<AppModule>>> = listOf({ RepositoryResult.Content(modules()) }),
    private val write: ScriptedStep<List<AppModule>> = { RepositoryResult.Content(modules()) },
) : AppModulesRepository {
    val loads = CallScript(load)
    val writes = mutableListOf<Pair<AppModuleKey, Boolean>>()

    override suspend fun load() = loads.next()

    override suspend fun set(key: AppModuleKey, enabled: Boolean): RepositoryResult<List<AppModule>> {
        heldBack()?.let { return it }
        writes += key to enabled
        return write()
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class AppModulesSettingsViewModelTest : MainDispatcherTest() {
    private val changes = MutableSharedFlow<Unit>()

    private fun viewModel(repository: ScriptedAppModules) = AccountViewModelFactory(
        AccountUnusedAccount,
        AccountUnusedNotifications,
        AccountUnusedUsage,
        AccountUnusedTrash,
        FakeAuthRepository(),
        repository,
        changes = changes,
    ).appModulesSettingsViewModel()

    private fun TestScope.effectsOf(vm: AppModulesSettingsViewModel): List<AppModulesSettingsEffect> {
        val effects = mutableListOf<AppModulesSettingsEffect>()
        backgroundScope.launch { vm.effects.collect { effects += it } }
        return effects
    }

    @Test fun `loads the app modules as the server lists them`() = runTest(dispatcher) {
        val repository = ScriptedAppModules(
            load = listOf({ RepositoryResult.Content(modules(books = true)) }),
        )
        val vm = viewModel(repository)
        assertEquals(AppModulesSettingsState(), vm.state.value)

        runCurrent()

        assertEquals(content(switches(books = true)), vm.state.value)
        vm.close()
    }

    @Test fun `the switches keep the order the server lists them in a load and in a reload`() = runTest(dispatcher) {
        val repository = ScriptedAppModules(
            load = listOf(
                {
                    RepositoryResult.Content(
                        listOf(
                            AppModule(AppModuleKey.RECIPES, true),
                            AppModule(AppModuleKey.BOOKS, false),
                            AppModule(AppModuleKey.MOVIES, false),
                        ),
                    )
                },
                {
                    RepositoryResult.Content(
                        listOf(
                            AppModule(AppModuleKey.MOVIES, true),
                            AppModule(AppModuleKey.RECIPES, true),
                            AppModule(AppModuleKey.BOOKS, false),
                        ),
                    )
                },
            ),
        )
        val vm = viewModel(repository)
        runCurrent()

        assertEquals(
            content(
                listOf(
                    AppModuleSwitch(AppModuleKey.RECIPES, true),
                    AppModuleSwitch(AppModuleKey.BOOKS, false),
                    AppModuleSwitch(AppModuleKey.MOVIES, false),
                ),
            ),
            vm.state.value,
        )

        changes.emit(Unit)
        runCurrent()

        assertEquals(
            content(
                listOf(
                    AppModuleSwitch(AppModuleKey.MOVIES, true),
                    AppModuleSwitch(AppModuleKey.RECIPES, true),
                    AppModuleSwitch(AppModuleKey.BOOKS, false),
                ),
            ),
            vm.state.value,
        )
        vm.close()
    }

    @Test fun `a failed load is an error with its kind and retry loads again`() = runTest(dispatcher) {
        val repository = ScriptedAppModules(
            load = listOf(
                { RepositoryResult.Failure(FailureKind.UNAVAILABLE) },
                { RepositoryResult.Content(modules()) },
            ),
        )
        val vm = viewModel(repository)
        runCurrent()
        assertEquals(AppModulesSettingsState(AppModulesSettingsPhase.ERROR, FailureKind.UNAVAILABLE), vm.state.value)

        vm.onAction(AppModulesSettingsAction.Retry)
        assertEquals(AppModulesSettingsState(), vm.state.value)
        runCurrent()

        assertEquals(content(switches()), vm.state.value)
        vm.close()
    }

    @Test fun `an unexpected exception is an error without a kind`() = runTest(dispatcher) {
        val vm = viewModel(ScriptedAppModules(load = listOf(crashes())))
        runCurrent()
        assertEquals(AppModulesSettingsState(AppModulesSettingsPhase.ERROR, null), vm.state.value)
        vm.close()
    }

    @Test fun `a switch shows its new value at once and keeps what the server answers for it`() =
        runTest(dispatcher) {
            val repository = ScriptedAppModules(
                write = { RepositoryResult.Content(modules(books = true)) },
            )
            val vm = viewModel(repository)
            val effects = effectsOf(vm)
            runCurrent()

            vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = true))
            assertEquals(content(switches(books = true), saving = true), vm.state.value)
            assertTrue(repository.writes.isEmpty(), "nothing went out before the dispatcher ran")
            runCurrent()

            assertEquals(listOf(AppModuleKey.BOOKS to true), repository.writes)
            assertEquals(content(switches(books = true)), vm.state.value)
            assertTrue(effects.isEmpty())
            vm.close()
        }

    @Test fun `an answer that does not list the switch leaves the value shown and says nothing`() =
        runTest(dispatcher) {
            val repository = ScriptedAppModules(
                write = { RepositoryResult.Content(modules().filter { it.key != AppModuleKey.BOOKS }) },
            )
            val vm = viewModel(repository)
            val effects = effectsOf(vm)
            runCurrent()

            vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = true))
            runCurrent()

            assertEquals(listOf(AppModuleKey.BOOKS to true), repository.writes)
            assertEquals(content(switches(books = true)), vm.state.value)
            assertTrue(effects.isEmpty())
            vm.close()
        }

    @Test fun `an answer to a switch is taken for that switch only and never undoes another one`() =
        runTest(dispatcher) {
            val booksGate = CompletableDeferred<Unit>()
            val moviesGate = CompletableDeferred<Unit>()
            var calls = 0
            val repository = ScriptedAppModules(
                write = {
                    calls += 1
                    if (calls == 1) {
                        booksGate.await()
                        // What the server held once Books was taken, before Movies was.
                        RepositoryResult.Content(modules(books = true))
                    } else {
                        moviesGate.await()
                        RepositoryResult.Content(modules(books = true, movies = true))
                    }
                },
            )
            val vm = viewModel(repository)
            runCurrent()
            vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = true))
            vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.MOVIES, enabled = true))
            runCurrent()

            moviesGate.complete(Unit)
            runCurrent()
            assertEquals(content(switches(books = true, movies = true), saving = true), vm.state.value)
            booksGate.complete(Unit)
            runCurrent()

            assertEquals(content(switches(books = true, movies = true)), vm.state.value)
            vm.close()
        }

    @Test fun `a list read that began before a switch was taken is read again and not shown`() =
        runTest(dispatcher) {
            val writeGate = CompletableDeferred<Unit>()
            val loadGate = CompletableDeferred<Unit>()
            val repository = ScriptedAppModules(
                load = listOf(
                    { RepositoryResult.Content(modules()) },
                    // Read before the switch was taken, answered after it.
                    answersLate(loadGate, RepositoryResult.Content(modules())),
                    { RepositoryResult.Content(modules(movies = true, recipes = true)) },
                ),
                write = answersLate(writeGate, RepositoryResult.Content(modules(movies = true))),
            )
            val vm = viewModel(repository)
            runCurrent()
            vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.MOVIES, enabled = true))
            runCurrent()
            changes.emit(Unit)
            runCurrent()

            writeGate.complete(Unit)
            runCurrent()
            assertEquals(content(switches(movies = true)), vm.state.value)
            loadGate.complete(Unit)
            runCurrent()

            assertEquals(content(switches(movies = true, recipes = true)), vm.state.value)
            assertEquals(3, repository.loads.calls)
            vm.close()
        }

    @Test fun `every app module is switched under its own key and off again`() = runTest(dispatcher) {
        val repository = ScriptedAppModules(
            load = listOf({ RepositoryResult.Content(everyModuleOn()) }),
            write = { RepositoryResult.Content(everyModuleOn()) },
        )
        val vm = viewModel(repository)
        runCurrent()

        for (key in AppModuleKey.entries) {
            vm.onAction(AppModulesSettingsAction.Toggle(key, enabled = false))
            assertEquals(
                false,
                vm.state.value.modules.single { it.key == key }.enabled,
                "$key shows its change",
            )
            assertEquals(AppModuleKey.entries.size - 1, vm.state.value.modules.count { it.key != key && it.enabled })
            runCurrent()
        }

        assertEquals(AppModuleKey.entries.map { it to false }, repository.writes)
        vm.close()
    }

    @Test fun `a refused switch is taken back and says why`() = runTest(dispatcher) {
        val repository = ScriptedAppModules(
            load = listOf({ RepositoryResult.Content(modules(movies = true)) }),
            write = { RepositoryResult.Failure(FailureKind.REJECTED) },
        )
        val vm = viewModel(repository)
        val effects = effectsOf(vm)
        runCurrent()

        vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = true))
        vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.MOVIES, enabled = false))
        assertEquals(content(switches(books = true, movies = false), saving = true), vm.state.value)
        runCurrent()

        assertEquals(content(switches(movies = true)), vm.state.value)
        assertEquals(
            listOf<AppModulesSettingsEffect>(
                AppModulesSettingsEffect.Failed(FailureKind.REJECTED),
                AppModulesSettingsEffect.Failed(FailureKind.REJECTED),
            ),
            effects,
        )
        vm.close()
    }

    @Test fun `an unexpected exception while switching is taken back and says nothing about its kind`() =
        runTest(dispatcher) {
            val vm = viewModel(ScriptedAppModules(write = crashes()))
            val effects = effectsOf(vm)
            runCurrent()

            vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.RECIPES, enabled = true))
            runCurrent()

            assertEquals(content(switches()), vm.state.value)
            assertEquals(listOf<AppModulesSettingsEffect>(AppModulesSettingsEffect.Failed(null)), effects)
            vm.close()
        }

    @Test fun `a switch that already has the value and one that is not listed send nothing`() = runTest(dispatcher) {
        val repository = ScriptedAppModules(load = listOf({ RepositoryResult.Content(modules(books = true)) }))
        val vm = viewModel(repository)
        vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = false))
        runCurrent()
        vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = true))
        vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.MOVIES, enabled = false))
        runCurrent()
        assertTrue(repository.writes.isEmpty())
        assertEquals(content(switches(books = true)), vm.state.value)

        val unlisted = ScriptedAppModules(
            load = listOf({ RepositoryResult.Content(modules().filter { it.key != AppModuleKey.RECIPES }) }),
        )
        val partial = viewModel(unlisted)
        runCurrent()
        partial.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.RECIPES, enabled = true))
        runCurrent()
        assertTrue(unlisted.writes.isEmpty())
        vm.close()
        partial.close()
    }

    @Test fun `a switch whose request is under way ignores another tap and the answer decides`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = ScriptedAppModules(write = answersLate(gate, RepositoryResult.Content(modules(books = true))))
        val vm = viewModel(repository)
        runCurrent()

        vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = true))
        runCurrent()
        vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = false))
        runCurrent()
        assertEquals(content(switches(books = true), saving = true), vm.state.value)
        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf(AppModuleKey.BOOKS to true), repository.writes)
        assertEquals(content(switches(books = true)), vm.state.value)
        vm.close()
    }

    @Test fun `a change reads the list again quietly and keeps it while the answer is on its way`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val repository = ScriptedAppModules(
                load = listOf(
                    { RepositoryResult.Content(modules(books = true)) },
                    answersLate(gate, RepositoryResult.Content(modules(books = true, recipes = true))),
                ),
            )
            val vm = viewModel(repository)
            runCurrent()
            val states = mutableListOf<AppModulesSettingsState>()
            backgroundScope.launch { vm.state.collect { states += it } }
            runCurrent()

            changes.emit(Unit)
            runCurrent()
            assertEquals(content(switches(books = true)), vm.state.value)
            gate.complete(Unit)
            runCurrent()

            assertEquals(content(switches(books = true, recipes = true)), vm.state.value)
            assertEquals(2, repository.loads.calls)
            assertTrue(states.all { it.phase == AppModulesSettingsPhase.CONTENT }, "no spinner in between")
            vm.close()
        }

    @Test fun `a quiet read that fails leaves the list as it was and the next change reads it again`() =
        runTest(dispatcher) {
            val repository = ScriptedAppModules(
                load = listOf(
                    { RepositoryResult.Content(modules(books = true)) },
                    { RepositoryResult.Failure(FailureKind.UNAVAILABLE) },
                    { RepositoryResult.Content(modules(movies = true)) },
                ),
            )
            val vm = viewModel(repository)
            runCurrent()

            changes.emit(Unit)
            runCurrent()
            assertEquals(content(switches(books = true)), vm.state.value)
            changes.emit(Unit)
            runCurrent()

            assertEquals(content(switches(movies = true)), vm.state.value)
            vm.close()
        }

    @Test fun `a change while the list is an error loads it again from the start`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = ScriptedAppModules(
            load = listOf(
                { RepositoryResult.Failure(FailureKind.UNAVAILABLE) },
                answersLate(gate, RepositoryResult.Content(modules())),
            ),
        )
        val vm = viewModel(repository)
        runCurrent()

        changes.emit(Unit)
        runCurrent()
        assertEquals(AppModulesSettingsState(), vm.state.value)
        gate.complete(Unit)
        runCurrent()

        assertEquals(content(switches()), vm.state.value)
        vm.close()
    }

    @Test fun `a list read again keeps the value of a switch whose request is under way`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = ScriptedAppModules(
            load = listOf(
                { RepositoryResult.Content(modules()) },
                { RepositoryResult.Content(modules(movies = true)) },
            ),
            write = answersLate(gate, RepositoryResult.Content(modules(books = true, movies = true))),
        )
        val vm = viewModel(repository)
        runCurrent()
        vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = true))
        runCurrent()

        changes.emit(Unit)
        runCurrent()
        assertEquals(content(switches(books = true, movies = true), saving = true), vm.state.value)
        gate.complete(Unit)
        runCurrent()

        assertEquals(content(switches(books = true, movies = true)), vm.state.value)
        vm.close()
    }

    @Test fun `closing cancels the load and ignores later actions and clearing the store does the same`() =
        runTest(dispatcher) {
            val repository = ScriptedAppModules(load = listOf(neverAnswers()))
            val vm = viewModel(repository)
            runCurrent()
            vm.close()
            runCurrent()
            assertEquals(1, repository.loads.cancellations)
            vm.onAction(AppModulesSettingsAction.Retry)
            changes.emit(Unit)
            runCurrent()
            assertEquals(1, repository.loads.calls)

            val stored = ScriptedAppModules(load = listOf(neverAnswers()))
            val store = ViewModelStore()
            val owned = store.provide {
                AccountViewModelFactory(
                    AccountUnusedAccount,
                    AccountUnusedNotifications,
                    AccountUnusedUsage,
                    AccountUnusedTrash,
                    FakeAuthRepository(),
                    stored,
                ).appModulesSettingsViewModel()
            }
            runCurrent()
            store.clear()
            runCurrent()
            assertTrue(owned.isClosed)
            assertEquals(1, stored.loads.cancellations)
        }

    @Test fun `a load that was superseded and answers late is not published`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = ScriptedAppModules(
            load = listOf(
                answersLate(gate, RepositoryResult.Content(modules(recipes = true))),
                { RepositoryResult.Content(modules(books = true)) },
            ),
        )
        val vm = viewModel(repository)
        runCurrent()
        changes.emit(Unit)
        runCurrent()
        gate.complete(Unit)
        runCurrent()

        assertEquals(content(switches(books = true)), vm.state.value)
        vm.close()
    }

    @Test fun `a retry while the first load is under way supersedes it and its late answer is not published`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val repository = ScriptedAppModules(
                load = listOf(
                    answersLate(gate, RepositoryResult.Content(modules(recipes = true))),
                    { RepositoryResult.Content(modules(books = true)) },
                ),
            )
            val vm = viewModel(repository)
            runCurrent()
            assertEquals(AppModulesSettingsState(), vm.state.value)

            vm.onAction(AppModulesSettingsAction.Retry)
            runCurrent()
            assertEquals(content(switches(books = true)), vm.state.value)
            gate.complete(Unit)
            runCurrent()

            assertEquals(content(switches(books = true)), vm.state.value)
            assertEquals(2, repository.loads.calls)
            vm.close()
        }

    @Test fun `a retry while a quiet read is under way shows the loading state and not the late answer of that read`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val repository = ScriptedAppModules(
                load = listOf(
                    { RepositoryResult.Content(modules(books = true)) },
                    answersLate(gate, RepositoryResult.Content(modules(recipes = true))),
                    { RepositoryResult.Content(modules(movies = true)) },
                ),
            )
            val vm = viewModel(repository)
            runCurrent()
            changes.emit(Unit)
            runCurrent()
            assertEquals(content(switches(books = true)), vm.state.value)

            vm.onAction(AppModulesSettingsAction.Retry)
            assertEquals(AppModulesSettingsState(), vm.state.value)
            runCurrent()
            assertEquals(content(switches(movies = true)), vm.state.value)
            gate.complete(Unit)
            runCurrent()

            assertEquals(content(switches(movies = true)), vm.state.value)
            assertEquals(3, repository.loads.calls)
            vm.close()
        }

    @Test fun `a switch answered after the screen was closed changes nothing and says nothing`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val repository = ScriptedAppModules(
                write = answersLate(gate, RepositoryResult.Failure(FailureKind.REJECTED)),
            )
            val vm = viewModel(repository)
            val effects = effectsOf(vm)
            runCurrent()
            vm.onAction(AppModulesSettingsAction.Toggle(AppModuleKey.BOOKS, enabled = true))
            runCurrent()

            vm.close()
            gate.complete(Unit)
            runCurrent()

            assertEquals(content(switches(books = true), saving = true), vm.state.value)
            assertTrue(effects.isEmpty())
        }
}
