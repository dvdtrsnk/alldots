package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarItemEditStep
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.LoadCalendarWindow
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.datetime.Instant

/** Used when the host passes a day that is not `YYYY-MM-DD`; the first answer of the server then names today. */
private val FALLBACK_DAY = CalendarDay(2000, 1, 1)

private const val MONTHS_IN_YEAR = 12

internal fun initialCalendarState(initialDay: String): CalendarState {
    val day = CalendarDay.parse(initialDay) ?: FALLBACK_DAY
    return CalendarState(
        phase = CalendarPhase.LOADING,
        failure = null,
        zoom = CalendarZoom.DAY,
        selectedDay = day.toString(),
        today = day.toString(),
        nowMinutes = 0,
        timezone = "",
        days = emptyList(),
        monthGrid = monthGridOf(day),
        months = monthsOf(day.year),
        pendingInvitations = 0,
        selectedItemId = null,
        drag = null,
        sleepDrag = null,
        clipboard = null,
        busy = false,
        problem = false,
        problemFailure = null,
    )
}

/**
 * Loads the window of the calendar around the selected day and keeps it up to date: the window covers the six weeks
 * of the selected month with a week on each side, so a day or a month is shown without a request, and a new one is
 * loaded when the month changes or when another screen changed the calendar data. A load supersedes the one before
 * it, and the content stays while a later load runs. A change reported while the same window is being read does not
 * start the read over: that read is shown, and the window is read once more after it, so changes that keep coming
 * cannot hold back what the calendar shows.
 *
 * A move written from the calendar is shown at once ([writesShown]) and stays shown, over every read of the window,
 * until a read made after its write answered shows it as the server holds it. An entry created elsewhere
 * ([CalendarChanges.created]) is shown at once too, until a read made after its creation is shown, and so is a change
 * made to an item elsewhere ([CalendarChanges.edits]), until a read made after its write ended is shown; one that is
 * not written goes back at once.
 *
 * Once the server has named today, an answer that names another day means the date changed while the calendar stayed
 * open (the app came back to the front on a later day): the day view then shows the new today, whatever day it showed;
 * a month or a year stays where it is.
 *
 * Between answers, the time of the present moves with the device's clock (see [start]).
 */
@Suppress("TooManyFunctions") // The one owner of the window: each way it changes is a function.
abstract class CalendarWindowViewModel internal constructor(
    initialDay: String,
    private val loadWindow: LoadCalendarWindow,
    private val changes: CalendarChanges,
) : ScreenViewModel<CalendarState, CalendarAction, CalendarEffect>(initialCalendarState(initialDay)) {
    private var loadJob: Job? = null
    private var loadedMonth: Pair<Int, Int>? = null
    private var seenRevision = changes.revision.value
    private var entries: Map<String, CalendarEntry> = emptyMap()
    private var hosted: Map<String, CalendarEntry> = emptyMap()

    /** Today as the server last named it; `null` until its first answer, the host's day standing in before then. */
    private var serverToday: CalendarDay? = null

    /** The writes of this calendar shown before the read of the window after them. */
    internal val writesShown = CalendarWritesShown()

    /** The window of the read under way, and whether a change reported meanwhile asks for one more read after it. */
    private var reading: Pair<CalendarDay, CalendarDay>? = null
    private var readingRevision = -1
    private var readAgain = false

    /**
     * Reads the window and follows the changes. Each moment of [clock] on today as the server last named it, read in
     * the server's zone, becomes [CalendarState.nowMinutes], so the line of the present time moves while the calendar
     * stays open. Once the date there is past that today, the window is read again when [canRead] (nothing is dragged
     * or written), as for a change reported elsewhere ([reload] without restart), and its answer names the new today.
     * A device clock still on an earlier day than the server's, a moment before the server first answered, and a zone
     * this device does not know leave the server's time shown.
     */
    internal fun start(clock: Flow<Instant>, canRead: () -> Boolean) {
        load(showLoading = true)
        viewModelScope.launch {
            clock.collect { at ->
                when (val reading = readClock(at, state.value.timezone, serverToday)) {
                    is ClockReading.Today -> update { it.copy(nowMinutes = reading.minutes) }
                    ClockReading.LaterDay -> if (canRead()) reload(restart = false)
                    ClockReading.EarlierDay, null -> Unit
                }
            }
        }
        viewModelScope.launch {
            changes.created.collect { entry ->
                writesShown.created(entry)?.let { days -> update { it.copy(days = days) } }
            }
        }
        viewModelScope.launch {
            changes.edits.collect { step ->
                writesShown.edited(step)?.let { days -> update { it.copy(days = days) } }
                // A write of this calendar under way reads the window once it is done, and a drag is not cut short.
                val idle = !state.value.busy && state.value.drag == null && state.value.sleepDrag == null
                if (step is CalendarItemEditStep.Ended && idle) reload()
            }
        }
        viewModelScope.launch {
            changes.revision.collect { revision ->
                if (revision != seenRevision) {
                    seenRevision = revision
                    // A read that began after this change, as the one a write here starts, shows it already.
                    if (!(loadJob?.isActive == true && readingRevision >= revision)) reload(restart = false)
                }
            }
        }
    }

    /**
     * The person is no member of [spaceId] any more: its entries leave the screen at once, and the window is read
     * again without them.
     */
    internal fun dropSpace(spaceId: String) {
        val owner = Tenant.Space(spaceId)
        entries = entries.filterValues { it.tenant != owner }
        hosted = hosted.filterValues { it.tenant != owner }
        writesShown.forget(owner)
        update { current ->
            current.copy(
                days = current.days.map { day -> day.copy(items = day.items.filterNot { it.spaceId == spaceId }) },
                selectedItemId = current.selectedItemId?.takeIf { it in entries },
                drag = current.drag?.takeIf { it.itemId in entries },
                unavailableSpaces = emptyList(),
            )
        }
        reload()
    }

    /** The ticks and skips of a space's tasks that the window does not show yet. */
    internal val answered = AnsweredWrites()

    /** The entry with [id]: one of the window, or a task that is listed inside one of its events. */
    internal fun entryOf(id: String): CalendarEntry? = entries[id] ?: hosted[id]

    /** The events of the window the task [taskId] sits in. */
    internal fun hostsOf(taskId: String): List<CalendarEntry> =
        entries.values.filter { entry -> entry.tasks.any { it.id == taskId } }

    /**
     * Reads the window again. With [restart], as after a write of this calendar, which the read must show, a read
     * under way is started over; without it, for a change reported elsewhere, a read of the same window under way is
     * shown and the window is read once more after it.
     */
    internal fun reload(restart: Boolean = true) {
        val day = CalendarDay.parse(state.value.selectedDay) ?: FALLBACK_DAY
        if (!restart && loadJob?.isActive == true && reading == day.calendarWindow()) {
            readAgain = true
        } else {
            load(showLoading = false)
        }
    }

    internal fun retry() = load(showLoading = true)

    /** Shows [zoom] around [day]; a day in another month than the loaded one loads that month's window. */
    internal fun navigate(zoom: CalendarZoom, day: CalendarDay) {
        update {
            it.copy(
                zoom = zoom,
                selectedDay = day.toString(),
                monthGrid = monthGridOf(day),
                months = monthsOf(day.year),
                selectedItemId = null,
            )
        }
        if (loadedMonth != day.year to day.month) load(showLoading = false)
    }

    internal fun page(steps: Int) {
        val current = CalendarDay.parse(state.value.selectedDay) ?: return
        val next = when (state.value.zoom) {
            CalendarZoom.DAY -> current.plusDays(steps)
            CalendarZoom.MONTH -> current.plusMonths(steps)
            CalendarZoom.YEAR -> current.plusMonths(steps * MONTHS_IN_YEAR)
        }
        navigate(state.value.zoom, next)
    }

    private fun load(showLoading: Boolean) {
        loadJob?.cancel()
        readAgain = false
        val day = CalendarDay.parse(state.value.selectedDay) ?: FALLBACK_DAY
        val (from, to) = day.calendarWindow()
        val number = writesShown.nextRead()
        val revision = changes.revision.value
        reading = from to to
        readingRevision = revision
        if (showLoading) update { it.copy(phase = CalendarPhase.LOADING, failure = null) }
        loadJob = viewModelScope.launch {
            val result = guarded { loadWindow(from, to) }
            ensureActive()
            reading = null
            when (result) {
                is RepositoryResult.Content -> show(result.value, Read(day, from, to, number))
                is RepositoryResult.Failure -> failed(result.kind)
                null -> failed(null)
            }
            if (readAgain) load(showLoading = false)
        }
    }

    private fun show(window: CalendarWindow, read: Read) {
        val (day, from, to) = read
        val timeline = window.timeline
        entries = timeline.entries.associateBy { it.id }
        hosted = hostedTasks(timeline.entries).filterKeys { it !in entries }
        loadedMonth = day.year to day.month
        val days = writesShown.shown(window, from, to, read.number)
        update {
            it.copy(
                phase = CalendarPhase.CONTENT,
                failure = null,
                today = timeline.today.toString(),
                nowMinutes = timeline.nowMinutes,
                timezone = timeline.timezone,
                days = days,
                pendingInvitations = window.pendingInvitations,
                unavailableSpaces = window.unavailableSpaces,
                selectedItemId = it.selectedItemId?.takeIf { id -> id in entries },
                drag = null,
                sleepDrag = null,
                busy = false,
                askingScope = null,
            )
        }
        answered.windowShown()
        val dayChanged = serverToday != null && serverToday != timeline.today
        serverToday = timeline.today
        if (dayChanged && state.value.zoom == CalendarZoom.DAY) navigate(CalendarZoom.DAY, timeline.today)
    }

    private fun failed(kind: FailureKind?) {
        update {
            if (it.days.isEmpty()) {
                it.copy(phase = CalendarPhase.ERROR, failure = kind, busy = false, drag = null, sleepDrag = null)
            } else {
                it.copy(problem = true, problemFailure = kind, busy = false, drag = null, sleepDrag = null)
            }
        }
    }

    /** A read of the window: the day it was made for, the days it covers and its number. */
    private data class Read(
        val day: CalendarDay,
        val from: CalendarDay,
        val to: CalendarDay,
        val number: Int,
    )
}
