package cz.alldots.app.domain

/**
 * A page of the agenda: the stored events and tasks from a day on, and the cursor of the next page, `null` at its
 * end. [unavailableSpaces] are the names of the spaces whose page could not be read; their entries are left out.
 */
data class CalendarAgendaPage(
    val entries: List<CalendarEntry>,
    val nextCursor: String?,
    val unavailableSpaces: List<String> = emptyList(),
)

/** The agenda of the calendar: what is stored from a day on, in time order, a page at a time. */
interface CalendarAgendaRepository {
    /** The page that starts at [cursor], or at [from] when [cursor] is `null`. */
    suspend fun page(from: CalendarDay, cursor: String?): RepositoryResult<CalendarAgendaPage>
}

/** The agenda's entries by day, the days in date order: on each day the entries without a time first, then by start. */
fun List<CalendarEntry>.agendaDays(): List<Pair<CalendarDay, List<CalendarEntry>>> {
    val byTime = compareBy<CalendarEntry> { it.timeFrom != null }.thenBy { it.timeFrom?.minutes }
    return groupBy { it.date }.entries.sortedBy { it.key }.map { (day, entries) -> day to entries.sortedWith(byTime) }
}
