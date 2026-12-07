package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.isEditable

/** Ends the series of a repeating event before the occurrence's day and closes the item's menu. */
internal fun CalendarGestureViewModel.deleteFollowing(itemId: String) {
    val entry = entryOf(itemId)
    deselect()
    if (entry != null && entry.isEditable && entry.isRepeatingEvent) write { edit.delete(entry, following = true) }
}

/**
 * The move of one occurrence a drop of [target] at [schedule] must ask about first: a move of a repeating event itself,
 * not of a task into one, to a place it is not already at. `null` when the drop is written without a question.
 */
internal fun CalendarGestureViewModel.scopeQuestion(
    target: Pair<String, String?>?,
    schedule: CalendarSchedule?,
): CalendarPlacing? {
    val entry = target?.takeIf { it.second == null }?.let { entryOf(it.first) } ?: return null
    return schedule?.takeIf { entry.isRepeatingEvent && it != entry.schedule }
        ?.let { CalendarPlacing(entry.id, it, following = false) }
}
