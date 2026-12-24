package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.startOf

private const val MONTHS_IN_YEAR = 12
private const val DAYS_IN_WEEK = 7
private const val MONTHS_IN_QUARTER = 3

/** Used when the host passes a day that is not `YYYY-MM-DD`; the first answer of the server then names today. */
internal val JOURNAL_FALLBACK_DAY = CalendarDay(2000, 1, 1)

/** The kind and the start of the period [move] selects, or `null` for a page that names none. */
internal fun JournalState.target(move: JournalAction.Move): Pair<JournalPeriodKind, String>? = when (move) {
    is JournalAction.Select -> move.kind to move.start
    is JournalAction.OpenPage -> JournalPeriod(move.ref.kind.toType(), move.ref.period).shownIn
        ?.let { (type, start) -> type.toKind() to start.toString() }
    JournalAction.GoToday -> JournalPeriodKind.DAY to today
    is JournalAction.Turn -> selection.kind to selection.shifted(move.steps).toString()
}

/** The period after the selected one and the one before it, of the same kind. */
internal fun JournalSelection.neighbours(): List<JournalPeriod> =
    neighbourStarts().map { day -> JournalPeriod.containing(kind.toType(), day) }

/** The first days of the period after the selected one and of the one before it, of the same kind. */
internal fun JournalSelection.neighbourStarts(): List<CalendarDay> = listOf(shifted(1), shifted(-1))

/** The first day of the period of the selected kind [steps] periods after the selected one, before it when negative. */
internal fun JournalSelection.shifted(steps: Int): CalendarDay {
    val type = kind.toType()
    val start = (CalendarDay.parse(start) ?: JOURNAL_FALLBACK_DAY).startOf(type)
    return when (type) {
        JournalPeriodType.DAY -> start.plusDays(steps)
        JournalPeriodType.WEEK -> start.plusDays(steps * DAYS_IN_WEEK)
        JournalPeriodType.MONTH -> start.plusMonths(steps)
        JournalPeriodType.QUARTER -> start.plusMonths(steps * MONTHS_IN_QUARTER)
        JournalPeriodType.YEAR -> start.plusMonths(steps * MONTHS_IN_YEAR)
    }
}

internal fun JournalSelection.toPeriod(): JournalPeriod {
    val day = CalendarDay.parse(start) ?: JOURNAL_FALLBACK_DAY
    return JournalPeriod.containing(kind.toType(), day)
}
