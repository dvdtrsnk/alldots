package cz.alldots.app.presentation

import cz.alldots.app.core.MonthPattern
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.RepeatPreview

/** How a series ends: never, on a day, or after a number of times. */
enum class RepeatEnding { NEVER, ON_DATE, AFTER_COUNT }

/**
 * The custom repeat editor: the rule it starts from, what a choice in it changes, and the rule it saves. A `day` is
 * the one of the task (`yyyy-MM-dd`), or today for a task without one.
 */
object RepeatRuleEditor {
    private const val PREVIEWED_DAYS = 5
    private val WORKDAYS = (1..5).toList()

    /** The task's own [rule] when it was composed; otherwise one that starts like the preset [repeat], from [day]. */
    fun initial(repeat: TaskRepeat, rule: RepeatRule?, day: String): RepeatRule =
        rule?.takeIf { repeat == TaskRepeat.CUSTOM }
            ?: CalendarDay.parse(day)?.let { startingLike(repeat, it) }
            ?: RepeatRule(RepeatFrequency.DAILY)

    private fun startingLike(preset: TaskRepeat, start: CalendarDay): RepeatRule {
        val weekly = RepeatRule(
            frequency = RepeatFrequency.WEEKLY,
            weekdays = listOf(start.isoDayOfWeek),
            monthDays = listOf(start.day),
            weekday = start.isoDayOfWeek,
            month = start.month,
            day = start.day,
        )
        return when (preset) {
            TaskRepeat.DAILY -> weekly.copy(frequency = RepeatFrequency.DAILY)
            TaskRepeat.WEEKDAYS -> weekly.copy(weekdays = WORKDAYS)
            TaskRepeat.MONTHLY -> weekly.copy(frequency = RepeatFrequency.MONTHLY)
            TaskRepeat.YEARLY -> weekly.copy(frequency = RepeatFrequency.YEARLY)
            TaskRepeat.NONE, TaskRepeat.WEEKLY, TaskRepeat.CUSTOM -> weekly
        }
    }

    /**
     * [draft] switched to [frequency]: a pattern the rule has no day for yet starts on [day], so that the switched rule
     * can be saved as it is and a year does not start on 1 January. The interval stays within
     * [RepeatRuleChoices.maxInterval].
     */
    fun switched(draft: RepeatRule, frequency: RepeatFrequency, day: String): RepeatRule {
        val interval = minOf(draft.interval, RepeatRuleChoices.maxInterval(frequency))
        val rule = draft.copy(frequency = frequency, interval = interval)
        val start = CalendarDay.parse(day) ?: return rule
        return when (frequency) {
            RepeatFrequency.WEEKLY -> rule.copy(weekdays = rule.weekdays.ifEmpty { listOf(start.isoDayOfWeek) })
            RepeatFrequency.MONTHLY -> rule.copy(
                monthDays = rule.monthDays.ifEmpty { listOf(start.day) },
                weekday = rule.weekday ?: start.isoDayOfWeek,
            )
            // A monthly n-th weekday does not carry over: the year starts on the task's day.
            RepeatFrequency.YEARLY ->
                if (rule.month == null) rule.copy(ordinal = null, month = start.month, day = start.day) else rule
            RepeatFrequency.DAILY, RepeatFrequency.DATES -> rule
        }
    }

    /**
     * [draft] repeating by the task's day or, with [afterCompletion], after the task is completed. Specific days have
     * no completion to wait for, so choosing that for them switches to a daily repeat.
     */
    fun withBasis(draft: RepeatRule, afterCompletion: Boolean, day: String): RepeatRule {
        val switches = afterCompletion && draft.frequency == RepeatFrequency.DATES
        val rule = if (switches) switched(draft, RepeatFrequency.DAILY, day) else draft
        return rule.copy(afterCompletion = afterCompletion)
    }

    /**
     * [draft] as it is saved: without what its frequency and pattern do not use, with the end [ending] picks and, for
     * specific days, the picked [dates].
     */
    fun normalized(draft: RepeatRule, ending: RepeatEnding, dates: List<String>, day: String): RepeatRule {
        if (draft.frequency == RepeatFrequency.DATES) {
            return RepeatRule(RepeatFrequency.DATES, dates = dates.distinct().sorted())
        }
        val bare = RepeatRule(draft.frequency, draft.interval, draft.afterCompletion)
        return (if (draft.afterCompletion) bare else bare.withPattern(draft)).copy(
            skipWeekends = draft.skipWeekends && RepeatRuleChoices.allowsSkippingWeekends(draft),
            until = (draft.until ?: day).takeIf { ending == RepeatEnding.ON_DATE },
            count = (draft.count ?: 1).takeIf { ending == RepeatEnding.AFTER_COUNT },
        )
    }

    /** How the series of [rule] ends. */
    fun ending(rule: RepeatRule): RepeatEnding = when {
        rule.until != null -> RepeatEnding.ON_DATE
        rule.count != null -> RepeatEnding.AFTER_COUNT
        else -> RepeatEnding.NEVER
    }

    /** Whether [rule], as [normalized] gives it, falls on any day at all. */
    fun isValid(rule: RepeatRule): Boolean = when (rule.frequency) {
        RepeatFrequency.WEEKLY -> rule.afterCompletion || rule.weekdays.isNotEmpty()
        RepeatFrequency.MONTHLY ->
            rule.afterCompletion || rule.monthPattern != MonthPattern.DAYS || rule.monthDays.isNotEmpty()
        RepeatFrequency.DATES -> rule.dates.isNotEmpty()
        RepeatFrequency.DAILY, RepeatFrequency.YEARLY -> true
    }

    /** The first days of [rule] on or after [day], to show under the editor; none for a rule that is not valid. */
    fun preview(rule: RepeatRule, day: String): List<String> =
        if (isValid(rule)) RepeatPreview.days(rule, day, PREVIEWED_DAYS) else emptyList()
}

/** What the custom repeat editor offers for the rule it holds. */
object RepeatRuleChoices {
    private const val MOST_DAYS = 365
    private const val MOST_WEEKS = 52
    private const val MOST_MONTHS = 24
    private const val MOST_YEARS = 10
    private const val A_LEAP_YEAR = 2000

    /** The periods [draft] can count in. */
    fun frequencies(draft: RepeatRule): List<RepeatFrequency> =
        RepeatFrequency.entries.filter { it != RepeatFrequency.DATES || !draft.afterCompletion }

    /** Whether the series of [draft] can leave out the weekends. */
    fun allowsSkippingWeekends(draft: RepeatRule): Boolean = when (draft.frequency) {
        RepeatFrequency.DAILY -> true
        RepeatFrequency.MONTHLY -> !draft.afterCompletion && draft.monthPattern == MonthPattern.DAYS
        RepeatFrequency.WEEKLY, RepeatFrequency.YEARLY, RepeatFrequency.DATES -> false
    }

    /** The longest interval offered for [frequency]. */
    fun maxInterval(frequency: RepeatFrequency): Int = when (frequency) {
        RepeatFrequency.DAILY, RepeatFrequency.DATES -> MOST_DAYS
        RepeatFrequency.WEEKLY -> MOST_WEEKS
        RepeatFrequency.MONTHLY -> MOST_MONTHS
        RepeatFrequency.YEARLY -> MOST_YEARS
    }

    /** The days [month] (1 to 12) can have: 29 for February. */
    fun daysInMonth(month: Int): Int = CalendarDay.daysIn(A_LEAP_YEAR, month)
}

/** The ordinal that stands for the last one. */
private const val LAST = -1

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
    copy(month = month, day = minOf(draft.day ?: 1, RepeatRuleChoices.daysInMonth(month)))
}
