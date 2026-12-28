package cz.alldots.app.domain

import cz.alldots.app.core.MonthPattern
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import kotlin.test.Test
import kotlin.test.assertEquals

class RepeatPreviewTest {
    private fun days(rule: RepeatRule, from: String = "2027-01-01", limit: Int = 2) =
        RepeatPreview.days(rule, from, limit)

    @Test fun `a series starts on the first day of its own on or after the task's day`() {
        val workdays = RepeatRule(RepeatFrequency.WEEKLY, weekdays = listOf(5, 1, 2, 3, 4))
        assertEquals(listOf("2026-12-07", "2026-12-08"), days(workdays, "2026-12-05"))
        val everyOtherWeek = RepeatRule(RepeatFrequency.WEEKLY, interval = 2, weekdays = listOf(1, 3))
        assertEquals(listOf("2027-01-06", "2027-01-18", "2027-01-20"), days(everyOtherWeek, "2027-01-05", 3))
        val everyThirdDay = RepeatRule(RepeatFrequency.DAILY, interval = 3)
        assertEquals(listOf("2026-12-30", "2027-01-02"), days(everyThirdDay, "2026-12-30"))
    }

    @Test fun `every pattern of a month`() {
        val monthly = RepeatRule(RepeatFrequency.MONTHLY)
        val weekday = monthly.copy(monthPattern = MonthPattern.WEEKDAY)
        val workday = monthly.copy(monthPattern = MonthPattern.WORKDAY)
        val cases = listOf(
            monthly.copy(monthDays = listOf(20, 15)) to listOf("2027-01-15", "2027-01-20"),
            monthly.copy(monthDays = listOf(-1)) to listOf("2027-01-31", "2027-02-28"),
            monthly.copy(monthDays = listOf(31)) to listOf("2027-01-31", "2027-03-31"),
            weekday.copy(ordinal = 2, weekday = 3) to listOf("2027-01-13", "2027-02-10"),
            weekday.copy(ordinal = -1, weekday = 5) to listOf("2027-01-29", "2027-02-26"),
            weekday.copy(ordinal = 5, weekday = 5) to listOf("2027-01-29", "2027-04-30"),
            workday.copy(ordinal = 1) to listOf("2027-01-01", "2027-02-01"),
            workday.copy(ordinal = -1) to listOf("2027-01-29", "2027-02-26"),
        )
        for ((rule, expected) in cases) assertEquals(expected, days(rule), "$rule")
    }

    @Test fun `a year keeps to its month and interval however far apart its days are`() {
        val yearly = RepeatRule(RepeatFrequency.YEARLY, month = 3, day = 8)
        assertEquals(listOf("2027-03-08", "2028-03-08"), days(yearly))
        assertEquals(listOf("2027-03-08", "2037-03-08", "2047-03-08"), days(yearly.copy(interval = 10), limit = 3))
        assertEquals(listOf("2028-03-08"), days(yearly, "2027-03-09", 1))
        val firstMonday = RepeatRule(RepeatFrequency.YEARLY, ordinal = 1, weekday = 1, month = 3)
        assertEquals(listOf("2027-03-01", "2028-03-06"), days(firstMonday))
        val leapDay = RepeatRule(RepeatFrequency.YEARLY, month = 2, day = 29)
        assertEquals(listOf("2028-02-29", "2032-02-29"), days(leapDay))
    }

    @Test fun `a rule after completion goes on from each day and skips weekends to Monday`() {
        val floating = RepeatRule(RepeatFrequency.DAILY, afterCompletion = true, skipWeekends = true)
        assertEquals(listOf("2026-12-07", "2026-12-08"), days(floating, "2026-12-05"))
        assertEquals(listOf("2026-12-11", "2026-12-14"), days(floating, "2026-12-11"))
        val periods = listOf(
            RepeatFrequency.WEEKLY to "2027-02-14",
            RepeatFrequency.MONTHLY to "2027-03-31",
            RepeatFrequency.YEARLY to "2029-01-31",
        )
        for ((frequency, next) in periods) {
            val rule = RepeatRule(frequency, interval = 2, afterCompletion = true)
            assertEquals(listOf("2027-01-31", next), days(rule, "2027-01-31"), "$frequency")
        }
    }

    @Test fun `the days end with the series`() {
        val daily = RepeatRule(RepeatFrequency.DAILY)
        assertEquals(listOf("2027-01-01", "2027-01-04"), days(daily.copy(skipWeekends = true, count = 2), limit = 5))
        assertEquals(listOf("2027-01-01", "2027-01-02"), days(daily.copy(until = "2027-01-02"), limit = 5))
        val dates = RepeatRule(RepeatFrequency.DATES, dates = listOf("2027-02-01", "2026-12-10", "2027-01-31"))
        assertEquals(listOf("2027-01-31", "2027-02-01"), days(dates, limit = 5))
    }

    @Test fun `a rule that falls on no day and a start that is no day give none`() {
        val sundays = RepeatRule(RepeatFrequency.DAILY, interval = 7, skipWeekends = true)
        assertEquals(emptyList(), days(sundays, "2027-01-03"))
        assertEquals(emptyList(), days(RepeatRule(RepeatFrequency.WEEKLY)))
        assertEquals(emptyList(), days(RepeatRule(RepeatFrequency.DAILY), "someday"))
    }
}
