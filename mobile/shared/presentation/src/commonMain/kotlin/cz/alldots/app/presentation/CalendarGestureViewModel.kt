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

    /** Lets go of the held item and closes its menu. */
    internal fun deselect() {
        update { it.copy(selectedItemId = null) }
    }

    internal fun select(itemId: String) {
        if (entryOf(itemId)?.isEditable == true) update { it.copy(selectedItemId = itemId) }
    }

    internal fun dragMove(action: CalendarAction.Gesture.DragMove) {
        val entry = entryOf(action.itemId)
        val day = CalendarDay.parse(action.day)
        if (entry == null || day == null || !entry.isEditable) return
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
        if (entry == null || !entry.isEditable) return
        val schedule = when (action.edge) {
            CalendarEdge.START -> ScheduleEditing.resizeStart(entry.schedule, action.rawMinutes)
            CalendarEdge.END -> ScheduleEditing.resizeEnd(entry.schedule, action.rawMinutes)
        }
        preview(entry, schedule, null)
    }

    /**
     * The finger lifted: write the previewed move, or drop it. The move of a repeating event to another place waits
     * for [applyScope] instead, with its preview kept, until the person says which occurrences it is for.
     */
    /**
     * The end of a drag: a drop ([CalendarAction.Gesture.EndDrag]), or the answer to the question a dropped move of a
     * repeating event asks ([CalendarAction.Gesture.ApplyScope], [CalendarAction.Gesture.CancelScope]). A drop that moves
     * a repeating event asks first which occurrences it is for and keeps its preview until it is answered.
     */
    internal fun endDrag(action: CalendarAction.Gesture) {
        val scope = (action as? CalendarAction.Gesture.ApplyScope)?.scope
        val target = dragTarget
        val schedule = dragSchedule
        val dropped = action is CalendarAction.Gesture.EndDrag && action.commit
        val asked = if (dropped) scopeQuestion(target, schedule) else null
        if (asked != null) {
            update { it.copy(askingScope = asked, selectedItemId = null) }
            return
        }
        // An answer that no question is waiting for, a reload having cleared it, writes nothing.
        val answered = scope != null && state.value.askingScope != null
        val commit = (action as? CalendarAction.Gesture.EndDrag)?.commit ?: answered
        dragTarget = null
        dragSchedule = null
        if (target == null || schedule == null || !commit) {
            update { it.copy(drag = null, askingScope = null) }
            return
        }
        update { it.copy(drag = it.drag?.copy(committing = true), selectedItemId = null, askingScope = null) }
        val (itemId, hostId) = target
        queued(itemId, hostId) { item, host ->
            when {
                host != null -> edit.putTaskInEvent(item, host)
                else -> edit.reschedule(item, schedule, following = scope == CalendarChangeScope.FUTURE_EVENTS)
            }
        }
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
private fun CalendarEntryKind.forMoving(): CalendarEntryKind =
    if (this == CalendarEntryKind.TRACE) CalendarEntryKind.TASK else this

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
