package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.datetime.IllegalTimeZoneException
import kotlinx.datetime.LocalDateTime
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toInstant
import kotlinx.datetime.toLocalDateTime

/**
 * The schedule of an entry of [kind], read as the wall clock of [from], as the wall clock of [to]. An all-day schedule
 * names days, not instants, and is not moved. An end that lands on midnight is `24:00` of the day before; without an
 * end time, the last day moves by as many days as the start. Only an event reaches over midnight: another entry lies on
 * one day, so an end past midnight becomes `24:00` of the day it starts on.
 */
fun CalendarSchedule.inZone(kind: CalendarEntryKind, from: TimeZone, to: TimeZone): CalendarSchedule {
    val start = timeFrom
    if (start == null || from == to) return this
    val (startDay, startTime) = wallClock(date, start).inZone(from, to)
    val end = timeTo
    return if (end == null) {
        val lastDay = endDate?.plusDays((startDay.epochDay - date.epochDay).toInt())
        CalendarSchedule(startDay, lastDay, startTime, null)
    } else {
        val (endDay, endTime) = wallClock(endDate ?: date, end).inZone(from, to)
        val closesDay = endTime.minutes == 0 && endDay > startDay
        val lastDay = if (closesDay) endDay.plusDays(-1) else endDay
        val reachesOver = lastDay > startDay
        val cut = reachesOver && kind != CalendarEntryKind.EVENT
        CalendarSchedule(
            date = startDay,
            endDate = lastDay.takeIf { reachesOver && !cut },
            timeFrom = startTime,
            timeTo = if (closesDay || cut) ClockTime(ClockTime.DAY_MINUTES) else endTime,
        )
    }
}

/** [time] on [day]; `24:00` is midnight at the start of the next day. */
private fun wallClock(day: CalendarDay, time: ClockTime): LocalDateTime {
    val (date, clock) = if (time.isEndOfDay) day.plusDays(1) to ClockTime(0) else day to time
    return LocalDateTime(date.year, date.month, date.day, clock.hour, clock.minute)
}

private fun LocalDateTime.inZone(from: TimeZone, to: TimeZone): Pair<CalendarDay, ClockTime> {
    val there = toInstant(from).toLocalDateTime(to)
    return CalendarDay(there.year, there.monthNumber, there.dayOfMonth) to
        ClockTime(there.hour * MINUTES_IN_HOUR + there.minute)
}

private const val MINUTES_IN_HOUR = 60

/**
 * The two clocks of a space's item: the space's, in which its server stores and answers the days and times, and the
 * person's, in which the calendar shows them next to the personal ones. [zones] are the space's zone and the person's,
 * `null` while both read the same clock, which leaves every value as it is.
 */
class SpaceClock private constructor(private val zones: Pair<TimeZone, TimeZone>?) {
    /** Whether the space's clock is another one than the person's. */
    val differs: Boolean get() = zones != null

    /**
     * [entry] of the space on the person's clock. Its identities (the id, the series and the occurrence's day in it)
     * stay the space's, and [CalendarEntry.spaceSchedule] keeps the schedule it has there.
     */
    fun shown(entry: CalendarEntry): CalendarEntry = zones?.let { (space, person) ->
        entry.at(entry.schedule.inZone(entry.kind, space, person)).copy(spaceSchedule = entry.schedule)
    } ?: entry

    /** [schedule] of the space, for an entry of [kind], on the person's clock. */
    fun shown(schedule: CalendarSchedule, kind: CalendarEntryKind): CalendarSchedule =
        zones?.let { (space, person) -> schedule.inZone(kind, space, person) } ?: schedule

    /** [entry] of the person's calendar with the days and times the space holds. */
    fun stored(entry: CalendarEntry): CalendarEntry = zones?.let {
        entry.at(entry.spaceSchedule ?: stored(entry.schedule, entry.kind)).copy(spaceSchedule = null)
    } ?: entry

    /** [schedule], which a write gives [entry], as the space stores it; the entry's own stays what the space holds. */
    fun stored(schedule: CalendarSchedule, entry: CalendarEntry): CalendarSchedule =
        if (schedule == entry.schedule) stored(entry).schedule else stored(schedule, entry.kind)

    /** [schedule] of the person's calendar, for an entry of [kind], as the space stores it. */
    fun stored(schedule: CalendarSchedule, kind: CalendarEntryKind): CalendarSchedule =
        zones?.let { (space, person) -> schedule.inZone(kind, person, space) } ?: schedule

    /**
     * [draft] as the space stores it, its last repetition moved by as many days as its start, or `null` when the space
     * starts it on another day and has no rule for the days the person chose: Monday to Friday there are other days
     * here, and so is a day of the month that a month lacks or that lies in the month before or after. Yearly, only the
     * days around the leap day are others.
     */
    fun stored(draft: NewCalendarItem): NewCalendarItem? {
        val schedule = stored(draft.schedule, draft.kind)
        val chosen = draft.schedule.date
        val moved = (schedule.date.epochDay - chosen.epochDay).toInt()
        val repeats = moved == 0 || when (draft.repeat) {
            CalendarRepeat.WEEKDAYS -> false
            CalendarRepeat.MONTHLY ->
                chosen.month == schedule.date.month && maxOf(chosen.day, schedule.date.day) <= DAYS_OF_EVERY_MONTH
            CalendarRepeat.YEARLY -> !meetsLeapDay(chosen, schedule.date)
            CalendarRepeat.NEVER, CalendarRepeat.DAILY, CalendarRepeat.WEEKLY -> true
        }
        return if (repeats) {
            draft.copy(schedule = schedule, repeatEnd = draft.repeatEnd?.plusDays(moved))
        } else {
            null
        }
    }

    companion object {
        /** The clock of an item that needs no conversion, a personal one among them. */
        val Same = SpaceClock(null)

        /** Whether [chosen] or [stored], a day apart, is the leap day, or a leap year has its day between them. */
        private fun meetsLeapDay(chosen: CalendarDay, stored: CalendarDay): Boolean =
            listOf(chosen, stored).any { it.month == FEBRUARY && it.day > DAYS_OF_EVERY_MONTH } ||
                setOf(chosen.month, stored.month) == setOf(FEBRUARY, FEBRUARY + 1)

        private const val FEBRUARY = 2

        /** How many days every month has. */
        private const val DAYS_OF_EVERY_MONTH = 28

        /**
         * The clock of a space whose zone is named [space] for a person whose zone is named [person];
         * [FailureKind.INVALID_DATA] when they differ and the device does not know one of them.
         */
        fun of(space: String, person: String): RepositoryResult<SpaceClock> {
            if (space == person) return RepositoryResult.Content(Same)
            return try {
                RepositoryResult.Content(SpaceClock(TimeZone.of(space) to TimeZone.of(person)))
            } catch (_: IllegalTimeZoneException) {
                RepositoryResult.Failure(FailureKind.INVALID_DATA)
            }
        }
    }
}

/**
 * This entry at [schedule]. The end it is drawn to follows: its end time or, without one, the start of a task, while an
 * event lasts through its last day in any zone.
 */
private fun CalendarEntry.at(schedule: CalendarSchedule): CalendarEntry = copy(
    date = schedule.date,
    endDate = schedule.endDate,
    timeFrom = schedule.timeFrom,
    timeTo = schedule.timeTo,
    effectiveTo = schedule.timeTo ?: schedule.timeFrom.takeIf { kind == CalendarEntryKind.TASK } ?: effectiveTo,
)

/**
 * The zones that are known before a calendar is read: a space's from the list [spaces] reads, and the person's from
 * [personalSchema], the schema of their own tenant.
 */
class SpaceZones(
    private val spaces: suspend () -> RepositoryResult<List<Space>>,
    private val personalSchema: suspend () -> RepositoryResult<CollectionSchema>,
) {
    /** The clock of each of [active], by its id. Without a space the person's zone is not read. */
    suspend fun clocksOf(active: List<Space>): Map<String, RepositoryResult<SpaceClock>> {
        if (active.isEmpty()) return emptyMap()
        val person = personalZone()
        return active.associate { space -> space.id to person.then { SpaceClock.of(space.timezone, it) } }
    }

    /** The clock of the space [spaceId]; a space the person is not in is [FailureKind.NOT_FOUND]. */
    suspend fun clockOf(spaceId: String): RepositoryResult<SpaceClock> = space(spaceId).then { space ->
        personalZone().then { SpaceClock.of(space.timezone, it) }
    }

    /** The name of the zone of the space [spaceId], `null` when the person's is known to be the same one. */
    suspend fun foreignZoneOf(spaceId: String): RepositoryResult<String?> = space(spaceId).map { space ->
        val person = (personalZone() as? RepositoryResult.Content)?.value
        space.timezone.takeIf { it != person }
    }

    private suspend fun space(spaceId: String): RepositoryResult<Space> = spaces().then { listed ->
        listed.firstOrNull { it.id == spaceId }?.let { RepositoryResult.Content(it) }
            ?: RepositoryResult.Failure(FailureKind.NOT_FOUND)
    }

    private suspend fun personalZone(): RepositoryResult<String> = personalSchema().then { schema ->
        schema.timezone?.let { RepositoryResult.Content(it) } ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)
    }
}
