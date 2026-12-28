package cz.alldots.app.presentation

sealed interface HabitsAction {
    /** Loads again after a failure, showing the wait. */
    data object Retry : HabitsAction

    /** Reloads in place (pull to refresh); the content stays on screen. */
    data object Refresh : HabitsAction

    /** Completes the open day of the habit of [seriesId]. */
    data class Complete(val seriesId: String) : HabitsAction

    /** Stops tracking the series; its history stays and the habit moves to the ended ones. */
    data class StopTracking(val seriesId: String) : HabitsAction

    /** Opens the task of the habit. */
    data class OpenTask(val seriesId: String) : HabitsAction

    data object DismissFailure : HabitsAction
}
