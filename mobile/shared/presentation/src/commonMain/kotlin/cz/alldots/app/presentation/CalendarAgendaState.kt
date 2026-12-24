package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind

enum class CalendarAgendaKind { EVENT, TASK }

/**
 * One stored event or task of the agenda. [timeFrom] and [timeTo] are `HH:mm`, both `null` for an all-day entry;
 * [done] is a finished task, [missed] an occurrence of a repeating task that was not done on its day. [spaceId] is
 * the shared space the entry is in, `null` for the person's own; [key] starts with it, so two tenants' entries never
 * share one.
 */
data class CalendarAgendaEntry(
    val id: String,
    val kind: CalendarAgendaKind,
    val title: String,
    val timeFrom: String?,
    val timeTo: String?,
    val allDay: Boolean,
    val done: Boolean,
    val place: String?,
    val missed: Boolean = false,
    val spaceId: String? = null,
    val key: String = id,
)

/** The entries of one day, `YYYY-MM-DD`, in time order. */
data class CalendarAgendaDay(val day: String, val entries: List<CalendarAgendaEntry>)

enum class CalendarAgendaPhase { LOADING, CONTENT, ERROR }

/** Where a search of the whole calendar is: none typed, under way, answered with or without matches, or failed. */
enum class CalendarAgendaSearchPhase { IDLE, SEARCHING, RESULTS, EMPTY, ERROR }

/**
 * The agenda: what is stored from a day on, by day. [hasMore] while the server has a further page; [loadingMore]
 * while it is read; [moreFailure] says why the last further page was not read, the days already shown stay.
 *
 * A search looks through the whole calendar of the person and of their spaces, before the agenda's first day too:
 * [matches] are the events and tasks whose text holds it, by day in date order, and [searchFailure] says why the last
 * search failed.
 *
 * [unavailableSpaces] are the names of the spaces missing from what is shown: without a search those with a page of the
 * agenda that could not be read, else those the last answered search could not ask for a kind or whose clock is not
 * known, also when nothing was found. A failed search names none.
 */
data class CalendarAgendaState(
    val phase: CalendarAgendaPhase = CalendarAgendaPhase.LOADING,
    val failure: FailureKind? = null,
    val days: List<CalendarAgendaDay> = emptyList(),
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    val moreFailure: Failed? = null,
    val searchPhase: CalendarAgendaSearchPhase = CalendarAgendaSearchPhase.IDLE,
    val searchFailure: FailureKind? = null,
    val matches: List<CalendarAgendaDay> = emptyList(),
    val unavailableSpaces: List<String> = emptyList(),
)

sealed interface CalendarAgendaAction {
    /** Reads the agenda again from its first day. */
    data object Retry : CalendarAgendaAction

    /** Reads the next page, unless there is none or one is being read. */
    data object LoadMore : CalendarAgendaAction

    /** Searches the whole calendar for [text]; a blank text ends the search. */
    data class Search(val text: String) : CalendarAgendaAction

    /** Opens the entry with [key] of the agenda or of the search's matches in Podrobnosti. */
    data class Open(val key: String) : CalendarAgendaAction
}

sealed interface CalendarAgendaEffect {
    /** [spaceId] is the space the entry is in, `null` for the person's own. */
    data class OpenDetails(val kind: CalendarAgendaKind, val id: String, val spaceId: String? = null) :
        CalendarAgendaEffect
}
