package cz.alldots.app.presentation

import cz.alldots.app.domain.JournalAxisCell
import cz.alldots.app.domain.JournalAxisRow
import cz.alldots.app.domain.quarter

internal fun List<JournalAxisRow>.toState(): List<JournalAxisRowState> = map { row ->
    JournalAxisRowState(kind = row.type.toKind(), cells = row.cells.map { it.toState() })
}

internal fun JournalAxisCell.toState() = JournalAxisCellState(
    kind = type.toKind(),
    start = start.toString(),
    year = start.year,
    quarter = start.quarter(),
    month = start.month,
    day = start.day,
    weekday = start.isoDayOfWeek,
    onPath = onPath,
    current = current,
    today = today,
)
