package cz.alldots.app.domain

import cz.alldots.app.core.MonthPattern
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class RepeatRulesTest {
    private val daily = RepeatRule(RepeatFrequency.DAILY)

    @Test fun `a rule keeps only what its pattern uses and how it ends`() {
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
        for ((typed, rule) in cases) assertEquals(rule, RepeatRules.normalized(typed), "$typed")
        val ending = daily.copy(until = "2028-01-01", count = 7)
        assertEquals(ending, RepeatRules.normalized(ending))
        assertEquals(
            RepeatRule(RepeatFrequency.DATES, dates = listOf("2026-12-10", "2027-01-04")),
            RepeatRules.normalized(
                draft.copy(frequency = RepeatFrequency.DATES, dates = listOf("2027-01-04", "2026-12-10", "2027-01-04")),
            ),
        )
    }

    @Test fun `a rule that falls on no day is not valid`() {
        val weekly = RepeatRule(RepeatFrequency.WEEKLY)
        val monthly = RepeatRule(RepeatFrequency.MONTHLY)
        val invalid = listOf(weekly, monthly, RepeatRule(RepeatFrequency.DATES))
        val valid = listOf(
            daily, weekly.copy(weekdays = listOf(1)), weekly.copy(afterCompletion = true),
            monthly.copy(monthPattern = MonthPattern.WORKDAY, ordinal = -1), monthly.copy(monthDays = listOf(-1)),
            RepeatRule(RepeatFrequency.YEARLY, month = 11, day = 25),
        )
        for (rule in invalid) assertFalse(RepeatRules.isValid(rule), "$rule")
        for (rule in valid) assertTrue(RepeatRules.isValid(rule), "$rule")
    }

    @Test fun `weekends are skipped only by a rule that counts days`() {
        val monthly = RepeatRule(RepeatFrequency.MONTHLY)
        val allowed = listOf(daily, daily.copy(afterCompletion = true), monthly)
        val refused = listOf(
            monthly.copy(afterCompletion = true), monthly.copy(monthPattern = MonthPattern.WORKDAY),
            RepeatRule(RepeatFrequency.WEEKLY), RepeatRule(RepeatFrequency.YEARLY),
        )
        for (rule in allowed) assertTrue(RepeatRules.allowsSkippingWeekends(rule), "$rule")
        for (rule in refused) assertFalse(RepeatRules.allowsSkippingWeekends(rule), "$rule")
    }
}
