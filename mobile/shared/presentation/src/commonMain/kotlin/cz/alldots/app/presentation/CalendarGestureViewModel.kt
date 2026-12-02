package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.EditCalendarEntry
import cz.alldots.app.domain.LoadCalendarWindow
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ScheduleEditing
import cz.alldots.app.domain.isEditable
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Selection, taps, dragging and the writes they lead to. A drag keeps a preview in the state, computed by the
 * scheduling rules of the domain from the raw minutes the gesture reports; the drop writes it, and the preview stays
 * until the answer of the server is shown. A write of a task or an event waits in a queue for the writes before it and
 * their reloads, and then reads the item again, so quick taps and drops one after another all happen, each on the
 * version the earlier one left.
 */
abstract class CalendarGestureViewModel internal constructor(
    initialDay: String,
    loadWindow: LoadCalendarWindow,
    changes: CalendarChanges,
    internal val edit: EditCalendarEntry,
) : CalendarWindowViewModel(initialDay, loadWindow, changes) {
    private var writeJob: Job? = null
    private var dragSchedule: CalendarSchedule? = null
    /** The item the current drag previews and the event it is over, kept apart from the state a reload clears. */
    private var dragTarget: Pair<String, String?>? = null
    private val writeLock = Mutex()

    internal fun tap(itemId: String) {
        // A tap while an item is held only lets go of it; opening is for a tap on an item nothing holds.
        if (state.value.selectedItemId != null) {
            update { it.copy(selectedItemId = null) }
            return
        }
        entryOf(itemId)?.let { emit(CalendarEffect.OpenDetails(itemId, it.kind.toItemKind(), it.date.toString())) }
    }

    internal fun select(itemId: String) {
        if (entryOf(itemId)?.isEditable == true) update { it.copy(selectedItemId = itemId) }
    }

    internal fun dragMove(action: CalendarAction.Gesture.DragMove) {
        val entry = entryOf(action.itemId)
        val day = CalendarDay.parse(action.day)
        if (entry == null || day == null || !canDrag(entry)) return
        val host = action.overEventId?.let { entryOf(it) }?.takeIf { entry.canBePutInto(it) }
        val schedule = when {
            host != null -> entry.schedule
            action.overAllDayRow -> ScheduleEditing.toAllDay(entry.schedule, day)
            else -> ScheduleEditing.moveTo(entry.kind.forMoving(), entry.schedule, day, action.rawStart)
        }
        preview(entry, schedule, host?.id)
    }

    internal fun dragResize(action: CalendarAction.Gesture.DragResize) {
        val entry = entryOf(action.itemId)
        if (entry == null || !canDrag(entry)) return
        val schedule = when (action.edge) {
            CalendarEdge.START -> ScheduleEditing.resizeStart(entry.schedule, action.rawMinutes)
            CalendarEdge.END -> ScheduleEditing.resizeEnd(entry.schedule, action.rawMinutes)
        }
        preview(entry, schedule, null)
    }

    /** The finger lifted: write the previewed move, or drop it. */
    internal fun endDrag(commit: Boolean) {
        val target = dragTarget
        val schedule = dragSchedule
        dragTarget = null
        dragSchedule = null
        if (target == null || schedule == null) {
            update { it.copy(drag = null) }
            return
        }
        if (!commit) {
            update { it.copy(drag = null) }
            return
        }
        update { it.copy(drag = it.drag?.copy(committing = true), selectedItemId = null) }
        val (itemId, hostId) = target
        queued(itemId, hostId) { entry, host ->
            if (host != null) edit.putTaskInEvent(entry, host) else edit.reschedule(entry, schedule)
        }
    }

    /** The checkbox of a task, on its own row or in the event [inEventId]; in an event no longer shown, nothing. */
    internal fun toggleDone(itemId: String, inEventId: String?) {
        if (entryOf(itemId) == null) return
        if (inEventId != null && entryOf(inEventId) == null) return
        queued(itemId, inEventId) { entry, event ->
            if (event == null) edit.toggleDone(entry) else edit.toggleDoneInEvent(entry, event)
        }
    }

    /**
     * The task will not be done, on its own row or in the event [inEventId]. It is the second tap of a quick pair: it
     * is queued behind the first, so it reads the task as the first left it.
     */
    internal fun skipTask(itemId: String, inEventId: String?) {
        if (entryOf(itemId) == null) return
        if (inEventId != null && entryOf(inEventId) == null) return
        queued(itemId, inEventId) { entry, event ->
            if (event == null) edit.skip(entry) else edit.skipInEvent(entry, event)
        }
    }

    /** A task's row dragged onto another event: it leaves the events it sat in and sits in that one. */
    internal fun moveToEvent(itemId: String, eventId: String) {
        val entry = entryOf(itemId)
        if (entry == null || !canDrag(entry) || entry.kind != CalendarEntryKind.TASK || entryOf(eventId) == null) return
        update { it.copy(selectedItemId = null) }
        queued(itemId, eventId) { current, event -> if (event == null) RepositoryResult.Content(Unit) else edit.moveToEvent(current, event) }
    }

    /** A task dragged out of its events: it sits in none of them afterwards and is planned where it was dropped. */
    internal fun pullFromEvent(action: CalendarAction.Gesture.PullFromEvent) {
        val entry = entryOf(action.itemId)
        val day = CalendarDay.parse(action.day)
        if (entry == null || day == null || !canDrag(entry) || entry.kind != CalendarEntryKind.TASK) return
        val schedule = if (action.overAllDayRow) {
            ScheduleEditing.toAllDay(entry.schedule, day)
        } else {
            ScheduleEditing.moveTo(entry.kind, entry.schedule, day, action.rawStart)
        }
        update { it.copy(selectedItemId = null) }
        queued(entry.id, null) { current, _ -> edit.pullOutOfEvents(current, schedule) }
    }

    /**
     * Writes after every write queued before it and the reload that follows each. [itemId] and [hostId] are read again
     * when their turn comes, so the write names the version the earlier writes left. An item that is gone by then
     * is left alone. A refused write is made once more after the window is read again.
     */
    internal fun queued(
        itemId: String,
        hostId: String?,
        operation: suspend (CalendarEntry, CalendarEntry?) -> RepositoryResult<Unit>,
    ) {
        viewModelScope.launch {
            writeLock.withLock {
                state.first { !it.busy }
                val entry = entryOf(itemId)
                val host = hostId?.let { entryOf(it) }
                if (entry == null || (hostId != null && host == null)) {
                    update { it.copy(drag = null) }
                    return@withLock
                }
                update { it.copy(busy = true, problem = false, problemFailure = null) }
                val first = guarded { operation(entry, host) }
                // Refused, most often because the item changed elsewhere since the window was read: the window is read
                // again and the change is made once more to the item as it is now.
                val result = if (first is RepositoryResult.Failure && first.kind == FailureKind.REJECTED) {
                    reload()
                    state.first { !it.busy }
                    val fresh = entryOf(itemId)
                    val freshHost = hostId?.let { entryOf(it) }
                    if (fresh == null || (hostId != null && freshHost == null)) {
                        first
                    } else {
                        update { it.copy(busy = true) }
                        guarded { operation(fresh, freshHost) }
                    }
                } else {
                    first
                }
                when (result) {
                    is RepositoryResult.Content -> reload()
                    is RepositoryResult.Failure -> writeFailed(result.kind)
                    null -> writeFailed(null)
                }
                state.first { !it.busy }
            }
        }
    }

    /** Runs a write; the window reloads when it is done, which also takes the preview of a drag away. */
    internal fun <T> write(operation: suspend () -> RepositoryResult<T>) {
        if (state.value.busy) return
        update { it.copy(busy = true, problem = false, problemFailure = null) }
        writeJob?.cancel()
        writeJob = viewModelScope.launch {
            val result = guarded(operation)
            ensureActive()
            dragSchedule = null
            when (result) {
                is RepositoryResult.Content -> reload()
                is RepositoryResult.Failure -> writeFailed(result.kind)
                null -> writeFailed(null)
            }
        }
    }

    private fun canDrag(entry: CalendarEntry): Boolean = entry.isEditable

    private fun preview(entry: CalendarEntry, schedule: CalendarSchedule, intoEventId: String?) {
        dragSchedule = schedule
        dragTarget = entry.id to intoEventId
        val timed = !schedule.allDay
        update {
            it.copy(
                selectedItemId = entry.id,
                drag = CalendarDrag(
                    itemId = entry.id,
                    date = schedule.date.toString(),
                    allDay = schedule.allDay,
                    startMinutes = schedule.timeFrom?.minutes,
                    endMinutes = if (timed) ScheduleEditing.visibleEnd(schedule) else null,
                    intoEventId = intoEventId,
                    committing = false,
                ),
            )
        }
    }

    private fun writeFailed(kind: FailureKind?) {
        update { it.copy(busy = false, drag = null, sleepDrag = null, problem = true, problemFailure = kind) }
    }
}

/** A trace of a past day moves like the task it stands for. */
private fun CalendarEntryKind.forMoving(): CalendarEntryKind = if (this == CalendarEntryKind.TRACE) CalendarEntryKind.TASK else this

/** Whether this task may be dropped into [event]: another event, stored or a series occurrence. */
private fun CalendarEntry.canBePutInto(event: CalendarEntry): Boolean =
    kind == CalendarEntryKind.TASK && event.kind == CalendarEntryKind.EVENT && event.id != id && event.isEditable

internal fun CalendarEntryKind.toItemKind(): CalendarItemKind = when (this) {
    CalendarEntryKind.EVENT -> CalendarItemKind.EVENT
    CalendarEntryKind.TASK -> CalendarItemKind.TASK
    CalendarEntryKind.BIRTHDAY -> CalendarItemKind.BIRTHDAY
    CalendarEntryKind.HOLIDAY -> CalendarItemKind.HOLIDAY
    CalendarEntryKind.SLEEP -> CalendarItemKind.SLEEP
    CalendarEntryKind.TRACE -> CalendarItemKind.TRACE
}
