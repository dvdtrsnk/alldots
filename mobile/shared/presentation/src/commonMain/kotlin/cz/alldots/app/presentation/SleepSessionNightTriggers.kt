package cz.alldots.app.presentation

import cz.alldots.app.domain.SleepNightChange

/**
 * Turns the trigger [triggerId] off for the night of the sheet, or on again, and writes the night's whole list at
 * once. The list is shown ahead of the write and undone when the write fails; a toggle that comes while a write runs
 * takes its turn after it.
 */
internal fun SleepSession.setTriggerSkipped(triggerId: String, skipped: Boolean) {
    val day = nightDay
    val current = overview
    val night = current?.night
    if (day == null || current == null || night == null) return
    val ids = night.skippedTriggerIds.filter { it != triggerId } + if (skipped) listOf(triggerId) else emptyList()
    if (ids.toSet() != night.skippedTriggerIds.toSet()) {
        overview = current.copy(night = night.copy(skippedTriggerIds = ids))
        publish()
        write(waits = true, onFailed = { showSkippedTriggers(night.skippedTriggerIds) }) {
            useCases.night(day, SleepNightChange(skippedTriggerIds = ids))
        }
    }
}

private fun SleepSession.showSkippedTriggers(ids: List<String>) {
    overview = overview?.let { it.copy(night = it.night?.copy(skippedTriggerIds = ids)) }
}
