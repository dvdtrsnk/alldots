package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.PointerScheduling
import cz.alldots.app.domain.ScheduleEdge
import cz.alldots.app.domain.ScheduleEditing
import cz.alldots.app.domain.isEditable
import cz.alldots.app.domain.map

/** A handle dragged by a finger on its day, or an item or its edge by a pointer anywhere. */
internal fun CalendarGestureViewModel.edgeOrPointerDrag(action: CalendarAction.Gesture) {
    when (action) {
        is CalendarAction.Gesture.DragToDay -> dragToDay(action)
        is CalendarAction.Gesture.DragEdge -> dragEdge(action)
        is CalendarAction.Gesture.DragResize -> dragResize(action)
        else -> Unit
    }
}

/** An item carried by a pointer, which takes an event past midnight and over days. */
private fun CalendarGestureViewModel.dragToDay(action: CalendarAction.Gesture.DragToDay) {
    val entry = entryOf(action.itemId)
    val day = CalendarDay.parse(action.day)
    if (entry == null || day == null || !entry.isEditable) return
    preview(entry, entry.carriedTo(day, action.rawStart), null)
}

/** The schedule of the entry when a pointer puts it on [day] at [rawStart], or at its own times without one. */
internal fun CalendarEntry.carriedTo(day: CalendarDay, rawStart: Int?): CalendarSchedule =
    PointerScheduling.startAt(kind.forMoving(), schedule, day, rawStart)

/** A copy dropped where the pointer left it; it waits for the writes before it as a move does. */
internal fun CalendarGestureViewModel.copyTo(action: CalendarAction.Edit.CopyTo) {
    val day = CalendarDay.parse(action.day)
    val entry = entryOf(action.itemId)
    if (entry == null || day == null) return
    val schedule = when {
        action.allDay && !entry.schedule.allDay -> ScheduleEditing.toAllDay(entry.schedule, day)
        else -> entry.carriedTo(day, action.rawStart.takeIf { !action.allDay })
    }
    queued(entry.id, null) { current, _ ->
        edit.duplicate(current, schedule).then { undo?.duplicated(current, it) }.map { }
    }
}

/** An edge of an item dragged by a pointer, past midnight and over days too. */
private fun CalendarGestureViewModel.dragEdge(action: CalendarAction.Gesture.DragEdge) {
    val entry = entryOf(action.itemId)
    val day = CalendarDay.parse(action.day)
    if (entry == null || day == null || !entry.isEditable) return
    val edge = when (action.edge) {
        CalendarEdge.START -> ScheduleEdge.START
        CalendarEdge.END -> ScheduleEdge.END
    }
    val kind = entry.kind.forMoving()
    preview(entry, PointerScheduling.stretch(kind, entry.schedule, edge, day, action.rawMinutes), null)
}
