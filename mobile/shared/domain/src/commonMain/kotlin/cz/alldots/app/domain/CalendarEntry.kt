package cz.alldots.app.domain

import cz.alldots.app.core.EventLock

/** What a calendar entry is: a stored event or task, or an entry the server derives and does not store. */
enum class CalendarEntryKind { EVENT, TASK, BIRTHDAY, HOLIDAY, SLEEP, TRACE }

/** What happened to a task in relation to one event it sits in (`GET /api/events/:id/tasks`). */
enum class EventTaskState { OPEN, MISSED, DONE, DONE_ELSEWHERE, MOVED }

/** A task that sits in an event, with its state there; [note] is the day or event name a state refers to. */
data class EventTaskEntry(
    val id: String,
    val title: String,
    val state: EventTaskState,
    val note: String?,
    /** The person decided not to do the task: its [state] reads as for a done task, drawn with a cross. */
    val skipped: Boolean = false,
)

/** How the chain of a carried-over task ended on the day of a trace. */
enum class TraceOutcome { CARRIED, DONE, WONT_DO_ON, MOVED_TO_EVENT, MISSED }

/**
 * A night of sleep derived by the server (`kind` sleep): the evening it starts on, the times and whether they were
 * changed for this night alone. [prepReminderAt] is an ISO instant with the tenant zone's offset, or `null`.
 * [planBed] and [planWake] are the plan's own times the night departs from when [changed] (`null` without a plan),
 * [goalMinutes] the sleep goal of the settings (`null` when unknown).
 */
data class SleepNightEntry(
    val night: CalendarDay,
    val bedTime: ClockTime,
    val wakeTime: ClockTime,
    val alarm: Boolean,
    val changed: Boolean,
    val prepReminderAt: String?,
    val planBed: ClockTime? = null,
    val planWake: ClockTime? = null,
    val goalMinutes: Int? = null,
)

/**
 * One entry of the calendar timeline. [date] is the first day, [endDate] the stored last day of an event.
 * [timeFrom] and [timeTo] are what is stored, [effectiveTo] the end the server decides by the time rules (the start
 * for a task without an end); all are `null` for an all-day entry. For a derived entry only the fields its kind
 * uses are set, and it has no [version], the token a write of the stored item sends as `ifVersion`.
 * [tenant] is the tenant the entry belongs to ([memberReadOnly] when the member only reads that space).
 * [alertMinutes] and [travelMinutes] say how long before its start an event reminds of itself (`null` for no alert),
 * [notifications] whether a task reminds of itself at its time, and [alarm] whether that reminder rings as a system
 * alarm.
 */
data class CalendarEntry(
    val id: String,
    val kind: CalendarEntryKind,
    val title: String,
    val calendarId: String?,
    val date: CalendarDay,
    val endDate: CalendarDay?,
    val timeFrom: ClockTime?,
    val timeTo: ClockTime?,
    val effectiveTo: ClockTime?,
    val allDay: Boolean,
    val status: String?,
    val place: String?,
    val readOnly: Boolean,
    val version: String?,
    val seriesId: String? = null,
    val occurrenceDate: CalendarDay? = null,
    val tentative: Boolean = false,
    val tasks: List<EventTaskEntry> = emptyList(),
    val hostEventTitle: String? = null,
    val carriedFrom: CalendarDay? = null,
    val trace: TraceOutcome? = null,
    val traceNote: String? = null,
    val sourceTaskId: String? = null,
    val sleep: SleepNightEntry? = null,
    val alertMinutes: Int? = null,
    val travelMinutes: Int? = null,
    val notifications: Boolean = false,
    val alarm: Boolean = false,
    /** The colour (`#RRGGBB`) of the project an event or a task belongs to; `null` without a project or a colour. */
    val projectColor: String? = null,
    /** The tenant the entry is stored in; every write and every key of the entry names it. */
    val tenant: Tenant = Tenant.Personal,
    /** The member can only read the space the entry is in: it cannot be moved, resized or edited. */
    val memberReadOnly: Boolean = false,
    /**
     * The schedule the entry's space holds, on the space's clock, when [schedule] is on another one. A write that keeps
     * the schedule sends this one, because [schedule] can be cut at the end of a day.
     */
    val spaceSchedule: CalendarSchedule? = null,
    /** The id of the project an event or a task belongs to. */
    val projectId: String? = null,
    /** Why the calendar of an event of a space keeps this person from moving or removing it; `null` when it does not. */
    val calendarLock: EventLock? = null,
) {

    /** Whether a task is done. */
    val isDone: Boolean get() = status == STATUS_DONE

    /** Whether the person decided not to do a task (`wontDo`). */
    val isSkipped: Boolean get() = status == STATUS_WONT_DO

    /** Whether a task was left undone on its day (the nightly job marks it). */
    val isMissed: Boolean get() = status == STATUS_MISSED

    /** The stored schedule, what a move or a resize changes. */
    val schedule: CalendarSchedule get() = CalendarSchedule(date, endDate, timeFrom, timeTo)

    /** Whether this is a series occurrence that is not a stored row yet. */
    val isVirtualOccurrence: Boolean get() = seriesId != null && readOnly

    /** Whether this is one occurrence of a repeating event, which a change can be made to alone or with the later ones. */
    val isRepeatingEvent: Boolean get() = kind == CalendarEntryKind.EVENT && seriesId != null && occurrenceDate != null

    companion object {
        const val STATUS_DONE: String = "done"
        const val STATUS_WONT_DO: String = "wontDo"
        const val STATUS_MISSED: String = "missed"
        const val STATUS_OPEN: String = "notDone"
    }
}

/** A date, an optional last day and an optional start and end: the four values an event or a task stores. */
data class CalendarSchedule(
    val date: CalendarDay,
    val endDate: CalendarDay?,
    val timeFrom: ClockTime?,
    val timeTo: ClockTime?,
) {
    val allDay: Boolean get() = timeFrom == null
}

/** The timeline the server returned for a range: [today] and [nowMinutes] are read in the tenant zone. */
data class CalendarTimeline(
    val timezone: String,
    val today: CalendarDay,
    val nowMinutes: Int,
    val from: CalendarDay,
    val to: CalendarDay,
    val entries: List<CalendarEntry>,
)
