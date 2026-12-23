package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppBlockingSettings
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.LoadAppBlockingSettings
import cz.alldots.app.domain.LoadAppBlockingStats
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SaveAppBlockingSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlin.coroutines.coroutineContext

/**
 * The App blocking settings and the statistics of its pauses. A choice is shown at once and written to the server; a
 * choice the server refuses is taken back to what it holds, with [AppBlockingSettingsState.saveFailed]. Choices made
 * while a write runs are written after it, the newest last. The screen ends when the app module is switched off.
 */
class AppBlockingSettingsViewModel internal constructor(
    private val loadSettings: LoadAppBlockingSettings,
    private val loadStats: LoadAppBlockingStats,
    private val saveSettings: SaveAppBlockingSettings,
    switchedOff: Flow<Set<AppModuleKey>> = emptyFlow(),
) : ScreenViewModel<AppBlockingSettingsState, AppBlockingSettingsAction, AppBlockingSettingsEffect>(
    AppBlockingSettingsState(),
) {
    private var loadJob: Job? = null
    private var writing: Job? = null

    /** What the person wants the server to hold while a choice waits for its write or is being written. */
    private var wanted: AppBlockingSettings? = null

    /** What the server held before the first choice that is waiting or being written, which a refused write restores. */
    private var held: AppBlockingSettings? = null

    init {
        finishWhenSwitchedOff(
            switchedOff,
            module = { AppModuleKey.APP_BLOCKING },
            last = AppBlockingSettingsState(),
            farewell = AppBlockingSettingsEffect.Close,
        )
        load()
    }

    override fun onAction(action: AppBlockingSettingsAction) {
        if (isClosed) return
        when (action) {
            AppBlockingSettingsAction.Retry -> if (state.value.phase == AppBlockingSettingsPhase.FAILED) load()
            is AppBlockingSettingsAction.SetLandingPage ->
                change { it.copy(landingPage = action.page) }
            is AppBlockingSettingsAction.SetWaitSeconds ->
                change { it.copy(waitSeconds = action.seconds) }
            is AppBlockingSettingsAction.SetReturnMinutes ->
                change { it.copy(returnMinutes = action.minutes) }
            is AppBlockingSettingsAction.SetAllowSkip ->
                change { it.copy(allowSkip = action.allowed) }
        }
    }

    private fun load() {
        loadJob?.cancel()
        update { AppBlockingSettingsState() }
        loadJob = viewModelScope.launch {
            val settings = guarded { loadSettings() }
            ensureActive()
            if (settings is RepositoryResult.Content) {
                update { it.copy(phase = AppBlockingSettingsPhase.READY, settings = settings.value) }
                val stats = guarded { loadStats() }
                ensureActive()
                update { it.copy(stats = (stats as? RepositoryResult.Content)?.value) }
            } else {
                update {
                    it.copy(
                        phase = AppBlockingSettingsPhase.FAILED,
                        failure = (settings as? RepositoryResult.Failure)?.kind,
                    )
                }
            }
        }
    }

    private fun change(transform: (AppBlockingSettings) -> AppBlockingSettings) {
        if (state.value.phase != AppBlockingSettingsPhase.READY) return
        if (wanted == null) held = state.value.settings
        val next = transform(wanted ?: state.value.settings)
        wanted = next
        update { it.copy(settings = next, saveFailed = false, saving = true) }
        if (writing?.isActive != true) {
            writing = viewModelScope.launch {
                writeWanted()
                update { it.copy(saving = false) }
            }
        }
    }

    /** Writes what is wanted until nothing newer is waiting; a refused write restores what the server held. */
    private suspend fun writeWanted() {
        while (true) {
            val target = wanted ?: return
            val saved = guarded { saveSettings(target) } is RepositoryResult.Content
            coroutineContext.ensureActive()
            if (!saved) {
                val restored = held
                wanted = null
                update { it.copy(settings = restored ?: it.settings, saveFailed = true) }
                return
            }
            held = target
            if (wanted == target) wanted = null
        }
    }

    private suspend fun <T> guarded(call: suspend () -> RepositoryResult<T>): RepositoryResult<T>? = try {
        call()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }
}
