package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ScheduleEditing
import cz.alldots.app.domain.isEditable

/** The checkbox of a task, on its own row or in the event [inEventId]; in an event no longer shown, nothing. */
internal fun CalendarGestureViewModel.toggleDone(itemId: String, inEventId: String?) {
    if (entryOf(itemId) == null) return
    if (inEventId != null && entryOf(inEventId) == null) return
    queued(itemId, inEventId) { entry, event ->
        if (event == null) {
            edit.toggleDone(entry).then { undo?.toggled(entry) }
        } else {
            edit.toggleDoneInEvent(entry, event)
        }
    }
}

/**
 * The task will not be done, on its own row or in the event [inEventId]. It is the second tap of a quick pair: it is
 * queued behind the first, so it reads the task as the first left it.
 */
internal fun CalendarGestureViewModel.skipTask(itemId: String, inEventId: String?) {
    if (entryOf(itemId) == null) return
    if (inEventId != null && entryOf(inEventId) == null) return
    queued(itemId, inEventId) { entry, event ->
        if (event == null) edit.skip(entry) else edit.skipInEvent(entry, event)
    }
}

/** A task's row dragged onto another event: it leaves the events it sat in and sits in that one. */
internal fun CalendarGestureViewModel.moveToEvent(itemId: String, eventId: String) {
    val task = entryOf(itemId)?.takeIf { it.isDraggableTask }
    if (task == null || entryOf(eventId) == null) return
    deselect()
    queued(itemId, eventId) { current, event ->
        if (event == null) {
            RepositoryResult.Content(Unit)
        } else {
            edit.moveToEvent(current, event, hostsOf(current.id))
        }
    }
}

/** A task dragged out of its events: it sits in none of them afterwards and is planned where it was dropped. */
internal fun CalendarGestureViewModel.pullFromEvent(action: CalendarAction.Gesture.PullFromEvent) {
    val entry = entryOf(action.itemId)?.takeIf { it.isDraggableTask }
    val day = CalendarDay.parse(action.day)
    if (entry == null || day == null) return
    val schedule = if (action.overAllDayRow) {
        ScheduleEditing.toAllDay(entry.schedule, day)
    } else {
        ScheduleEditing.moveTo(entry.kind, entry.schedule, day, action.rawStart)
    }
    deselect()
    queued(entry.id, null) { current, _ -> edit.pullOutOfEvents(current, schedule) }
}

private val CalendarEntry.isDraggableTask: Boolean
    get() = isEditable && kind == CalendarEntryKind.TASK
