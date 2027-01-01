package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.AppModule
import cz.alldots.app.domain.LoadAppModules
import cz.alldots.app.domain.SetAppModule
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * The switches of the app modules. A switch shows its new value at once and is taken back, with an
 * [AppModulesSettingsEffect.Failed], when the server does not take it; of the answer to a switch only that switch's
 * value is taken, as a snapshot may be older than one already shown, and an answer that does not list the switch leaves
 * the value shown, as the server took the write. The list is read again, quietly, on every event
 * of [changes], the window's change events (docs/adr/2026-11-16-open-mobile-screens-reload-after-any-write-of-their-
 * window.md): the window's own writes, which include a switch made here, and what the server and the offline layer
 * report, which includes an app module switched on any device. A switch whose request is under way keeps the value
 * the person gave it until the server answers, and a read that began before a switch was taken is read again, as it
 * may answer what that switch replaced.
 */
class AppModulesSettingsViewModel internal constructor(
    private val loadModules: LoadAppModules,
    private val setModule: SetAppModule,
    changes: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<AppModulesSettingsState, AppModulesSettingsAction, AppModulesSettingsEffect>(
    AppModulesSettingsState(),
) {
    private var loadJob: Job? = null
    private val writing = mutableSetOf<AppModuleKey>()

    /** How many switches the server took. */
    private var switchesTaken = 0

    init {
        reloadOnChanges(changes, reading = { loadJob }) { load(quietly = true) }
        load(quietly = false)
    }

    override fun onAction(action: AppModulesSettingsAction) {
        if (isClosed) return
        when (action) {
            AppModulesSettingsAction.Retry -> load(quietly = false)
            is AppModulesSettingsAction.Toggle -> toggle(action.key, action.enabled)
        }
    }

    /** A quiet reload of a list on screen keeps it, whatever the answer, until an answer replaces it. */
    private fun load(quietly: Boolean) {
        loadJob?.cancel()
        val keepShown = quietly && state.value.phase == AppModulesSettingsPhase.CONTENT
        if (!keepShown) update { AppModulesSettingsState(saving = writing.isNotEmpty()) }
        val takenBefore = switchesTaken
        loadJob = viewModelScope.launch {
            val result = answer { loadModules() }
            ensureActive()
            if (result is Answer.Done && switchesTaken != takenBefore) {
                load(quietly = true)
            } else {
                update { current ->
                    when (result) {
                        is Answer.Done -> AppModulesSettingsState(
                            AppModulesSettingsPhase.CONTENT,
                            null,
                            current.modules.withAnswer(result.value),
                            saving = writing.isNotEmpty(),
                        )
                        is Answer.Rejected -> if (keepShown) {
                            current
                        } else {
                            AppModulesSettingsState(
                                AppModulesSettingsPhase.ERROR,
                                result.kind,
                                saving = writing.isNotEmpty(),
                            )
                        }
                    }
                }
            }
        }
    }

    private fun toggle(key: AppModuleKey, enabled: Boolean) {
        val before = state.value.modules.firstOrNull { it.key == key }?.enabled ?: return
        if (before == enabled || key in writing) return
        writing += key
        update { it.copy(modules = it.modules.with(key, enabled), saving = true) }
        viewModelScope.launch {
            val result = answer { setModule(key, enabled) }
            ensureActive()
            writing -= key
            when (result) {
                is Answer.Done -> {
                    switchesTaken += 1
                    val value = result.value.firstOrNull { it.key == key }?.enabled ?: enabled
                    update { it.copy(modules = it.modules.with(key, value), saving = writing.isNotEmpty()) }
                }
                is Answer.Rejected -> {
                    update { it.copy(modules = it.modules.with(key, before), saving = writing.isNotEmpty()) }
                    emit(AppModulesSettingsEffect.Failed(result.kind))
                }
            }
        }
    }

    /** What the server answered, except for the switches whose request is under way, which keep their shown value. */
    private fun List<AppModuleSwitch>.withAnswer(answer: List<AppModule>): List<AppModuleSwitch> =
        answer.map { module ->
            firstOrNull { it.key == module.key && it.key in writing } ?: AppModuleSwitch(module.key, module.enabled)
        }
}

private fun List<AppModuleSwitch>.with(key: AppModuleKey, enabled: Boolean): List<AppModuleSwitch> =
    map { if (it.key == key) it.copy(enabled = enabled) else it }
