package cz.alldots.app.domain

/**
 * The rules of the Podrobnosti sheet for when a task or an event happens (Principles, "Čas a termíny"): no date means
 * no time, no start time means all day, no end means a short item at its start, the length follows from start and end,
 * a new start moves the end by the same length, and an end is never before its start.
 */
object ScheduleRules {
    private const val MINUTES_PER_HOUR = 60
    private const val MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR
    private const val LAST_MINUTE = 23 * MINUTES_PER_HOUR + 55
    internal const val MINIMUM_LENGTH = 5
    private const val DEFAULT_LENGTH = 30
    private const val DEFAULT_START = 9 * MINUTES_PER_HOUR
    private const val EVENT_DEFAULT_LENGTH = 60
    private val TIME = Regex("""^(\d{1,2}):(\d{2})$""")

    /** Minutes since midnight of `H:mm` or `HH:mm`, or `null` for anything else. */
    fun minutes(time: String?): Int? = TIME.matchEntire(time.orEmpty())?.destructured?.let { (hours, minutes) ->
        hours.toInt() * MINUTES_PER_HOUR + minutes.toInt()
    }

    /** `HH:mm` of [minutes], kept inside the day (the last pickable minute is 23:55). */
    fun time(minutes: Int): String {
        val clamped = minutes.coerceIn(0, LAST_MINUTE)
        val hours = (clamped / MINUTES_PER_HOUR).toString().padStart(2, '0')
        return "$hours:${(clamped % MINUTES_PER_HOUR).toString().padStart(2, '0')}"
    }

    /** [schedule] with an end at [minutes] for an item starting at [start], unless a single-day end is not after it. */
    private fun withEnd(schedule: Schedule, start: Int, minutes: Int): Schedule {
        val spansDays = schedule.date != null && schedule.endDate.orEmpty() > schedule.date
        val notAfterStart = minutes.coerceAtMost(LAST_MINUTE) <= start
        return if (!spansDays && notAfterStart) schedule else schedule.copy(timeTo = time(minutes))
    }

    /** How long the item lasts, over all its days, or `null` without both a start and an end. */
    fun lengthMinutes(schedule: Schedule): Int? =
        schedule.clockDistance?.let { it + schedule.daysSpanned * MINUTES_PER_DAY }

    /**
     * A new [date]. `null` removes the date and with it every time (a task only; an event keeps its day). A new
     * start day leaves an earlier end day behind it, so the end day goes.
     */
    fun withDate(schedule: Schedule, date: String?): Schedule {
        if (date == null) return Schedule(null, null, null)
        val endDate = schedule.endDate?.takeIf { it >= date }
        return schedule.copy(date = date, endDate = endDate)
    }

    /** A new start time; `null` removes the start and the end, which makes the item last all day. */
    fun withTimeFrom(schedule: Schedule, from: String?): Schedule {
        val start = minutes(from) ?: return schedule.copy(timeFrom = null, timeTo = null)
        // The end keeps its day, so only its time moves.
        val length = schedule.clockDistance
        val moved = schedule.copy(timeFrom = time(start), timeTo = null)
        return if (length == null) moved else withEnd(moved, start, start + length)
    }

    /**
     * A new end time, at least five minutes after the start as far as the last pickable minute allows; `null` removes
     * it. Without a start, or when no end after the start can be picked, nothing changes.
     */
    fun withTimeTo(schedule: Schedule, to: String?): Schedule {
        val start = minutes(schedule.timeFrom)
        val end = minutes(to)
        return when {
            start == null -> schedule
            end == null -> schedule.copy(timeTo = null)
            else -> withEnd(schedule, start, maxOf(start + MINIMUM_LENGTH, end))
        }
    }

    /** The end the end switch turns on: half an hour after the start. Without a start nothing changes. */
    fun withDefaultEnd(schedule: Schedule): Schedule {
        val start = minutes(schedule.timeFrom) ?: return schedule
        return withEnd(schedule, start, start + DEFAULT_LENGTH)
    }

    /** The start the time switch turns on: 9:00. */
    fun withDefaultStart(schedule: Schedule): Schedule =
        if (schedule.date == null) schedule else schedule.copy(timeFrom = time(DEFAULT_START), timeTo = null)

    /** An event runs all day, or from 9:00 for an hour. */
    fun withAllDay(schedule: Schedule, allDay: Boolean): Schedule =
        if (allDay) {
            schedule.copy(timeFrom = null, timeTo = null)
        } else {
            schedule.copy(timeFrom = time(DEFAULT_START), timeTo = time(DEFAULT_START + EVENT_DEFAULT_LENGTH))
        }
}

/** From the start to the end on the clock alone, which is negative for an end earlier in the day than the start. */
private val Schedule.clockDistance: Int?
    get() {
        val from = ScheduleRules.minutes(timeFrom)
        val to = ScheduleRules.minutes(timeTo)
        return if (from == null || to == null) null else to - from
    }

/** How many days after its first day it ends. */
private val Schedule.daysSpanned: Int
    get() {
        val first = date?.let(CalendarDay::parse)
        val last = endDate?.let(CalendarDay::parse)
        return if (first == null || last == null || last < first) 0 else (last.epochDay - first.epochDay).toInt()
    }
