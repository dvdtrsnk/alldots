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
import cz.alldots.app.domain.setStatus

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
 * so nothing read later turns it round. Its turn writes what [writeOf] answers. A task done elsewhere cannot be ticked
 * in the row of an event.
 */
private fun CalendarGestureViewModel.tickInSpace(task: CalendarEntry, inEventId: String?, skip: Boolean) {
    val row = inEventId?.let { entryOf(it) }?.rowOf(task.id)
    if (!skip && row?.state == EventTaskState.DONE_ELSEWHERE) return
    val shown = (row?.status ?: task.status).asStatusChange()
    val tick = answered.ticked(task.id, shown) { seen ->
        if (skip) ItemChange.WontDo else ItemChange.Done(seen == ItemChange.Done(false))
    }
    var write: StatusWrite? = null
    queued(
        task.id,
        inEventId,
        // A command waits for its answer, so a repeat would only list the refused change twice.
        repeats = { write?.byCommand != true },
        ended = { succeeded -> answered.ended(tick, succeeded && write != null) },
    ) { entry, event ->
        write = answered.writeOf(tick, entry, event)
        write?.let { edit.setStatus(entry, event, it.status.asStatus(), it.over?.asStatus()) }
            ?: RepositoryResult.Content(Unit)
    }
}

/** The write of a status: [over] names what the person saw, and [byCommand] says it goes by the command of the event. */
private class StatusWrite(val status: ItemChange, val over: ItemChange?, val byCommand: Boolean)

/**
 * What [tick] writes to [task] as it is now, in [event]; `null` when the task has its status already, or when it would
 * open a task in an event that was done elsewhere. It names what the person saw when the task holds something else by
 * now, and always for the command of an event.
 */
private fun AnsweredWrites.writeOf(tick: Tick, task: CalendarEntry, event: CalendarEntry?): StatusWrite? {
    val row = event?.rowOf(task.id)
    val current = (row?.status ?: task.status).asStatusChange()
    // The row of an event does not show a write that waits to be sent, so the own last one is asked for too.
    val own = lastStatus(task.id)
    val open = ItemChange.Done(false)
    val held = current == tick.wanted && (own == null || own == tick.wanted)
    if (held || tick.wanted == open && row?.state == EventTaskState.DONE_ELSEWHERE) return null
    val byCommand = row != null && tick.wanted != open
    return StatusWrite(tick.wanted, tick.saw.takeIf { byCommand || it != current }, byCommand)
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
