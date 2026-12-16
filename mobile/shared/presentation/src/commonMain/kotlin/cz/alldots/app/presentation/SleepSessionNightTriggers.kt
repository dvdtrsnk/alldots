package cz.alldots.app.presentation

import cz.alldots.app.domain.SleepNightChange

/**
 * Turns the trigger [triggerId] off for the night of the sheet, or on again, and writes the night's whole list at
 * once. The list is shown ahead of the write, also across the refresh of a write that ran before it; a toggle that
 * comes while a write runs takes its turn after it, with the whole list as shown. When the write of the last toggle
 * fails, the list the server last confirmed is shown again; the failed write of an earlier toggle changes nothing
 * shown, since the later toggle's write carries its change too.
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
                    savedSkippedTriggers?.let { showSkippedTriggers(it) }
                }
            },
            onDone = { _ ->
                savedSkippedTriggers = ids
                if (pendingSkippedTriggers === pending) pendingSkippedTriggers = null
            },
        ) {
            useCases.night(day, SleepNightChange(skippedTriggerIds = ids))
        }
    }
}

private fun SleepSession.showSkippedTriggers(ids: List<String>) {
    val current = overview ?: return
    val night = current.night ?: return
    overview = current.copy(night = night.copy(skippedTriggerIds = ids))
}
