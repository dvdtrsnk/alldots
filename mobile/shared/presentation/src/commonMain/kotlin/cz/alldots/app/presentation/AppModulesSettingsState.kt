package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind

enum class AppModulesSettingsPhase { LOADING, CONTENT, ERROR }

/** One app module and whether the person has it switched on. */
data class AppModuleSwitch(val key: AppModuleKey, val enabled: Boolean)

/**
 * The app modules in the order the server lists them; [failure] is why they could not be loaded. [saving] is `true`
 * while a switch is being written.
 */
data class AppModulesSettingsState(
    val phase: AppModulesSettingsPhase = AppModulesSettingsPhase.LOADING,
    val failure: FailureKind? = null,
    val modules: List<AppModuleSwitch> = emptyList(),
    val saving: Boolean = false,
)

sealed interface AppModulesSettingsAction {
    data object Retry : AppModulesSettingsAction

    data class Toggle(val key: AppModuleKey, val enabled: Boolean) : AppModulesSettingsAction
}

sealed interface AppModulesSettingsEffect {
    /** A change the server refused or could not take was taken back; [kind] is the reason, `null` when unexpected. */
    data class Failed(val kind: FailureKind?) : AppModulesSettingsEffect
}
