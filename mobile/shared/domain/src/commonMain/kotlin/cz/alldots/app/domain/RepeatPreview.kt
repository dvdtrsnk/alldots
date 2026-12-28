package cz.alldots.app.domain

import cz.alldots.app.core.MonthPattern
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule

/** The last one, as a month day or as an ordinal of a [RepeatRule]. */
private const val LAST = -1
private const val DAYS_IN_WEEK = 7
private const val MONTHS_IN_YEAR = 12
private const val FRIDAY = 5

/** How many periods are looked through for days, so that a rule that falls on none ends too. */
private const val PERIODS = 400

/**
 * The first days a composed rule gives, for a repeat editor to show before the rule is saved. They follow the server's
 * date maths (`backend/packages/data/src/tasks/nextDueDate.ts`); the server stays the one that decides. A rule counted
 * after completion is shown as if each one is done on its day.
 */
object RepeatPreview {

    /** At most [limit] days (`yyyy-MM-dd`) of [rule] on or after [from]; none when [from] is no day. */
    fun days(rule: RepeatRule, from: String, limit: Int): List<String> {
        val start = CalendarDay.parse(from) ?: return emptyList()
        val until = rule.until?.let(CalendarDay::parse)
        val days = when {
            rule.frequency == RepeatFrequency.DATES -> rule.pickedDays(start)
            rule.afterCompletion -> rule.completedDays(start)
            else -> rule.scheduledDays(start)
        }
        return days.takeWhile { until == null || it <= until }
            .take(minOf(limit, rule.count ?: limit))
            .map { it.toString() }
            .toList()
    }

    private fun RepeatRule.pickedDays(start: CalendarDay): Sequence<CalendarDay> =
        dates.mapNotNull(CalendarDay::parse).filter { it >= start }.sorted().asSequence()

    /** The days of a series whose each occurrence is done on its day. One that skips weekends goes on from a Monday. */
    private fun RepeatRule.completedDays(start: CalendarDay): Sequence<CalendarDay> {
        fun CalendarDay.worked() = if (skipWeekends && isWeekend) startOfWeek().plusDays(DAYS_IN_WEEK) else this
        return generateSequence(start.worked()) { periodAfter(it, 1).worked() }
    }

    /** The day [periods] periods of the rule after [day]. */
    private fun RepeatRule.periodAfter(day: CalendarDay, periods: Int): CalendarDay = when (frequency) {
        RepeatFrequency.DAILY, RepeatFrequency.DATES -> day.plusDays(interval * periods)
        RepeatFrequency.WEEKLY -> day.plusDays(DAYS_IN_WEEK * interval * periods)
        RepeatFrequency.MONTHLY -> day.plusMonths(interval * periods)
        RepeatFrequency.YEARLY -> day.plusMonths(MONTHS_IN_YEAR * interval * periods)
    }

    /** The rule's own days on or after [start], the periods counted from the one [start] is in. */
    private fun RepeatRule.scheduledDays(start: CalendarDay): Sequence<CalendarDay> {
        val first = when (frequency) {
            RepeatFrequency.DAILY, RepeatFrequency.DATES -> start
            RepeatFrequency.WEEKLY -> start.startOfWeek()
            RepeatFrequency.MONTHLY -> start.startOfMonth()
            RepeatFrequency.YEARLY -> CalendarDay(start.year, month ?: start.month, 1)
        }
        return (0 until PERIODS).asSequence()
            .flatMap { daysOf(periodAfter(first, it)) }
            .filter { it >= start && !(skipWeekends && it.isWeekend) }
    }

    /** The days of the rule in the period that begins with [period], in their order. */
    private fun RepeatRule.daysOf(period: CalendarDay): List<CalendarDay> = when (frequency) {
        RepeatFrequency.DAILY, RepeatFrequency.DATES -> listOf(period)
        RepeatFrequency.WEEKLY -> weekdays.sorted().map { period.plusDays(it - 1) }
        RepeatFrequency.MONTHLY -> when (monthPattern) {
            MonthPattern.DAYS -> period.daysOfMonth { day -> monthDays.any { it == day || isLast(it, day, period) } }
            MonthPattern.WEEKDAY -> listOfNotNull(nthWeekday(period))
            MonthPattern.WORKDAY -> {
                val workdays = period.daysOfMonth { !period.plusDays(it - 1).isWeekend }
                listOf(if (ordinal == LAST) workdays.last() else workdays.first())
            }
        }
        RepeatFrequency.YEARLY ->
            if (ordinal != null) listOfNotNull(nthWeekday(period)) else period.daysOfMonth { it == day }
    }

    private fun isLast(ruled: Int, day: Int, period: CalendarDay) = ruled == LAST && day == period.lengthOfMonth()

    /** The second Tuesday, the last Friday and the like of the month that begins with [month]. */
    private fun RepeatRule.nthWeekday(month: CalendarDay): CalendarDay? {
        val matching = month.daysOfMonth { month.plusDays(it - 1).isoDayOfWeek == (weekday ?: 1) }
        return if (ordinal == LAST) matching.last() else matching.getOrNull((ordinal ?: 1) - 1)
    }

    /** The days of the month this day begins whose number [matches]. */
    private fun CalendarDay.daysOfMonth(matches: (Int) -> Boolean): List<CalendarDay> =
        (1..lengthOfMonth()).filter(matches).map { plusDays(it - 1) }

    private val CalendarDay.isWeekend: Boolean get() = isoDayOfWeek > FRIDAY
}
