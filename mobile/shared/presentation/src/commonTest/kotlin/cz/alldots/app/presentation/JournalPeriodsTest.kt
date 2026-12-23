package cz.alldots.app.presentation

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class JournalPeriodsTest {
    @Test fun `a selection names its page`() {
        val pages = listOf(
            JournalSelection(JournalPeriodKind.DAY, "2026-10-16") to "2026-10-16",
            JournalSelection(JournalPeriodKind.MONTH, "2026-10-01") to "2026-10",
            JournalSelection(JournalPeriodKind.YEAR, "2026-01-01") to "2026",
        )
        for ((selection, period) in pages) {
            assertEquals(JournalPageRef(selection.kind, period), JournalPeriods.page(selection))
        }
        assertNull(JournalPeriods.page(JournalSelection(JournalPeriodKind.DAY, "")))
    }

    @Test fun `a year past the window of the axis is marked as the ones inside it are`() {
        val day = JournalSelection(JournalPeriodKind.DAY, "2030-10-16")
        val holds = JournalPeriods.axisYear(2030, day, "2031-01-05")
        assertEquals("2030-01-01", holds?.start)
        assertEquals(listOf(true, false, false), holds?.run { listOf(onPath, current, today) })
        val year = JournalSelection(JournalPeriodKind.YEAR, "2030-01-01")
        assertEquals(true, JournalPeriods.axisYear(2030, year, "2031-01-05")?.current)
        val next = JournalPeriods.axisYear(2031, day, "2031-01-05")
        assertEquals(listOf(false, false, true), next?.run { listOf(onPath, current, today) })
        for (outside in listOf(0, 10_000)) assertNull(JournalPeriods.axisYear(outside, day, "2031-01-05"))
    }
}
