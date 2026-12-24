package cz.alldots.app.domain

/**
 * The start and the end of an event each set as a day and a time, where the event may run past midnight and over days.
 * The other rules of a schedule are those of [ScheduleRules].
 */
object EventSpanRules {
    private const val DAY = ClockTime.DAY_MINUTES

    /**
     * A new start on [date], at [from] unless it is `null`, that moves the end as far, so the event lasts as long. A
     * [date] that is no day changes nothing.
     */
    fun withStart(schedule: Schedule, date: String, from: String?): Schedule {
        val day = CalendarDay.parse(date) ?: return schedule
        val days = schedule.daysLong()
        val before = ScheduleRules.minutes(schedule.timeFrom)
        val start = ScheduleRules.minutes(from) ?: before
        val end = ScheduleRules.minutes(schedule.timeTo)
        val moved = schedule.copy(date = date, timeFrom = start?.let(ScheduleRules::time))
        return if (start == null || before == null || end == null) {
            moved.copy(endDate = day.plusDays(days).toString().takeIf { days > 0 })
        } else {
            moved.endingAt(day, days * DAY + end + start - before)
        }
    }

    /**
     * A new end on [date], at [to] unless it is `null`. An end that is not after the start comes right after it; an
     * event that lasts all day ends no earlier than its first day.
     */
    fun withEnd(schedule: Schedule, date: String, to: String?): Schedule {
        val first = schedule.date?.let(CalendarDay::parse)
        val last = CalendarDay.parse(date)
        val start = ScheduleRules.minutes(schedule.timeFrom)
        val end = ScheduleRules.minutes(to ?: schedule.timeTo)
        return when {
            first == null || last == null -> schedule
            start == null || end == null -> schedule.copy(endDate = date.takeIf { last > first })
            else -> {
                val length = (last.epochDay - first.epochDay).toInt() * DAY + end
                schedule.endingAt(first, maxOf(length, start + ScheduleRules.MINIMUM_LENGTH))
            }
        }
    }

    /**
     * Ends the event at the time of day [to] without naming a day: the first such time after the start, so one before
     * it is on the next day, or, for an event of a day or longer, on the last day it has. The time it starts at is no
     * end.
     */
    fun withEndTime(schedule: Schedule, to: String): Schedule {
        val first = schedule.date?.let(CalendarDay::parse)
        val start = ScheduleRules.minutes(schedule.timeFrom)
        val end = ScheduleRules.minutes(to)
        return if (first == null || start == null || end == null) {
            schedule
        } else {
            val days = schedule.daysLong()
            val length = days * DAY + (ScheduleRules.minutes(schedule.timeTo) ?: start) - start
            when {
                end == start -> schedule
                length >= DAY -> schedule.endingAt(first, days * DAY + end)
                else -> schedule.endingAt(first, if (end > start) end else DAY + end)
            }
        }
    }

    /** This schedule, which starts on [first], ending [end] minutes after the midnight that begins [first]. */
    private fun Schedule.endingAt(first: CalendarDay, end: Int): Schedule {
        val days = (end - 1).floorDiv(DAY)
        return copy(
            endDate = first.plusDays(days).toString().takeIf { days > 0 },
            timeTo = ClockTime(end - days * DAY).toString(),
        )
    }

    private fun Schedule.daysLong(): Int {
        val first = date?.let(CalendarDay::parse)
        val last = endDate?.let(CalendarDay::parse)
        return if (first != null && last != null) (last.epochDay - first.epochDay).toInt() else 0
    }
}
