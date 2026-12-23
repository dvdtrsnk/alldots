package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class JournalPeriodTest {
    private val day = CalendarDay(2026, 10, 16)

    @Test fun `period keys are the canonical spelling`() {
        assertEquals("2026", JournalPeriod.containing(JournalPeriodType.YEAR, day).key)
        assertEquals("2026-Q4", JournalPeriod.containing(JournalPeriodType.QUARTER, day).key)
        assertEquals("2026-10", JournalPeriod.containing(JournalPeriodType.MONTH, day).key)
        assertEquals("2026-W42", JournalPeriod.containing(JournalPeriodType.WEEK, day).key)
        assertEquals("2026-10-16", JournalPeriod.containing(JournalPeriodType.DAY, day).key)
    }

    @Test fun `a key names the first day of its period and the period that shows it`() {
        val year = JournalPeriodType.YEAR
        val month = JournalPeriodType.MONTH
        val cases = listOf(
            Triple(JournalPeriod(year, "2026"), CalendarDay(2026, 1, 1), year to CalendarDay(2026, 1, 1)),
            Triple(
                JournalPeriod(JournalPeriodType.QUARTER, "2026-Q4"),
                CalendarDay(2026, 10, 1),
                year to CalendarDay(2026, 1, 1),
            ),
            Triple(JournalPeriod(month, "2026-10"), CalendarDay(2026, 10, 1), month to CalendarDay(2026, 10, 1)),
            Triple(JournalPeriod(JournalPeriodType.DAY, "2026-10-16"), day, JournalPeriodType.DAY to day),
            // A week belongs to the month of its Thursday, as it belongs to that day's year.
            Triple(week("2026-W53"), CalendarDay(2026, 12, 28), month to CalendarDay(2026, 12, 1)),
            Triple(week("2027-W01"), CalendarDay(2027, 1, 4), month to CalendarDay(2027, 1, 1)),
            Triple(week("2020-W01"), CalendarDay(2019, 12, 30), month to CalendarDay(2020, 1, 1)),
        )
        for ((period, first, shownIn) in cases) {
            assertEquals(first, period.firstDay, period.key)
            assertEquals(shownIn, period.shownIn, period.key)
        }
    }

    @Test fun `a key the server does not write names no period`() {
        val wrong = listOf(
            JournalPeriod(JournalPeriodType.YEAR, "0000"),
            JournalPeriod(JournalPeriodType.YEAR, "2026-10"),
            JournalPeriod(JournalPeriodType.YEAR, "10000"),
            JournalPeriod(JournalPeriodType.QUARTER, "2147483647-Q4"),
            JournalPeriod(JournalPeriodType.MONTH, "178956971-01"),
            JournalPeriod(JournalPeriodType.WEEK, "2147483647-W01"),
            JournalPeriod(JournalPeriodType.QUARTER, "2026-Q5"),
            JournalPeriod(JournalPeriodType.MONTH, "2026-13"),
            JournalPeriod(JournalPeriodType.MONTH, "2026-W10"),
            JournalPeriod(JournalPeriodType.DAY, "2026-10"),
            week("2025-W53"),
            week("2026-42"),
            week("nonsense"),
        )
        for (period in wrong) assertNull(period.shownIn, "${period.type} ${period.key}")
    }

    private fun week(key: String) = JournalPeriod(JournalPeriodType.WEEK, key)

    @Test fun `the ISO week follows the year of its Thursday`() {
        assertEquals(IsoWeek(2026, 53), CalendarDay(2027, 1, 1).isoWeek())
        assertEquals(IsoWeek(2025, 1), CalendarDay(2024, 12, 30).isoWeek())
        assertEquals(IsoWeek(2026, 1), CalendarDay(2026, 1, 1).isoWeek())
        assertEquals(IsoWeek(2026, 42), CalendarDay(2026, 10, 12).isoWeek())
    }

    @Test fun `periods start on their first day and end on their last`() {
        assertEquals(CalendarDay(2026, 10, 1), day.startOf(JournalPeriodType.QUARTER))
        assertEquals(CalendarDay(2026, 12, 31), day.endOf(JournalPeriodType.QUARTER))
        assertEquals(CalendarDay(2026, 1, 1), day.startOf(JournalPeriodType.YEAR))
        assertEquals(CalendarDay(2026, 10, 31), day.endOf(JournalPeriodType.MONTH))
        assertEquals(CalendarDay(2026, 10, 12), day.startOf(JournalPeriodType.WEEK))
        assertEquals(CalendarDay(2026, 10, 18), day.endOf(JournalPeriodType.WEEK))
        assertEquals(CalendarDay(2026, 3, 31), CalendarDay(2026, 2, 3).endOf(JournalPeriodType.QUARTER))
        assertEquals(day, day.startOf(JournalPeriodType.DAY))
    }

    @Test fun `the axis marks the path of the selection and today`() {
        val rows = journalAxis(JournalPeriodType.DAY, day, CalendarDay(2026, 10, 17))
        assertEquals(JOURNAL_AXIS_LEVELS, rows.map { it.type })
        rows.forEach { row ->
            assertEquals(1, row.cells.count { it.onPath }, row.type.name)
        }
        val daysRow = rows.last().cells
        assertEquals(day, daysRow.single { it.current }.start)
        assertEquals(CalendarDay(2026, 10, 17), daysRow.single { it.today }.start)
        assertTrue(rows.first().cells.single { it.today }.start.year == 2026)
        assertFalse(rows[1].cells.any { it.current })
    }

    @Test fun `a wider selection has no path below its level`() {
        val rows = journalAxis(JournalPeriodType.MONTH, CalendarDay(2026, 10, 1), day)
        assertEquals(listOf(true, true, false), rows.map { row -> row.cells.any { it.onPath } })
        assertEquals(CalendarDay(2026, 10, 1), rows[1].cells.single { it.current }.start)
    }

    @Test fun `quarters and weeks have no row on the axis`() {
        assertEquals(
            listOf(JournalPeriodType.YEAR, JournalPeriodType.MONTH, JournalPeriodType.DAY),
            JOURNAL_AXIS_LEVELS,
        )
        val rows = journalAxis(JournalPeriodType.YEAR, CalendarDay(2026, 1, 1), day)
        assertEquals(JOURNAL_AXIS_LEVELS, rows.map { it.type })
    }

    @Test fun `every row is a window around the selection`() {
        val rows = journalAxis(JournalPeriodType.MONTH, CalendarDay(2026, 10, 1), day)
        assertEquals((2024..2028).map { CalendarDay(it, 1, 1) }, rows[0].cells.map { it.start })
        assertEquals(60, rows[1].cells.size)
        assertEquals(CalendarDay(2024, 1, 1), rows[2].cells.first().start)
        assertEquals(CalendarDay(2028, 12, 31), rows[2].cells.last().start)
        assertEquals(366 + 365 + 365 + 365 + 366, rows[2].cells.size)
        rows.dropLast(1).forEach { row ->
            assertEquals(rows[2].cells.first().start, row.cells.first().start, row.type.name)
            assertTrue(row.cells.last().start >= CalendarDay(2027, 10, 1), row.type.name)
        }
    }

    @Test fun `the window holds the two years on each side of its anchor and no more`() {
        val around = CalendarDay(2026, 6, 15)
        assertTrue(journalAxisWindowContains(around, CalendarDay(2024, 1, 1)))
        assertTrue(journalAxisWindowContains(around, CalendarDay(2028, 12, 31)))
        assertFalse(journalAxisWindowContains(around, CalendarDay(2023, 12, 31)))
        assertFalse(journalAxisWindowContains(around, CalendarDay(2029, 1, 1)))
    }
}
