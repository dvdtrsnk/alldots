package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.AppBlockingLandingPage
import cz.alldots.app.core.AppBlockingRules
import cz.alldots.app.core.AppBlockingSettings
import cz.alldots.app.core.AppBlockingStats
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AppBlockingRepository
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val STORED = AppBlockingSettings(AppBlockingLandingPage.CALENDAR, 30, 0, true)
private val STATS = AppBlockingStats(pauses = 5, resisted = 3, resistedSeconds = 80)

private class FakeAppBlocking(
    private val settings: List<ScriptedStep<AppBlockingSettings>> = listOf({ RepositoryResult.Content(STORED) }),
    private val statsStep: ScriptedStep<AppBlockingStats> = { RepositoryResult.Content(STATS) },
    private val save: List<ScriptedStep<Unit>> = listOf({ RepositoryResult.Content(Unit) }),
) : AppBlockingRepository {
    val settingsReads = CallScript(settings)
    val saves = mutableListOf<AppBlockingSettings>()
    private val saveScript = CallScript(save)

    override suspend fun settings() = heldBack() ?: settingsReads.next()

    override suspend fun saveSettings(settings: AppBlockingSettings): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        saves += settings
        return saveScript.next()
    }

    override suspend fun stats() = heldBack() ?: statsStep()

    override suspend fun startPause(appName: String, appKey: String, day: CalendarDay): RepositoryResult<String> =
        error("unused")

    override suspend fun recentOpenings(appKey: String): RepositoryResult<List<String>> = error("unused")

    override suspend fun endPause(pauseId: String, waitedSeconds: Int, openedTarget: Boolean): RepositoryResult<Unit> =
        error("unused")
}

@OptIn(ExperimentalCoroutinesApi::class)
class AppBlockingSettingsViewModelTest : MainDispatcherTest() {
    private fun viewModel(
        repository: FakeAppBlocking,
        switchedOff: MutableStateFlow<Set<AppModuleKey>> = MutableStateFlow(emptySet()),
    ) = AppBlockingViewModelFactory(repository, switchedOff).settingsViewModel()

    @Test fun `it loads the settings and the statistics`() = runTest(dispatcher) {
        val vm = viewModel(FakeAppBlocking())
        assertEquals(AppBlockingSettingsState(), vm.state.value)

        runCurrent()

        assertEquals(
            AppBlockingSettingsState(AppBlockingSettingsPhase.READY, STORED, STATS),
            vm.state.value,
        )
        vm.close()
    }

    @Test fun `unreadable statistics leave the settings usable without them`() = runTest(dispatcher) {
        val vm = viewModel(FakeAppBlocking(statsStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }))
        runCurrent()
        assertEquals(AppBlockingSettingsPhase.READY, vm.state.value.phase)
        assertEquals(STORED, vm.state.value.settings)
        assertNull(vm.state.value.stats)
        vm.close()
    }

    @Test fun `a failed read is a failure with its reason and a retry reads again`() = runTest(dispatcher) {
        val repository = FakeAppBlocking(
            settings = listOf(
                { RepositoryResult.Failure(FailureKind.UNAUTHORIZED) },
                { RepositoryResult.Content(STORED) },
            ),
        )
        val vm = viewModel(repository)
        runCurrent()
        assertEquals(AppBlockingSettingsPhase.FAILED, vm.state.value.phase)
        assertEquals(FailureKind.UNAUTHORIZED, vm.state.value.failure)

        vm.onAction(AppBlockingSettingsAction.Retry)
        assertEquals(AppBlockingSettingsPhase.LOADING, vm.state.value.phase)
        runCurrent()

        assertEquals(AppBlockingSettingsPhase.READY, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `an unexpected exception while reading is a failure without a reason`() = runTest(dispatcher) {
        val vm = viewModel(FakeAppBlocking(settings = listOf(crashes())))
        runCurrent()
        assertEquals(AppBlockingSettingsPhase.FAILED, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a retry on a screen that was read does not read again`() = runTest(dispatcher) {
        val repository = FakeAppBlocking()
        val vm = viewModel(repository)
        runCurrent()
        vm.onAction(AppBlockingSettingsAction.Retry)
        runCurrent()
        assertEquals(1, repository.settingsReads.calls)
        vm.close()
    }

    @Test fun `a choice is shown before its write answers and written once`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = FakeAppBlocking(save = listOf(answersLate(gate, RepositoryResult.Content(Unit))))
        val vm = viewModel(repository)
        runCurrent()

        vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(60))
        assertEquals(AppBlockingSettings(AppBlockingLandingPage.CALENDAR, 60, 0, true), vm.state.value.settings)
        runCurrent()
        assertEquals(AppBlockingSettings(AppBlockingLandingPage.CALENDAR, 60, 0, true), vm.state.value.settings)
        gate.complete(Unit)
        runCurrent()

        assertEquals(listOf(AppBlockingSettings(AppBlockingLandingPage.CALENDAR, 60, 0, true)), repository.saves)
        assertEquals(AppBlockingSettings(AppBlockingLandingPage.CALENDAR, 60, 0, true), vm.state.value.settings)
        assertEquals(false, vm.state.value.saveFailed)
        vm.close()
    }

    @Test fun `a return window choice is shown at once written with the other settings and kept`() =
        runTest(dispatcher) {
            val repository = FakeAppBlocking()
            val vm = viewModel(repository)
            runCurrent()

            for (minutes in AppBlockingRules.returnChoices) {
                vm.onAction(AppBlockingSettingsAction.SetReturnMinutes(minutes))
                assertEquals(minutes, vm.state.value.settings.returnMinutes)
                runCurrent()
            }

            assertEquals(
                AppBlockingRules.returnChoices.map {
                    AppBlockingSettings(AppBlockingLandingPage.CALENDAR, 30, it, true)
                },
                repository.saves,
            )
            assertEquals(false, vm.state.value.saveFailed)
            vm.close()
        }

    @Test fun `a return window the server refuses is taken back with saveFailed`() = runTest(dispatcher) {
        val repository = FakeAppBlocking(save = listOf({ RepositoryResult.Failure(FailureKind.REJECTED) }))
        val vm = viewModel(repository)
        runCurrent()

        vm.onAction(AppBlockingSettingsAction.SetReturnMinutes(721))
        assertEquals(721, vm.state.value.settings.returnMinutes)
        runCurrent()

        assertEquals(STORED, vm.state.value.settings)
        assertTrue(vm.state.value.saveFailed)
        vm.close()
    }

    @Test fun `an allow skipping choice is shown at once written with the other settings and kept`() =
        runTest(dispatcher) {
            val repository = FakeAppBlocking()
            val vm = viewModel(repository)
            runCurrent()

            for (allowed in listOf(false, true)) {
                vm.onAction(AppBlockingSettingsAction.SetAllowSkip(allowed))
                assertEquals(allowed, vm.state.value.settings.allowSkip)
                runCurrent()
            }

            assertEquals(
                listOf(false, true).map { AppBlockingSettings(AppBlockingLandingPage.CALENDAR, 30, 0, it) },
                repository.saves,
            )
            assertEquals(false, vm.state.value.saveFailed)
            vm.close()
        }

    @Test fun `an allow skipping choice the server refuses is taken back with saveFailed`() = runTest(dispatcher) {
        val repository = FakeAppBlocking(save = listOf({ RepositoryResult.Failure(FailureKind.REJECTED) }))
        val vm = viewModel(repository)
        runCurrent()

        vm.onAction(AppBlockingSettingsAction.SetAllowSkip(false))
        assertEquals(false, vm.state.value.settings.allowSkip)
        runCurrent()

        assertEquals(STORED, vm.state.value.settings)
        assertTrue(vm.state.value.saveFailed)
        vm.close()
    }

    @Test fun `a refused write takes the choice back to what the server held`() = runTest(dispatcher) {
        val repository = FakeAppBlocking(save = listOf({ RepositoryResult.Failure(FailureKind.REJECTED) }))
        val vm = viewModel(repository)
        runCurrent()

        vm.onAction(AppBlockingSettingsAction.SetLandingPage(AppBlockingLandingPage.JOURNAL))
        assertEquals(AppBlockingLandingPage.JOURNAL, vm.state.value.settings.landingPage)
        runCurrent()

        assertEquals(STORED, vm.state.value.settings)
        assertTrue(vm.state.value.saveFailed)
        vm.close()
    }

    @Test fun `a write that crashes is taken back as a refused one and the next choice clears the failure`() =
        runTest(dispatcher) {
            val repository = FakeAppBlocking(save = listOf(crashes(), { RepositoryResult.Content(Unit) }))
            val vm = viewModel(repository)
            runCurrent()
            vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(10))
            runCurrent()
            assertEquals(STORED, vm.state.value.settings)
            assertTrue(vm.state.value.saveFailed)

            vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(120))
            assertEquals(false, vm.state.value.saveFailed)
            runCurrent()

            assertEquals(120, vm.state.value.settings.waitSeconds)
            assertEquals(false, vm.state.value.saveFailed)
            vm.close()
        }

    @Test fun `a wait outside the bounds is refused by the use case and taken back`() = runTest(dispatcher) {
        val repository = FakeAppBlocking()
        val vm = viewModel(repository)
        runCurrent()

        vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(2))
        runCurrent()

        assertEquals(emptyList(), repository.saves)
        assertEquals(STORED, vm.state.value.settings)
        assertTrue(vm.state.value.saveFailed)
        vm.close()
    }

    @Test fun `choices made while a write runs are written after it and the newest wins`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = FakeAppBlocking(
            save = listOf(answersLate(gate, RepositoryResult.Content(Unit)), { RepositoryResult.Content(Unit) }),
        )
        val vm = viewModel(repository)
        runCurrent()

        vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(60))
        runCurrent()
        vm.onAction(AppBlockingSettingsAction.SetLandingPage(AppBlockingLandingPage.OVERVIEW))
        vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(120))
        assertTrue(vm.state.value.saving)
        gate.complete(Unit)
        runCurrent()
        assertFalse(vm.state.value.saving)

        val newest = AppBlockingSettings(AppBlockingLandingPage.OVERVIEW, 120, 0, true)
        assertEquals(
            listOf(AppBlockingSettings(AppBlockingLandingPage.CALENDAR, 60, 0, true), newest),
            repository.saves,
        )
        assertEquals(newest, vm.state.value.settings)
        vm.close()
    }

    @Test fun `a refused write after an earlier saved one restores the last saved choice`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = FakeAppBlocking(
            save = listOf(
                answersLate(gate, RepositoryResult.Content(Unit)),
                { RepositoryResult.Failure(FailureKind.REJECTED) },
            ),
        )
        val vm = viewModel(repository)
        runCurrent()
        vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(60))
        runCurrent()
        vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(120))
        gate.complete(Unit)
        runCurrent()

        assertEquals(AppBlockingSettings(AppBlockingLandingPage.CALENDAR, 60, 0, true), vm.state.value.settings)
        assertTrue(vm.state.value.saveFailed)
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `a choice before the settings are read is ignored`() = runTest(dispatcher) {
        val repository = FakeAppBlocking()
        val vm = viewModel(repository)

        vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(60))
        runCurrent()

        assertEquals(emptyList(), repository.saves)
        assertEquals(STORED, vm.state.value.settings)
        vm.close()
    }

    @Test fun `the screen ends when App blocking is switched off and not when another module is`() =
        runTest(dispatcher) {
            val off = MutableStateFlow(emptySet<AppModuleKey>())
            val vm = viewModel(FakeAppBlocking(), off)
            runCurrent()
            val effects = mutableListOf<AppBlockingSettingsEffect>()
            val collecting = launch { vm.effects.toList(effects) }
            off.value = setOf(AppModuleKey.HABITS)
            runCurrent()
            assertEquals(emptyList(), effects)
            assertEquals(AppBlockingSettingsPhase.READY, vm.state.value.phase)

            off.value = setOf(AppModuleKey.HABITS, AppModuleKey.APP_BLOCKING)
            runCurrent()

            assertEquals(listOf<AppBlockingSettingsEffect>(AppBlockingSettingsEffect.Close), effects)
            assertTrue(vm.isClosed)
            collecting.cancel()
        }

    @Test fun `a closed screen ignores actions and a closed write ends without a failure`() = runTest(dispatcher) {
        val repository = FakeAppBlocking(save = listOf(neverAnswers()))
        val vm = viewModel(repository)
        runCurrent()
        vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(60))
        runCurrent()

        vm.close()
        runCurrent()
        vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(120))
        runCurrent()

        assertEquals(1, repository.saves.size)
        assertEquals(false, vm.state.value.saveFailed)
    }

    @Test fun `statistics that answer after the screen was closed are not published`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val repository = FakeAppBlocking(statsStep = answersLate(gate, RepositoryResult.Content(STATS)))
        val vm = viewModel(repository)
        runCurrent()
        assertNull(vm.state.value.stats)

        vm.close()
        gate.complete(Unit)
        runCurrent()

        assertNull(vm.state.value.stats)
    }

    @Test fun `clearing the store ends the ViewModel like close`() = runTest(dispatcher) {
        val repository = FakeAppBlocking()
        val store = ViewModelStore()
        val factory = AppBlockingViewModelFactory(repository, MutableStateFlow(emptySet()))
        val vm = store.provide { factory.settingsViewModel() }
        runCurrent()

        store.clear()
        vm.onAction(AppBlockingSettingsAction.SetWaitSeconds(60))
        runCurrent()

        assertTrue(vm.isClosed)
        assertTrue(repository.saves.isEmpty())
    }
}
