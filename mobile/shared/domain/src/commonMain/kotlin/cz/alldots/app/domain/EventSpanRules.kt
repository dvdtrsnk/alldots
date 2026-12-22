package cz.alldots.app.domain

/**
 * The rules of an event edited with its first and last day, where an event may run past midnight and over several days.
 * An end typed at an earlier time of day than the start is on the following day, a new day or start keeps the length,
 * and midnight ends the day before it (`24:00`). A value that is not a day or a time changes nothing.
 */
object EventSpanRules {
    private const val DAY = ClockTime.DAY_MINUTES
    private const val DEFAULT_LENGTH = 60

    /** From the start to the end over all the days, or `null` without both times. */
    fun lengthMinutes(schedule: Schedule): Int? {
        val from = schedule.timeFrom?.let(ClockTime::parse)
        val to = schedule.timeTo?.let(ClockTime::parse)
        return if (from == null || to == null) null else days(schedule) * DAY + to.minutes - from.minutes
    }

    /** The event moved to [date] with its last day as far away as it was. */
    fun withDay(schedule: Schedule, date: String): Schedule {
        val day = CalendarDay.parse(date) ?: return schedule
        val days = days(schedule)
        return schedule.copy(date = date, endDate = day.plusDays(days).toString().takeIf { days > 0 })
    }

    /**
     * The event with [date] as its last day; `null` and its first day make it end on the day it starts. An end that
     * would then not be after the start is an hour after it, or at midnight.
     */
    fun withLastDay(schedule: Schedule, date: String?): Schedule {
        val first = schedule.date
        if (first == null || date != null && (CalendarDay.parse(date) == null || date < first)) return schedule
        val moved = schedule.copy(endDate = date?.takeIf { it > first })
        val start = schedule.timeFrom?.let(ClockTime::parse)?.minutes
        val length = lengthMinutes(moved)
        return when {
            start == null || length != null && length > 0 -> moved
            else -> moved.copy(timeTo = ClockTime(minOf(start + DEFAULT_LENGTH, DAY)).toString())
        }
    }

    /** The event starting at [from] on its first day, as long as it was. */
    fun withStart(schedule: Schedule, from: String): Schedule {
        val start = ClockTime.parse(from)?.takeUnless { it.isEndOfDay } ?: return schedule
        val moved = schedule.copy(timeFrom = start.toString())
        return lengthMinutes(schedule)?.let { ending(moved, start.minutes + it) } ?: moved
    }

    /**
     * The event ending at the time of day [to]: the first one after the start, or, for an event of a day or longer, on
     * the last day it has. The time it starts at is no end.
     */
    fun withEnd(schedule: Schedule, to: String): Schedule {
        val start = schedule.timeFrom?.let(ClockTime::parse)?.minutes
        val end = ClockTime.parse(to)?.minutes
        if (start == null || end == null || end == start) return schedule
        val isLong = (lengthMinutes(schedule) ?: 0) >= DAY
        val days = if (isLong) days(schedule) else if (end > start) 0 else 1
        return ending(schedule, days * DAY + end)
    }

    /** [schedule] ending [minutes] after the midnight its first day starts with. */
    private fun ending(schedule: Schedule, minutes: Int): Schedule {
        val first = schedule.date?.let(CalendarDay::parse) ?: return schedule
        val days = (minutes - 1) / DAY
        return schedule.copy(
            endDate = first.plusDays(days).toString().takeIf { days > 0 },
            timeTo = ClockTime(minutes - days * DAY).toString(),
        )
    }

    private fun days(schedule: Schedule): Int {
        val first = schedule.date?.let(CalendarDay::parse)
        val last = schedule.endDate?.let(CalendarDay::parse)
        return if (first == null || last == null) 0 else (last.epochDay - first.epochDay).toInt().coerceAtLeast(0)
    }
}
