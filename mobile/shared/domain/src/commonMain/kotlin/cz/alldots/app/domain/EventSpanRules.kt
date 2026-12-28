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

    /**
     * A new day [date] from a sheet that shows no end day. An event of one night, which runs past midnight and lasts less
     * than a day, takes its end along; any other keeps it as [ScheduleRules.withDate] says.
     */
    fun withDayAlone(schedule: Schedule, date: String): Schedule =
        if (schedule.lastsOneNight) withStart(schedule, date, null) else ScheduleRules.withDate(schedule, date)

    /** A new start time from a sheet that shows no end day; the end of an event of one night moves with it over midnight. */
    fun withStartAlone(schedule: Schedule, from: String): Schedule {
        val day = schedule.date?.takeIf { schedule.lastsOneNight }
        return if (day == null) ScheduleRules.withTimeFrom(schedule, from) else withStart(schedule, day, from)
    }

    /** A new end time from a sheet that shows no end day: for an event of one night the first such time after its start. */
    fun withEndAlone(schedule: Schedule, to: String): Schedule =
        if (schedule.lastsOneNight) withEndTime(schedule, to) else ScheduleRules.withTimeTo(schedule, to)

    private val Schedule.lastsOneNight: Boolean
        get() = daysLong() > 0 && ScheduleRules.lengthMinutes(this)?.let { it < DAY } == true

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
