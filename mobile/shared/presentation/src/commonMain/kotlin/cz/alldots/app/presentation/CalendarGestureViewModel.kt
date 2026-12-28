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
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.isEditable
import cz.alldots.app.domain.isMovable
import cz.alldots.app.domain.map
import cz.alldots.app.domain.rescheduleFollowing
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Selection, taps, dragging and the writes they lead to. A drag keeps a preview in the state, computed by the
 * scheduling rules of the domain from the raw minutes the gesture reports. A drop that moves an item of the window
 * shows it at its new place at once, the later occurrences of its series too when the move is for them, and the
 * preview ends; a drop into an event keeps its preview until the answer of the server is shown. A write of a task or
 * an event waits in a queue for the writes before it and their reloads, and then reads the item again, so quick taps
 * and drops one after another all happen, each on the version the earlier one left.
 */
@Suppress("TooManyFunctions") // The one owner of the gestures: each kind of gesture and write is a function.
abstract class CalendarGestureViewModel internal constructor(
    initialDay: String,
    loadWindow: LoadCalendarWindow,
    changes: CalendarChanges,
    internal val edit: EditCalendarEntry,
    internal val undo: CalendarUndo? = null,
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
        entryOf(itemId)?.let { entry ->
            val space = (entry.tenant as? Tenant.Space)?.id
            emit(CalendarEffect.OpenDetails(itemId, entry.kind.toItemKind(), entry.date.toString(), space))
        }
    }

    /** Lets go of the held item and closes its menu. */
    internal fun deselect() {
        update { it.copy(selectedItemId = null) }
    }

    internal fun select(itemId: String) {
        if (entryOf(itemId)?.isMovable == true) update { it.copy(selectedItemId = itemId) }
    }

    internal fun dragMove(action: CalendarAction.Gesture.DragMove) {
        val entry = entryOf(action.itemId)
        val day = CalendarDay.parse(action.day)
        if (entry == null || day == null || !entry.isMovable) return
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
        if (entry == null || !entry.isMovable) return
        val schedule = when (action.edge) {
            CalendarEdge.START -> ScheduleEditing.resizeStart(entry.schedule, action.rawMinutes)
            CalendarEdge.END -> ScheduleEditing.resizeEnd(entry.schedule, action.rawMinutes)
        }
        preview(entry, schedule, null)
    }

    /**
     * The end of a drag: a drop ([CalendarAction.Gesture.EndDrag]), or the answer to the question a dropped move of a
     * repeating event asks ([CalendarAction.Gesture.ApplyScope], [CalendarAction.Gesture.CancelScope]). A drop that moves
     * a repeating event asks first which occurrences it is for, and shows the event where it was dropped until it is
     * answered: the answer is given as the question goes away, so the screen under it already shows the move. Cancel
     * puts the event back.
     */
    internal fun endDrag(action: CalendarAction.Gesture) {
        val scope = (action as? CalendarAction.Gesture.ApplyScope)?.scope
        val target = dragTarget
        val schedule = dragSchedule
        val dropped = action is CalendarAction.Gesture.EndDrag && action.commit
        val asked = if (dropped) scopeQuestion(target, schedule) else null
        if (asked != null) {
            val days = writesShown.ask(asked)
            update { it.copy(askingScope = asked.itemId, selectedItemId = null).movedTo(days) }
            return
        }
        // An answer that no question is waiting for, a reload having cleared it, writes nothing.
        val answered = scope != null && state.value.askingScope != null
        val commit = (action as? CalendarAction.Gesture.EndDrag)?.commit ?: answered
        dragTarget = null
        dragSchedule = null
        // The move shown while asking makes way for the one written, which the write draws in the same state.
        val back = writesShown.unask()
        if (target == null || schedule == null || !commit) {
            update { it.copy(drag = null, askingScope = null).movedTo(back) }
            return
        }
        val (itemId, hostId) = target
        val following = scope == CalendarChangeScope.FUTURE_EVENTS
        val from = scheduleShown(itemId)
        // A drop that moves the item itself leaves it held where it landed, as the system Calendar does, and still
        // held at its old place when the write is refused; one that puts a task into an event, or that answered which
        // occurrences it is for, lets go of it.
        val stillHeld = itemId.takeIf { hostId == null && action is CalendarAction.Gesture.EndDrag }
        update { it.copy(drag = it.drag?.copy(committing = true), selectedItemId = stillHeld, askingScope = null) }
        val placing = CalendarPlacing(itemId, schedule, following, from).takeIf { hostId == null }
        queued(itemId, hostId, placing) { item, host ->
            when {
                host != null -> edit.putTaskInEvent(item, host)
                following -> edit.rescheduleFollowing(item, schedule, movedFrom(item, from)).map { series ->
                    writesShown.moved(item, series, schedule.date)
                }
                else -> move(item, schedule, from)
            }
        }
    }

    /**
     * Writes after every write queued before it and the reload that follows each. [itemId] and [hostId] are read again
     * when their turn comes, so the write names the version the earlier writes left. An item that is gone by then
     * is left alone. A refused write is made once more after the window is read again.
     *
     * [repeats] says, once a write was refused, whether it may be made once more. [ended] is told once, when the turn
     * is over and before the window is read again, whether the write succeeded.
     *
     * The move or the delete [placing] the write makes is drawn at once when the item is one of the window, and the
     * drag that moved it ends; it goes back when the write does not happen. Any other write keeps the drag's preview
     * until the window read after it is shown.
     */
    internal fun queued(
        itemId: String,
        hostId: String?,
        placing: CalendarPlacing? = null,
        repeats: () -> Boolean = { true },
        ended: (Boolean) -> Unit = {},
        operation: suspend (CalendarEntry, CalendarEntry?) -> RepositoryResult<Unit>,
    ) {
        val drawn = writesShown.place(placing)
        update { it.movedTo(drawn) }
        viewModelScope.launch {
            writeLock.withLock {
                state.first { !it.busy }
                val entry = entryOf(itemId)
                val host = hostId?.let { entryOf(it) }
                if (entry == null || (hostId != null && host == null)) {
                    // Its move draws nothing on a window without the item.
                    writesShown.unplace(placing)
                    update { it.copy(drag = null) }
                    ended(false)
                    return@withLock
                }
                update { it.copy(busy = true, problem = false, problemFailure = null) }
                val first = guarded { operation(entry, host) }
                // Refused, most often because the item changed elsewhere since the window was read.
                val refused = first is RepositoryResult.Failure && first.kind == FailureKind.REJECTED
                val result = if (refused) again(itemId, hostId, first, repeats, operation) else first
                ended(result is RepositoryResult.Content)
                when (result) {
                    is RepositoryResult.Content -> {
                        writesShown.written(placing)
                        reload()
                    }
                    is RepositoryResult.Failure -> writeFailed(result.kind, placing)
                    null -> writeFailed(null, placing)
                }
                state.first { !it.busy }
            }
        }
    }

    /**
     * Reads the window again and makes the refused change once more to the item as it is now, when [repeats] allows it
     * and the items are still there; answers [first] otherwise.
     */
    private suspend fun again(
        itemId: String,
        hostId: String?,
        first: RepositoryResult<Unit>?,
        repeats: () -> Boolean,
        operation: suspend (CalendarEntry, CalendarEntry?) -> RepositoryResult<Unit>,
    ): RepositoryResult<Unit>? {
        reload()
        state.first { !it.busy }
        val fresh = entryOf(itemId)
        val freshHost = hostId?.let { entryOf(it) }
        val there = fresh != null && (hostId == null || freshHost != null)
        return if (fresh != null && there && repeats()) {
            update { it.copy(busy = true) }
            guarded { operation(fresh, freshHost) }
        } else {
            first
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

    internal fun preview(entry: CalendarEntry, schedule: CalendarSchedule, intoEventId: String?) {
        dragSchedule = schedule
        dragTarget = entry.id to intoEventId
        val last = schedule.endDate?.takeIf { it > schedule.date }
        val end = if (last != null) schedule.timeTo?.minutes else ScheduleEditing.visibleEnd(schedule)
        update {
            it.copy(
                selectedItemId = entry.id,
                drag = CalendarDrag(
                    itemId = entry.id,
                    date = schedule.date.toString(),
                    allDay = schedule.allDay,
                    startMinutes = schedule.timeFrom?.minutes,
                    endMinutes = end.takeIf { !schedule.allDay },
                    intoEventId = intoEventId,
                    committing = false,
                    endDate = last?.toString(),
                ),
            )
        }
    }

    /** A write failed: its move, when it showed one, goes back, and the problem is shown. */
    private fun writeFailed(kind: FailureKind?, placing: CalendarPlacing? = null) {
        val days = writesShown.unplace(placing)
        update {
            it.copy(
                days = days ?: it.days,
                busy = false,
                drag = null,
                sleepDrag = null,
                problem = true,
                problemFailure = kind,
            )
        }
    }
}

/** Where the calendar shows the item [itemId] now, the moves not read back yet included. */
internal fun CalendarGestureViewModel.scheduleShown(itemId: String): CalendarSchedule? =
    writesShown.scheduleOf(itemId) ?: entryOf(itemId)?.schedule

/** Gives [item] the [schedule] the person moved it to from [from], where it was shown to them. */
internal suspend fun CalendarGestureViewModel.move(
    item: CalendarEntry,
    schedule: CalendarSchedule,
    from: CalendarSchedule?,
): RepositoryResult<Unit> =
    edit.reschedule(item, schedule, movedFrom(item, from)).then { undo?.rescheduled(item, schedule) }

/**
 * [from], where [item] was shown when the person moved it, when it was read somewhere else since; `null` when it is still
 * there. A place it was only shown at, by a move that was not made, stands for the one before that move.
 */
private fun CalendarGestureViewModel.movedFrom(item: CalendarEntry, from: CalendarSchedule?): CalendarSchedule? =
    from?.takeIf { it != item.schedule }?.let { writesShown.before(item.id, it) }?.takeIf { it != item.schedule }

/** The state showing the [days] a move drawn ahead of the server left, which end its drag; itself without them. */
private fun CalendarState.movedTo(days: List<CalendarDayState>?): CalendarState =
    if (days == null) this else copy(drag = null, days = days)

/** A trace of a past day moves like the task it stands for. */
internal fun CalendarEntryKind.forMoving(): CalendarEntryKind =
    if (this == CalendarEntryKind.TRACE) CalendarEntryKind.TASK else this

/** Whether this task may be dropped into [event]: another event of its tenant, stored or a series occurrence. */
private fun CalendarEntry.canBePutInto(event: CalendarEntry): Boolean =
    kind == CalendarEntryKind.TASK && event.kind == CalendarEntryKind.EVENT && event.id != id && event.isEditable &&
        tenant == event.tenant

internal fun CalendarEntryKind.toItemKind(): CalendarItemKind = when (this) {
    CalendarEntryKind.EVENT -> CalendarItemKind.EVENT
    CalendarEntryKind.TASK -> CalendarItemKind.TASK
    CalendarEntryKind.BIRTHDAY -> CalendarItemKind.BIRTHDAY
    CalendarEntryKind.HOLIDAY -> CalendarItemKind.HOLIDAY
    CalendarEntryKind.SLEEP -> CalendarItemKind.SLEEP
    CalendarEntryKind.TRACE -> CalendarItemKind.TRACE
}
