package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.PointerScheduling
import cz.alldots.app.domain.ScheduleEdge
import cz.alldots.app.domain.isEditable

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
    preview(entry, PointerScheduling.startAt(entry.kind.forMoving(), entry.schedule, day, action.rawStart), null)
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
