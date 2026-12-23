package cz.alldots.app.domain

/** The edge of an item that [PointerScheduling.stretch] drags. */
enum class ScheduleEdge { START, END }

/**
 * What dragging an item with a pointer means, where an event may run past midnight and over days: steps, the shortest
 * item and what an item without times becomes are those of [ScheduleEditing].
 */
object PointerScheduling {
    private const val DAY_MINUTES = ClockTime.DAY_MINUTES
    private const val STEP_MINUTES = ScheduleEditing.STEP_MINUTES

    /**
     * Moves an item so that it starts at [rawStart] (snapped) of [day] and lasts as long as it did. An event may end
     * past midnight; a task ends on its day and an item without times gets them ([ScheduleEditing.moveTo]). Without a
     * [rawStart] the item keeps its times and its length in days ([ScheduleEditing.toDay]).
     */
    fun startAt(
        kind: CalendarEntryKind,
        schedule: CalendarSchedule,
        day: CalendarDay,
        rawStart: Int?,
    ): CalendarSchedule {
        val from = schedule.timeFrom
        val to = schedule.timeTo
        return when {
            rawStart == null -> ScheduleEditing.toDay(schedule, day)
            kind != CalendarEntryKind.EVENT || from == null || to == null ->
                ScheduleEditing.moveTo(kind, schedule, day, rawStart)
            else -> {
                val length = schedule.daysLong() * DAY_MINUTES + to.minutes - from.minutes
                val start = ScheduleEditing.snap(rawStart).coerceAtMost(DAY_MINUTES - STEP_MINUTES)
                between(day, start, start + length)
            }
        }
    }

    /**
     * Drags [edge] of an item to [rawMinutes] (snapped) of [day]: an event stretches over midnight and over days, and
     * without [rawMinutes], or when it lasts all day, by whole days. The end stays behind the start: a step behind it
     * when a time is dragged. A task stays on its day, so without a
     * time to drag its edge to, or an end to drag, it stays as it is.
     */
    fun stretch(
        kind: CalendarEntryKind,
        schedule: CalendarSchedule,
        edge: ScheduleEdge,
        day: CalendarDay,
        rawMinutes: Int?,
    ): CalendarSchedule {
        val end = ScheduleEditing.visibleEnd(schedule)
        return when {
            rawMinutes == null || end == null ->
                if (kind == CalendarEntryKind.EVENT) stretchDays(schedule, edge, day) else schedule
            kind == CalendarEntryKind.EVENT -> {
                val moved = (day.epochDay - schedule.date.epochDay).toInt() * DAY_MINUTES
                stretchTimes(schedule, edge, moved + ScheduleEditing.snap(rawMinutes), end)
            }
            edge == ScheduleEdge.START -> ScheduleEditing.resizeStart(schedule, rawMinutes)
            else -> ScheduleEditing.resizeEnd(schedule, rawMinutes)
        }
    }

    /** [moved] is where [edge] is, in minutes since the midnight that begins the day of [schedule]. */
    private fun stretchTimes(schedule: CalendarSchedule, edge: ScheduleEdge, moved: Int, end: Int): CalendarSchedule {
        val from = schedule.timeFrom?.minutes ?: 0
        val last = schedule.daysLong() * DAY_MINUTES + end
        return when (edge) {
            ScheduleEdge.START -> {
                val start = minOf(moved, last - STEP_MINUTES)
                val shift = start.floorDiv(DAY_MINUTES)
                between(schedule.date.plusDays(shift), start - shift * DAY_MINUTES, last - shift * DAY_MINUTES)
            }
            ScheduleEdge.END -> between(schedule.date, from, maxOf(moved, from + STEP_MINUTES))
        }
    }

    /** An item that ends at an earlier time of day than it starts, or at the same one, keeps a midnight between them. */
    private fun stretchDays(schedule: CalendarSchedule, edge: ScheduleEdge, day: CalendarDay): CalendarSchedule {
        val last = schedule.endDate ?: schedule.date
        val from = schedule.timeFrom
        val to = schedule.timeTo
        val apart = if (from != null && to != null && to.minutes <= from.minutes) 1 else 0
        val first = if (edge == ScheduleEdge.START) minOf(day, last.plusDays(-apart)) else schedule.date
        val end = if (edge == ScheduleEdge.END) maxOf(day, schedule.date.plusDays(apart)) else last
        return schedule.copy(date = first, endDate = end.takeIf { it > first })
    }

    /** From [start] to [end], minutes since the midnight that begins [day]; an end at a midnight closes its day. */
    private fun between(day: CalendarDay, start: Int, end: Int): CalendarSchedule {
        val days = (end - 1).floorDiv(DAY_MINUTES)
        val last = day.plusDays(days).takeIf { days > 0 }
        return CalendarSchedule(day, last, ClockTime(start), ClockTime(end - days * DAY_MINUTES))
    }

    private fun CalendarSchedule.daysLong(): Int = endDate?.let { (it.epochDay - date.epochDay).toInt() } ?: 0
}
