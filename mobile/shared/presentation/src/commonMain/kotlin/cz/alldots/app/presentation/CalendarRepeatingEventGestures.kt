package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.isEditable

/**
 * Ends the series of a repeating event before the occurrence's day and closes the item's menu. The occurrence and the
 * later ones are gone from the window before the server answers, and come back with the problem shown when the delete
 * does not happen.
 */
internal fun CalendarGestureViewModel.deleteFollowing(itemId: String) {
    val entry = entryOf(itemId)
    deselect()
    if (entry != null && entry.isEditable && entry.isRepeatingEvent) {
        queued(entry.id, null, CalendarPlacing(entry.id, schedule = null, following = true)) { current, _ ->
            edit.delete(current, following = true)
        }
    }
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
