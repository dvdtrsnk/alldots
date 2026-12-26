package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ScheduleEditing
import cz.alldots.app.domain.TaskStatusWrite
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.isDoneElsewhere
import cz.alldots.app.domain.isEditable
import cz.alldots.app.domain.setStatus
import cz.alldots.app.domain.status
import cz.alldots.app.domain.taskStatusWrite
import cz.alldots.app.domain.tickedTaskStatus
import cz.alldots.app.domain.wantedTaskStatus

/** The checkbox of a task, on its own row or in the event [inEventId]; in an event no longer shown, nothing. */
internal fun CalendarGestureViewModel.toggleDone(itemId: String, inEventId: String?) {
    val task = entryOf(itemId) ?: return
    when {
        inEventId != null && entryOf(inEventId) == null -> Unit
        task.tenant is Tenant.Space -> tickInSpace(task, inEventId, skip = false)
        else -> queued(itemId, inEventId) { entry, event ->
            if (event == null) {
                edit.toggleDone(entry).then { undo?.toggled(entry) }
            } else {
                edit.toggleDoneInEvent(entry, event)
            }
        }
    }
}

/**
 * The task will not be done, on its own row or in the event [inEventId]. It is the second tap of a quick pair: it is
 * queued behind the first, so it reads the task as the first left it.
 */
internal fun CalendarGestureViewModel.skipTask(itemId: String, inEventId: String?) {
    val task = entryOf(itemId) ?: return
    when {
        inEventId != null && entryOf(inEventId) == null -> Unit
        task.tenant is Tenant.Space -> tickInSpace(task, inEventId, skip = true)
        else -> queued(itemId, inEventId) { entry, event ->
            if (event == null) edit.skip(entry) else edit.skipInEvent(entry, event)
        }
    }
}

/**
 * A tick, or with [skip] a skip, of a task of a space. The tap fixes the status the person wants by the one they see,
 * so nothing read later turns it round. Its turn writes what [taskStatusWrite] answers.
 */
private fun CalendarGestureViewModel.tickInSpace(task: CalendarEntry, inEventId: String?, skip: Boolean) {
    val host = inEventId?.let { entryOf(it) }
    if (!skip && host?.isDoneElsewhere(task.id) == true) return
    val row = host?.tasks?.firstOrNull { it.id == task.id }
    val shown = tickedTaskStatus(row?.status ?: task.status)
    val tick = answered.ticked(task.id, shown) { seen -> wantedTaskStatus(seen, skip) }
    var write: TaskStatusWrite? = null
    queued(
        task.id,
        inEventId,
        // A command waits for its answer, so a repeat would only list the refused change twice.
        repeats = { write?.byCommand != true },
        ended = { succeeded -> answered.ended(tick, succeeded && write != null) },
    ) { entry, event ->
        val was = answered.lastStatus(entry.id) ?: entry.status
        write = taskStatusWrite(entry, event, tick.wanted, tick.saw, answered.lastStatus(entry.id))
        val ticked = write?.let { edit.setStatus(entry, event, it) } ?: RepositoryResult.Content(Unit)
        // As a tick of a personal task, one of a task's own row can be taken back.
        // The step is that of the write, which the screen may not show yet.
        val changed = write?.status?.let { (it == CalendarEntry.STATUS_DONE) != (was == CalendarEntry.STATUS_DONE) }
        if (changed == true && !skip && event == null) {
            ticked.then { undo?.toggled(entry.copy(status = was)) }
        } else {
            ticked
        }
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
