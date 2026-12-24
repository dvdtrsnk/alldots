package cz.alldots.app.domain

import cz.alldots.app.core.MonthPattern
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule

/** The ordinal that stands for the last one. */
private const val LAST = -1

/** What a composed repeat rule can be: what each frequency and pattern of it uses, and its limits. */
object RepeatRules {
    private const val MOST_DAYS = 365
    private const val MOST_WEEKS = 52
    private const val MOST_MONTHS = 24
    private const val MOST_YEARS = 10
    private const val A_LEAP_YEAR = 2000

    /** [rule] as it is saved: without what its frequency and pattern do not use, a missing day being the first. */
    fun normalized(rule: RepeatRule): RepeatRule {
        if (rule.frequency == RepeatFrequency.DATES) {
            return RepeatRule(RepeatFrequency.DATES, dates = rule.dates.distinct().sorted())
        }
        val bare = RepeatRule(rule.frequency, rule.interval, rule.afterCompletion)
        return (if (rule.afterCompletion) bare else bare.withPattern(rule)).copy(
            skipWeekends = rule.skipWeekends && allowsSkippingWeekends(rule),
            until = rule.until,
            count = rule.count,
        )
    }

    /** Whether [rule], as [normalized] gives it, falls on any day at all. */
    fun isValid(rule: RepeatRule): Boolean = when (rule.frequency) {
        RepeatFrequency.WEEKLY -> rule.afterCompletion || rule.weekdays.isNotEmpty()
        RepeatFrequency.MONTHLY ->
            rule.afterCompletion || rule.monthPattern != MonthPattern.DAYS || rule.monthDays.isNotEmpty()
        RepeatFrequency.DATES -> rule.dates.isNotEmpty()
        RepeatFrequency.DAILY, RepeatFrequency.YEARLY -> true
    }

    /** The periods [rule] can count in: specific days have no completion to wait for. */
    fun frequencies(rule: RepeatRule): List<RepeatFrequency> =
        RepeatFrequency.entries.filter { it != RepeatFrequency.DATES || !rule.afterCompletion }

    /** Whether the series of [rule] can leave out the weekends. */
    fun allowsSkippingWeekends(rule: RepeatRule): Boolean = when (rule.frequency) {
        RepeatFrequency.DAILY -> true
        RepeatFrequency.MONTHLY -> !rule.afterCompletion && rule.monthPattern == MonthPattern.DAYS
        RepeatFrequency.WEEKLY, RepeatFrequency.YEARLY, RepeatFrequency.DATES -> false
    }

    /** The longest interval of [frequency]. */
    fun maxInterval(frequency: RepeatFrequency): Int = when (frequency) {
        RepeatFrequency.DAILY, RepeatFrequency.DATES -> MOST_DAYS
        RepeatFrequency.WEEKLY -> MOST_WEEKS
        RepeatFrequency.MONTHLY -> MOST_MONTHS
        RepeatFrequency.YEARLY -> MOST_YEARS
    }

    /** The days [month] (1 to 12) can have: 29 for February. */
    fun daysInMonth(month: Int): Int = CalendarDay.daysIn(A_LEAP_YEAR, month)
}

/** This rule with the days of [draft] that its frequency uses, a missing one being the first. */
private fun RepeatRule.withPattern(draft: RepeatRule): RepeatRule = when (frequency) {
    RepeatFrequency.WEEKLY -> copy(weekdays = draft.weekdays.sorted())
    RepeatFrequency.MONTHLY -> withMonthPattern(draft)
    RepeatFrequency.YEARLY -> withYearDay(draft, draft.month ?: 1)
    RepeatFrequency.DAILY, RepeatFrequency.DATES -> this
}

private fun RepeatRule.withMonthPattern(draft: RepeatRule): RepeatRule = when (draft.monthPattern) {
    MonthPattern.DAYS -> copy(monthDays = draft.monthDays)
    MonthPattern.WEEKDAY ->
        copy(monthPattern = MonthPattern.WEEKDAY, ordinal = draft.ordinal ?: 1, weekday = draft.weekday ?: 1)
    MonthPattern.WORKDAY ->
        copy(monthPattern = MonthPattern.WORKDAY, ordinal = if (draft.ordinal == LAST) LAST else 1)
}

private fun RepeatRule.withYearDay(draft: RepeatRule, month: Int): RepeatRule = if (draft.ordinal != null) {
    copy(month = month, ordinal = draft.ordinal, weekday = draft.weekday ?: 1)
} else {
    copy(month = month, day = minOf(draft.day ?: 1, RepeatRules.daysInMonth(month)))
}
