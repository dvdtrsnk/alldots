package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.EventTaskEntry
import cz.alldots.app.domain.EventTaskState
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ScheduleEditing
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.isEditable

/** The checkbox of a task, on its own row or in the event [inEventId]; in an event no longer shown, nothing. */
internal fun CalendarGestureViewModel.toggleDone(itemId: String, inEventId: String?) {
    val task = entryOf(itemId) ?: return
    if (inEventId != null && entryOf(inEventId) == null) return
    if (task.tenant is Tenant.Space) {
        tickInSpace(task, inEventId, skip = false)
        return
    }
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
    val task = entryOf(itemId) ?: return
    if (inEventId != null && entryOf(inEventId) == null) return
    if (task.tenant is Tenant.Space) {
        tickInSpace(task, inEventId, skip = true)
        return
    }
    queued(itemId, inEventId) { entry, event ->
        if (event == null) edit.skip(entry) else edit.skipInEvent(entry, event)
    }
}

/**
 * A tick, or with [skip] a skip, of a task of a space. The tap fixes the status the person wants by the one they see,
 * so nothing read later turns it round. At its turn it is written unless the task has it already, and it names what the
 * person saw when the task holds something else by then; the command of an event always names it. A task done
 * elsewhere is not opened in an event, and its row there cannot be ticked.
 */
private fun CalendarGestureViewModel.tickInSpace(task: CalendarEntry, inEventId: String?, skip: Boolean) {
    val row = inEventId?.let { entryOf(it) }?.rowOf(task.id)
    if (!skip && row?.state == EventTaskState.DONE_ELSEWHERE) return
    val shown = (row?.status ?: task.status).asStatusChange()
    val open = ItemChange.Done(false)
    val wanted = if (skip) ItemChange.WontDo else ItemChange.Done(answered.statusSeen(task.id, shown) == open)
    val tick = answered.ticked(task.id, shown, wanted)
    var wrote = false
    var commanded = false
    queued(
        task.id,
        inEventId,
        // A command waits for its answer, so a repeat would only list the refused change twice.
        repeats = { !commanded },
        ended = { succeeded -> answered.ended(tick, succeeded && wrote) },
    ) { entry, event ->
        val there = event?.rowOf(entry.id)
        val current = (there?.status ?: entry.status).asStatusChange()
        // The row of an event does not show a write that waits to be sent, so the own last one is asked for too.
        val own = answered.lastStatus(entry.id)
        val held = current == wanted && (own == null || own == wanted)
        wrote = !held && !(wanted == open && there?.state == EventTaskState.DONE_ELSEWHERE)
        commanded = wrote && there != null && wanted != open
        if (wrote) {
            val over = tick.saw.takeIf { commanded || it != current }
            edit.setStatus(entry, event, wanted.asStatus(), over?.asStatus())
        } else {
            RepositoryResult.Content(Unit)
        }
    }
}

private fun CalendarEntry.rowOf(taskId: String): EventTaskEntry? = tasks.firstOrNull { it.id == taskId }

/** A missed task, like one without a status, is open. */
private fun String?.asStatusChange(): ItemChange = when (this) {
    CalendarEntry.STATUS_DONE -> ItemChange.Done(true)
    CalendarEntry.STATUS_WONT_DO -> ItemChange.WontDo
    else -> ItemChange.Done(false)
}

private fun ItemChange.asStatus(): String = when (this) {
    ItemChange.WontDo -> CalendarEntry.STATUS_WONT_DO
    ItemChange.Done(true) -> CalendarEntry.STATUS_DONE
    else -> CalendarEntry.STATUS_OPEN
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
