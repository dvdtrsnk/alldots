package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.journalAxisYear
import cz.alldots.app.domain.startOf

private const val LAST_YEAR = 9_999

/** What a screen of the diary asks about periods outside the state it shows. */
object JournalPeriods {
    /** The page of [selection]; `null` for a start that is no day. */
    fun page(selection: JournalSelection): JournalPageRef? = CalendarDay.parse(selection.start)
        ?.let { JournalPageRef(selection.kind, JournalPeriod.containing(selection.kind.toType(), it).key) }

    /**
     * The cell of [year] on the row of years, past the window [JournalState.axis] holds, for the diary that shows
     * [selection] on the day [today]; `null` for a year that is not written with four digits.
     */
    fun axisYear(year: Int, selection: JournalSelection, today: String): JournalAxisCellState? {
        val type = selection.kind.toType()
        val start = CalendarDay.parse(selection.start)?.startOf(type)
        val todayDay = CalendarDay.parse(today)
        if (year !in 1..LAST_YEAR || start == null || todayDay == null) return null
        return journalAxisYear(year, type, start, todayDay).toState()
    }
}
