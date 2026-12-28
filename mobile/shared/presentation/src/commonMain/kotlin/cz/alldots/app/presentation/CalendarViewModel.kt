package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.EditCalendarEntry
import cz.alldots.app.domain.EditSleepNight
import cz.alldots.app.domain.LoadCalendarWindow
import cz.alldots.app.domain.ScheduleEditing
import cz.alldots.app.domain.SyncAccountCalendars
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.isEditable
import cz.alldots.app.domain.isMovable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlinx.datetime.Instant

/**
 * The calendar: a year of months, a month of days or one day hour by hour, with the events and tasks of the
 * window around the selected day, and the gestures that move, resize, copy, finish and remove them. Which schedule
 * a gesture means is decided by the scheduling rules of the domain; this class only sequences them.
 *
 * Opening the calendar and each [CalendarAction.Navigation.Refresh] (the app coming back to the front) also ask for
 * the internet accounts' calendars to be synced ([syncAccounts]; the server coalesces requests close together). A
 * change the server reports ([dataChanges]) only reads the window again, so a sync that changes something does not ask
 * for the next one.
 *
 * Each moment of [clock] (the device's clock as each minute turns, [deviceMinutes]) moves the line of the present
 * time; without it the line stays at the time the server last answered. A space [lostSpaces] names leaves the
 * calendar with its entries, the one the clipboard holds among them.
 */
class CalendarViewModel internal constructor(
    initialDay: String,
    loadWindow: LoadCalendarWindow,
    changes: CalendarChanges,
    edit: EditCalendarEntry,
    private val syncAccounts: SyncAccountCalendars,
    dataChanges: Flow<Unit> = emptyFlow(),
    editSleep: EditSleepNight? = null,
    clock: Flow<Instant> = emptyFlow(),
    undo: CalendarUndo? = null,
    lostSpaces: Flow<String> = emptyFlow(),
) : CalendarNightViewModel(initialDay, loadWindow, changes, edit, editSleep, undo) {
    private var copied: CalendarEntry? = null

    init {
        reloadOnChanges(dataChanges) { if (idle) reload(restart = false) }
        start(clock) { idle }
        requestAccountSync(syncAccounts)
        viewModelScope.launch {
            lostSpaces.collect { spaceId ->
                if (copied?.tenant == Tenant.Space(spaceId)) {
                    copied = null
                    update { it.copy(clipboard = null) }
                }
                dropSpace(spaceId)
            }
        }
    }

    override fun onAction(action: CalendarAction) {
        if (isClosed) return
        when (action) {
            is CalendarAction.Navigation -> navigation(action)
            is CalendarAction.Gesture -> gesture(action)
            is CalendarAction.Edit -> editing(action)
            is CalendarAction.Open -> open(action)
        }
    }

    private fun navigation(action: CalendarAction.Navigation) {
        when (action) {
            CalendarAction.Navigation.Retry -> retry()
            CalendarAction.Navigation.Refresh -> {
                requestAccountSync(syncAccounts)
                if (idle) reload(restart = false)
            }
            is CalendarAction.Navigation.Show -> CalendarDay.parse(action.day)?.let { navigate(action.zoom, it) }
            is CalendarAction.Navigation.Page -> page(action.steps)
            CalendarAction.Navigation.GoToday ->
                CalendarDay.parse(state.value.today)?.let { navigate(state.value.zoomForToday(it), it) }
        }
    }

    /**
     * Nothing is dragged or written, so the window can be read again without losing what the person does. A change
     * made elsewhere that waits for its write is read once it ended, not in the middle of it.
     */
    private val idle: Boolean
        get() = state.value.drag == null && state.value.sleepDrag == null && !state.value.busy &&
            !writesShown.editing

    private fun gesture(action: CalendarAction.Gesture) {
        when (action) {
            is CalendarAction.Gesture.Tap -> tap(action.itemId)
            CalendarAction.Gesture.TapBackground -> tapBackground()
            is CalendarAction.Gesture.Select -> select(action.itemId)
            is CalendarAction.Gesture.ToggleDone -> toggleDone(action.itemId, action.inEventId)
            is CalendarAction.Gesture.SkipTask -> skipTask(action.itemId, action.inEventId)
            is CalendarAction.Gesture.PullFromEvent -> pullFromEvent(action)
            is CalendarAction.Gesture.MoveToEvent -> moveToEvent(action.itemId, action.eventId)
            is CalendarAction.Gesture.SleepDrag -> sleepDrag(action)
            is CalendarAction.Gesture.EndSleepDrag -> endSleepDrag(action.commit)
            is CalendarAction.Gesture.DragMove -> dragMove(action)
            is CalendarAction.Gesture.EdgeOrPointerDrag -> edgeOrPointerDrag(action)
            is CalendarAction.Gesture.EndDrag,
            is CalendarAction.Gesture.ApplyScope,
            CalendarAction.Gesture.CancelScope,
            -> endDrag(action)
            is CalendarAction.Gesture.MoveToDay -> moveToDay(action.itemId, action.day)
        }
    }

    /** A tap beside every item lets go of the held one, unless it is being dragged. */
    private fun tapBackground() {
        if (state.value.drag == null) deselect()
    }

    private fun editing(action: CalendarAction.Edit) {
        when (action) {
            is CalendarAction.Edit.Cut -> hold(action.itemId, CalendarClipboardMode.CUT)
            is CalendarAction.Edit.Copy -> hold(action.itemId, CalendarClipboardMode.COPIED)
            is CalendarAction.Edit.Duplicate -> duplicate(action.itemId)
            is CalendarAction.Edit.Paste -> paste(action.day) { entry, day -> pasteSchedule(entry, day, action) }
            is CalendarAction.Edit.PasteAt -> paste(action.day) { entry, day -> entry.carriedTo(day, action.rawStart) }
            is CalendarAction.Edit.CopyTo -> copyTo(action)
            is CalendarAction.Edit.Delete -> delete(action.itemId)
            is CalendarAction.Edit.DeleteFollowing -> deleteFollowing(action.itemId)
            CalendarAction.Edit.DismissProblem -> update { it.copy(problem = false, problemFailure = null) }
        }
    }

    private fun open(action: CalendarAction.Open) {
        val effect = when (action) {
            CalendarAction.Open.Calendars -> CalendarEffect.OpenCalendars
            CalendarAction.Open.Invitations -> CalendarEffect.OpenInvitations
            is CalendarAction.Open.NewItem -> CalendarEffect.OpenNewItem(action.day, action.startMinutes)
            is CalendarAction.Open.Sleep -> CalendarEffect.OpenSleep(action.night)
            is CalendarAction.Open.Agenda -> CalendarEffect.OpenAgenda(action.day)
        }
        emit(effect)
    }

    private fun moveToDay(itemId: String, day: String) {
        val entry = entryOf(itemId)
        val target = CalendarDay.parse(day)
        if (entry != null && target != null && entry.isMovable) {
            val schedule = ScheduleEditing.toDay(entry.schedule, target)
            if (schedule != entry.schedule) {
                val from = scheduleShown(entry.id)
                queued(entry.id, null, CalendarPlacing(entry.id, schedule, following = false, from)) { current, _ ->
                    move(current, schedule, from)
                }
            }
        }
        update { it.copy(selectedItemId = null) }
    }

    private fun hold(itemId: String, mode: CalendarClipboardMode) {
        val entry = entryOf(itemId)
        val holds = if (mode == CalendarClipboardMode.CUT) entry?.isMovable else entry?.isEditable
        if (entry != null && holds == true) {
            copied = entry
            update { it.copy(clipboard = CalendarClipboard(mode, entry.title), selectedItemId = null) }
        }
    }

    private fun duplicate(itemId: String) {
        val entry = entryOf(itemId)
        update { it.copy(selectedItemId = null) }
        if (entry != null) write { edit.duplicate(entry, entry.schedule).then { undo?.duplicated(entry, it) } }
    }

    private fun paste(onDay: String, scheduleOn: (CalendarEntry, CalendarDay) -> CalendarSchedule) {
        val entry = copied
        val mode = state.value.clipboard?.mode
        val day = CalendarDay.parse(onDay)
        if (entry == null || mode == null || day == null) return
        val schedule = scheduleOn(entry, day)
        when (mode) {
            CalendarClipboardMode.COPIED -> write {
                edit.duplicate(entry, schedule).then { undo?.duplicated(entry, it) }
            }
            CalendarClipboardMode.CUT -> {
                // The item as the window shows it now: it may have changed since it was cut.
                if (entryOf(entry.id) != null) {
                    val from = scheduleShown(entry.id)
                    queued(entry.id, null, CalendarPlacing(entry.id, schedule, following = false, from)) { current, _ ->
                        move(current, schedule, from)
                    }
                } else {
                    write { edit.reschedule(entry, schedule).then { undo?.rescheduled(entry, schedule) } }
                }
                copied = null
                update { it.copy(clipboard = null) }
            }
        }
    }

    /**
     * Deletes at once and closes the item's menu; an item the person cannot edit stays. The item is gone from the
     * window before the server answers, and comes back with the problem shown when the delete does not happen.
     */
    private fun delete(itemId: String) {
        val entry = entryOf(itemId)
        update { it.copy(selectedItemId = null) }
        if (entry != null && entry.isMovable) {
            queued(entry.id, null, CalendarPlacing(entry.id, schedule = null, following = false)) { current, _ ->
                edit.delete(current).then { undo?.deleted(current) }
            }
        }
    }
}

/** Where a pasted copy lands: at the place that was held, in the all-day row or at a time of the day. */
private fun pasteSchedule(
    entry: CalendarEntry,
    day: CalendarDay,
    action: CalendarAction.Edit.Paste
): CalendarSchedule = when {
    action.allDay && entry.schedule.allDay -> ScheduleEditing.toDay(entry.schedule, day)
    action.allDay -> ScheduleEditing.toAllDay(entry.schedule, day)
    else -> ScheduleEditing.moveTo(entry.kind, entry.schedule, day, action.rawStart)
}

/**
 * Today shows the year or the month that holds today; when that is already shown, it goes one level deeper: from
 * today's year to its month, from today's month to the day. A day stays a day.
 */
private fun CalendarState.zoomForToday(today: CalendarDay): CalendarZoom {
    val shown = CalendarDay.parse(selectedDay)
    val sameYear = shown?.year == today.year
    return when (zoom) {
        CalendarZoom.YEAR -> if (sameYear) CalendarZoom.MONTH else CalendarZoom.YEAR
        CalendarZoom.MONTH -> if (sameYear && shown?.month == today.month) CalendarZoom.DAY else CalendarZoom.MONTH
        CalendarZoom.DAY -> CalendarZoom.DAY
    }
}
