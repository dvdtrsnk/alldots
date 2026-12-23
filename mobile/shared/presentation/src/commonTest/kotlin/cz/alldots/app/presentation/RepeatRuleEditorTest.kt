package cz.alldots.app.presentation

import cz.alldots.app.core.MonthPattern
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.TaskRepeat
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** A Thursday. */
private const val DAY = "2027-11-25"

class RepeatRuleEditorTest {
    private val daily = RepeatRule(RepeatFrequency.DAILY)

    private fun saved(draft: RepeatRule, ending: RepeatEnding = RepeatEnding.NEVER, dates: List<String> = emptyList()) =
        RepeatRuleEditor.normalized(draft, ending, dates, DAY)

    @Test fun `the editor starts from the preset of the task on its day`() {
        fun initial(repeat: TaskRepeat, rule: RepeatRule? = null) = RepeatRuleEditor.initial(repeat, rule, DAY)
        assertEquals(listOf(4), initial(TaskRepeat.NONE).weekdays)
        assertEquals(listOf(1, 2, 3, 4, 5), initial(TaskRepeat.WEEKDAYS).weekdays)
        assertEquals(RepeatFrequency.DAILY, initial(TaskRepeat.DAILY).frequency)
        assertEquals(listOf(25), initial(TaskRepeat.MONTHLY).monthDays)
        assertEquals(11 to 25, initial(TaskRepeat.YEARLY).let { it.month to it.day })
        val own = RepeatRule(RepeatFrequency.WEEKLY, interval = 3, weekdays = listOf(2))
        assertEquals(own, initial(TaskRepeat.CUSTOM, own))
        assertEquals(listOf(4), initial(TaskRepeat.WEEKLY, own).weekdays)
    }

    @Test fun `a frequency the rule has no day for starts on the task's day`() {
        fun switched(draft: RepeatRule, to: RepeatFrequency) = RepeatRuleEditor.switched(draft, to, DAY)
        assertEquals(listOf(4), switched(daily, RepeatFrequency.WEEKLY).weekdays)
        val monthly = switched(daily, RepeatFrequency.MONTHLY)
        assertEquals(listOf(25) to 4, monthly.monthDays to monthly.weekday)
        val yearly = switched(daily.copy(ordinal = 2), RepeatFrequency.YEARLY)
        assertEquals(11 to 25, yearly.month to yearly.day)
        assertNull(yearly.ordinal)

        val chosen = daily.copy(weekdays = listOf(1, 3), monthDays = listOf(5), month = 3, day = 8)
        assertEquals(listOf(1, 3), switched(chosen, RepeatFrequency.WEEKLY).weekdays)
        assertEquals(listOf(5), switched(chosen, RepeatFrequency.MONTHLY).monthDays)
        assertEquals(3 to 8, switched(chosen, RepeatFrequency.YEARLY).let { it.month to it.day })
        assertEquals(10, switched(daily.copy(interval = 40), RepeatFrequency.YEARLY).interval)
    }

    @Test fun `specific days repeat daily once they count after completion`() {
        val dates = RepeatRule(RepeatFrequency.DATES, dates = listOf("2027-12-01"))
        assertEquals(RepeatFrequency.DATES, RepeatRuleEditor.withBasis(dates, false, DAY).frequency)
        val floating = RepeatRuleEditor.withBasis(dates, true, DAY)
        assertEquals(RepeatRule(RepeatFrequency.DAILY, afterCompletion = true), saved(floating))
        val weekly = RepeatRuleEditor.withBasis(RepeatRule(RepeatFrequency.WEEKLY), true, DAY)
        assertEquals(RepeatFrequency.WEEKLY to true, weekly.frequency to weekly.afterCompletion)
        assertFalse(RepeatFrequency.DATES in RepeatRuleChoices.frequencies(weekly))
        assertEquals(RepeatFrequency.entries, RepeatRuleChoices.frequencies(daily))
    }

    @Test fun `only what the pattern uses is saved`() {
        val draft = RepeatRule(
            RepeatFrequency.MONTHLY, weekdays = listOf(3, 1), monthDays = listOf(5), ordinal = 3, weekday = 2,
            month = 2, day = 31, skipWeekends = true,
        )
        val monthly = RepeatRule(RepeatFrequency.MONTHLY)
        val yearly = RepeatRule(RepeatFrequency.YEARLY, month = 2)
        val cases = listOf(
            draft to monthly.copy(monthDays = listOf(5), skipWeekends = true),
            draft.copy(monthPattern = MonthPattern.WORKDAY) to
                monthly.copy(monthPattern = MonthPattern.WORKDAY, ordinal = 1),
            draft.copy(monthPattern = MonthPattern.WEEKDAY) to
                monthly.copy(monthPattern = MonthPattern.WEEKDAY, ordinal = 3, weekday = 2),
            draft.copy(frequency = RepeatFrequency.WEEKLY) to
                RepeatRule(RepeatFrequency.WEEKLY, weekdays = listOf(1, 3)),
            draft.copy(frequency = RepeatFrequency.DAILY) to daily.copy(skipWeekends = true),
            draft.copy(frequency = RepeatFrequency.YEARLY) to yearly.copy(ordinal = 3, weekday = 2),
            draft.copy(frequency = RepeatFrequency.YEARLY, ordinal = null) to yearly.copy(day = 29),
            draft.copy(afterCompletion = true) to monthly.copy(afterCompletion = true),
        )
        for ((typed, rule) in cases) assertEquals(rule, saved(typed), "$typed")
        assertEquals(
            RepeatRule(RepeatFrequency.DATES, dates = listOf("2026-12-10", "2027-01-04")),
            saved(draft.copy(frequency = RepeatFrequency.DATES), dates = listOf("2027-01-04", "2026-12-10")),
        )
    }

    @Test fun `the chosen end is saved and read back`() {
        val draft = daily.copy(until = "2028-01-01", count = 7)
        val ends = listOf(
            RepeatEnding.NEVER to daily,
            RepeatEnding.ON_DATE to daily.copy(until = "2028-01-01"),
            RepeatEnding.AFTER_COUNT to daily.copy(count = 7),
        )
        for ((ending, rule) in ends) {
            assertEquals(rule, saved(draft, ending))
            assertEquals(ending, RepeatRuleEditor.ending(rule))
        }
        assertEquals(DAY, saved(daily, RepeatEnding.ON_DATE).until)
        assertEquals(1, saved(daily, RepeatEnding.AFTER_COUNT).count)
    }

    @Test fun `a rule that falls on no day is not valid and shows none`() {
        val weekly = RepeatRule(RepeatFrequency.WEEKLY)
        val monthly = RepeatRule(RepeatFrequency.MONTHLY)
        val invalid = listOf(weekly, monthly, RepeatRule(RepeatFrequency.DATES))
        val valid = listOf(
            daily, weekly.copy(weekdays = listOf(1)), weekly.copy(afterCompletion = true),
            monthly.copy(monthPattern = MonthPattern.WORKDAY, ordinal = -1),
            RepeatRule(RepeatFrequency.YEARLY, month = 11, day = 25),
        )
        for (rule in invalid) assertFalse(RepeatRuleEditor.isValid(rule), "$rule")
        for (rule in invalid) assertEquals(emptyList(), RepeatRuleEditor.preview(rule, DAY), "$rule")
        for (rule in valid) assertTrue(RepeatRuleEditor.isValid(rule), "$rule")
        for (rule in valid) assertEquals(5, RepeatRuleEditor.preview(rule, DAY).size, "$rule")
    }

    @Test fun `weekends are skipped only by a rule that counts days`() {
        val monthly = RepeatRule(RepeatFrequency.MONTHLY)
        val allowed = listOf(daily, daily.copy(afterCompletion = true), monthly)
        val refused = listOf(
            monthly.copy(afterCompletion = true), monthly.copy(monthPattern = MonthPattern.WORKDAY),
            RepeatRule(RepeatFrequency.WEEKLY), RepeatRule(RepeatFrequency.YEARLY),
        )
        for (rule in allowed) assertTrue(RepeatRuleChoices.allowsSkippingWeekends(rule), "$rule")
        for (rule in refused) assertFalse(RepeatRuleChoices.allowsSkippingWeekends(rule), "$rule")
    }
}
