package cz.alldots.app.presentation

import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.RepeatPreview
import cz.alldots.app.domain.RepeatRules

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
     * [RepeatRules.maxInterval].
     */
    fun switched(draft: RepeatRule, frequency: RepeatFrequency, day: String): RepeatRule {
        val interval = minOf(draft.interval, RepeatRules.maxInterval(frequency))
        val rule = draft.copy(frequency = frequency, interval = interval)
        val start = CalendarDay.parse(day) ?: return rule
        return when (frequency) {
            RepeatFrequency.WEEKLY -> rule.copy(weekdays = rule.weekdays.ifEmpty { listOf(start.isoDayOfWeek) })
            RepeatFrequency.MONTHLY -> rule.copy(
                monthDays = rule.monthDays.ifEmpty { listOf(start.day) },
                weekday = rule.weekday ?: start.isoDayOfWeek,
            )
            // A monthly n-th weekday does not carry over: the year repeats on a day.
            RepeatFrequency.YEARLY -> rule.copy(
                ordinal = rule.ordinal.takeIf { draft.frequency == RepeatFrequency.YEARLY },
                month = rule.month ?: start.month,
                day = rule.day ?: start.day,
            )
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
     * [draft] as it is saved ([RepeatRules.normalized]), with the end [ending] picks and, for specific days, the picked
     * [dates].
     */
    fun normalized(draft: RepeatRule, ending: RepeatEnding, dates: List<String>, day: String): RepeatRule =
        RepeatRules.normalized(
            draft.copy(
                dates = dates,
                until = (draft.until ?: day).takeIf { ending == RepeatEnding.ON_DATE },
                count = (draft.count ?: 1).takeIf { ending == RepeatEnding.AFTER_COUNT },
            ),
        )

    /** How the series of [rule] ends. */
    fun ending(rule: RepeatRule): RepeatEnding = when {
        rule.until != null -> RepeatEnding.ON_DATE
        rule.count != null -> RepeatEnding.AFTER_COUNT
        else -> RepeatEnding.NEVER
    }

    /** [RepeatRules.isValid]. */
    fun isValid(rule: RepeatRule): Boolean = RepeatRules.isValid(rule)

    /** The first days of [rule] on or after [day], to show under the editor; none for a rule that is not valid. */
    fun preview(rule: RepeatRule, day: String): List<String> =
        if (isValid(rule)) RepeatPreview.days(rule, day, PREVIEWED_DAYS) else emptyList()
}

/** What the custom repeat editor offers for the rule it holds, as [RepeatRules] has it. */
object RepeatRuleChoices {
    fun frequencies(draft: RepeatRule): List<RepeatFrequency> = RepeatRules.frequencies(draft)

    fun allowsSkippingWeekends(draft: RepeatRule): Boolean = RepeatRules.allowsSkippingWeekends(draft)

    fun maxInterval(frequency: RepeatFrequency): Int = RepeatRules.maxInterval(frequency)

    fun daysInMonth(month: Int): Int = RepeatRules.daysInMonth(month)
}
