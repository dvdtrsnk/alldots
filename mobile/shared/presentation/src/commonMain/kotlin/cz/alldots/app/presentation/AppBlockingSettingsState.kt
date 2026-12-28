package cz.alldots.app.presentation

import cz.alldots.app.core.AppBlockingLandingPage
import cz.alldots.app.core.AppBlockingSettings
import cz.alldots.app.core.AppBlockingStats
import cz.alldots.app.core.FailureKind

enum class AppBlockingSettingsPhase { LOADING, READY, FAILED }

/**
 * [settings] is what the screen shows, which is the person's latest choice while it is written. [stats] is `null`
 * while the pauses could not be read. [saveFailed] says the last choice was not written and [settings] is what the
 * server holds again. [saving] is `true` while a choice is being written.
 */
data class AppBlockingSettingsState(
    val phase: AppBlockingSettingsPhase = AppBlockingSettingsPhase.LOADING,
    val settings: AppBlockingSettings = AppBlockingSettings.DEFAULT,
    val stats: AppBlockingStats? = null,
    val saveFailed: Boolean = false,
    val failure: FailureKind? = null,
    val saving: Boolean = false,
)

sealed interface AppBlockingSettingsAction {
    data class SetLandingPage(val page: AppBlockingLandingPage) : AppBlockingSettingsAction
    data class SetWaitSeconds(val seconds: Int) : AppBlockingSettingsAction

    /** The return window in minutes, one of `AppBlockingRules.returnChoices`; 0 switches it off. */
    data class SetReturnMinutes(val minutes: Int) : AppBlockingSettingsAction

    /** Whether the person may go on to the blocked app before the wait is over. */
    data class SetAllowSkip(val allowed: Boolean) : AppBlockingSettingsAction

    /** Reads again after a failed read. */
    data object Retry : AppBlockingSettingsAction
}

sealed interface AppBlockingSettingsEffect {
    /** The App blocking app module was switched off, so the screen ends. */
    data object Close : AppBlockingSettingsEffect
}
