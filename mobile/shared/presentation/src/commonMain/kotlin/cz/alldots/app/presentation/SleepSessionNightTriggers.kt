package cz.alldots.app.presentation

import cz.alldots.app.domain.SleepNightChange

/**
 * Turns the trigger [triggerId] off for the night of the sheet, or on again, and writes the night's whole list at
 * once. The list is shown ahead of the write, also across the refresh of a write that ran before it, and undone when
 * the write fails and no later toggle is waiting; a toggle that comes while a write runs takes its turn after it.
 */
internal fun SleepSession.setTriggerSkipped(triggerId: String, skipped: Boolean) {
    val day = nightDay
    val current = overview
    val night = current?.night
    if (day == null || current == null || night == null) return
    val ids = night.skippedTriggerIds.filter { it != triggerId } + if (skipped) listOf(triggerId) else emptyList()
    if (ids.toSet() != night.skippedTriggerIds.toSet()) {
        val pending = PendingSkippedTriggers(ids)
        pendingSkippedTriggers = pending
        overview = current.copy(night = night.copy(skippedTriggerIds = ids))
        publish()
        write(
            waits = true,
            onFailed = {
                if (pendingSkippedTriggers === pending) {
                    pendingSkippedTriggers = null
                    showSkippedTriggers(night.skippedTriggerIds)
                }
            },
            onDone = { _ -> if (pendingSkippedTriggers === pending) pendingSkippedTriggers = null },
        ) {
            useCases.night(day, SleepNightChange(skippedTriggerIds = ids))
        }
    }
}

private fun SleepSession.showSkippedTriggers(ids: List<String>) {
    overview = overview?.let { it.copy(night = it.night?.copy(skippedTriggerIds = ids)) }
}
