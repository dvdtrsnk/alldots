package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.core.SearchSubtitleKind
import cz.alldots.app.domain.CalendarAgendaPage
import cz.alldots.app.domain.CalendarAgendaRepository
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SearchEverything
import cz.alldots.app.domain.SearchGroup
import cz.alldots.app.domain.SearchResult
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.agendaDays
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * The calendar as a list: the stored events and tasks from [from] (`YYYY-MM-DD`) on, by day, a page at a time. A
 * retry supersedes the reads before it, and a page that comes after it is not shown. A [from] that is no day is
 * invalid data, and nothing is read.
 *
 * A search asks the server's search for the events and the tasks whose text holds it, wherever they are in time, a
 * moment after the last keystroke; a newer text supersedes the search before it, and a blank one ends the search. A
 * write in the window reads the agenda again and asks the search again for the same text at once, keeping its matches
 * shown until the new ones come, so a task done from the matches shows as done.
 *
 * A space that [lostSpaces] names leaves the list with its entries at once, and the list is read again.
 */
class CalendarAgendaViewModel internal constructor(
    from: String,
    private val repository: CalendarAgendaRepository,
    private val search: SearchEverything,
    changes: Flow<Unit> = emptyFlow(),
    lostSpaces: Flow<String> = emptyFlow(),
) : ScreenViewModel<CalendarAgendaState, CalendarAgendaAction, CalendarAgendaEffect>(CalendarAgendaState()) {
    private val first: CalendarDay? = CalendarDay.parse(from)
    private var job: Job? = null
    private var searchJob: Job? = null
    private var cursor: String? = null
    private var entries: List<CalendarEntry> = emptyList()
    private var unavailable: List<String> = emptyList()

    /** The text of the search under way or answered; blank when there is none. */
    private var searchText = ""

    init {
        reloadOnChanges(changes) {
            load()
            if (searchText.isNotBlank()) askSearch(searchText, typed = false)
        }
        viewModelScope.launch { lostSpaces.collect(::dropSpace) }
        load()
    }

    override fun onAction(action: CalendarAgendaAction) {
        if (isClosed) return
        when (action) {
            CalendarAgendaAction.Retry -> load()
            CalendarAgendaAction.LoadMore -> loadMore()
            is CalendarAgendaAction.Search -> startSearch(action.text)
            is CalendarAgendaAction.Open -> open(action.key)
        }
    }

    private fun load() {
        job?.cancel()
        cursor = null
        entries = emptyList()
        unavailable = emptyList()
        val day = first
        if (day == null) {
            update { it.withAgenda(CalendarAgendaState(CalendarAgendaPhase.ERROR, FailureKind.INVALID_DATA)) }
            return
        }
        update { it.withAgenda(CalendarAgendaState()) }
        job = viewModelScope.launch {
            val read = answer { repository.page(day, null) }
            ensureActive()
            when (read) {
                is Answer.Done -> show(read.value)
                is Answer.Rejected ->
                    update { it.withAgenda(CalendarAgendaState(CalendarAgendaPhase.ERROR, read.kind)) }
            }
        }
    }

    private fun loadMore() {
        val next = cursor
        val day = first
        val current = state.value
        val idle = !current.loadingMore && current.phase == CalendarAgendaPhase.CONTENT
        if (next == null || day == null || !idle) return
        update { it.copy(loadingMore = true, moreFailure = null) }
        job = viewModelScope.launch {
            val read = answer { repository.page(day, next) }
            ensureActive()
            when (read) {
                is Answer.Done -> show(read.value)
                is Answer.Rejected -> update { it.copy(loadingMore = false, moreFailure = Failed(read.kind)) }
            }
        }
    }

    private fun show(page: CalendarAgendaPage) {
        cursor = page.nextCursor
        entries = entries + page.entries.filter { it.toAgenda() != null }
        unavailable = (unavailable + page.unavailableSpaces).distinct()
        update {
            it.copy(
                phase = CalendarAgendaPhase.CONTENT,
                failure = null,
                days = entries.toDays(),
                hasMore = page.nextCursor != null,
                loadingMore = false,
                moreFailure = null,
                unavailableSpaces = unavailable,
            )
        }
    }

    /** The space is gone: what was read of it leaves the list, and the list is read again without it. */
    private fun dropSpace(spaceId: String) {
        val owner = Tenant.Space(spaceId)
        entries = entries.filterNot { it.tenant == owner }
        update { current ->
            current.copy(
                days = entries.toDays(),
                matches = current.matches
                    .map { day -> day.copy(entries = day.entries.filterNot { it.spaceId == spaceId }) }
                    .filter { it.entries.isNotEmpty() },
            )
        }
        load()
    }

    private fun startSearch(text: String) {
        searchText = text
        if (text.isBlank()) {
            searchJob?.cancel()
            update {
                it.copy(searchPhase = CalendarAgendaSearchPhase.IDLE, searchFailure = null, matches = emptyList())
            }
            return
        }
        askSearch(text, typed = true)
    }

    /**
     * Asks the search for [text], superseding the search before it: a [typed] text a moment after the keystroke, with
     * the search shown as under way; a search asked again after a write at once, its matches staying until it answers.
     */
    private fun askSearch(text: String, typed: Boolean) {
        searchJob?.cancel()
        if (typed) update { it.copy(searchPhase = CalendarAgendaSearchPhase.SEARCHING, searchFailure = null) }
        searchJob = viewModelScope.launch {
            if (typed) delay(SEARCH_DEBOUNCE_MILLIS)
            val found = answer { searchCalendar(text) }
            ensureActive()
            update {
                when (found) {
                    is Answer.Done -> it.copy(
                        searchPhase = if (found.value.isEmpty()) {
                            CalendarAgendaSearchPhase.EMPTY
                        } else {
                            CalendarAgendaSearchPhase.RESULTS
                        },
                        searchFailure = null,
                        matches = found.value,
                    )
                    is Answer.Rejected -> it.copy(
                        searchPhase = CalendarAgendaSearchPhase.ERROR,
                        searchFailure = found.kind,
                        matches = emptyList(),
                    )
                }
            }
        }
    }

    /** The events and the tasks that match [text], by day in date order; a match without a day is in no calendar. */
    private suspend fun searchCalendar(text: String): RepositoryResult<List<CalendarAgendaDay>> {
        val groups = mutableListOf<SearchGroup>()
        for (scope in listOf(SearchGroupType.EVENT, SearchGroupType.TASK)) {
            when (val found = search(text, scope)) {
                is RepositoryResult.Failure -> return found
                is RepositoryResult.Content -> groups += found.value
            }
        }
        val byTime = compareBy<CalendarAgendaEntry> { it.timeFrom != null }.thenBy { it.timeFrom }
        val days = groups.flatMap { it.matchesByDay() }
            .groupBy({ it.first }, { it.second })
            .entries
            .sortedBy { it.key }
            .map { (day, list) -> CalendarAgendaDay(day, list.sortedWith(byTime)) }
        return RepositoryResult.Content(days)
    }

    private fun open(key: String) {
        val entry = entries.mapNotNull { it.toAgenda() }.firstOrNull { it.key == key }
            ?: state.value.matches.firstNotNullOfOrNull { day -> day.entries.firstOrNull { it.key == key } }
            ?: return
        emit(CalendarAgendaEffect.OpenDetails(entry.kind, entry.id, entry.spaceId))
    }
}

private const val SEARCH_DEBOUNCE_MILLIS = 250L

private fun List<CalendarEntry>.toDays(): List<CalendarAgendaDay> = agendaDays().map { (day, list) ->
    CalendarAgendaDay(day.toString(), list.mapNotNull { it.toAgenda() })
}

/** [agenda] with the search of [this] kept. */
private fun CalendarAgendaState.withAgenda(agenda: CalendarAgendaState): CalendarAgendaState =
    agenda.copy(searchPhase = searchPhase, searchFailure = searchFailure, matches = matches)

/** Each match of an event or a task group with its day (`YYYY-MM-DD`); one without an item or a day is left out. */
private fun SearchGroup.matchesByDay(): List<Pair<String, CalendarAgendaEntry>> {
    val agendaKind = when (type) {
        SearchGroupType.EVENT -> CalendarAgendaKind.EVENT
        SearchGroupType.TASK -> CalendarAgendaKind.TASK
        SearchGroupType.PROJECT, SearchGroupType.CONTACT, SearchGroupType.JOURNAL, SearchGroupType.FILE,
        SearchGroupType.MAIL, SearchGroupType.CHAT,
        -> return emptyList()
    }
    return results.mapNotNull { it.toAgendaMatch(agendaKind) }
}

/**
 * A search match as an agenda entry on its day; the server's time range is `HH:mm-HH:mm`, and its status part names
 * a task that is no longer open, of which the agenda marks done and missed as its own entries do.
 */
private fun SearchResult.toAgendaMatch(kind: CalendarAgendaKind): Pair<String, CalendarAgendaEntry>? {
    val id = itemId
    val day = part(SearchSubtitleKind.DATE)?.let(CalendarDay::parse)
    if (id == null || day == null) return null
    val range = part(SearchSubtitleKind.TIME_RANGE)?.split('-')
    val timeFrom = range?.getOrNull(0) ?: part(SearchSubtitleKind.TIME)
    val status = part(SearchSubtitleKind.STATUS)
    val entry = CalendarAgendaEntry(
        id = id,
        kind = kind,
        title = title,
        timeFrom = timeFrom,
        timeTo = range?.getOrNull(1),
        allDay = timeFrom == null,
        done = status == CalendarEntry.STATUS_DONE,
        place = part(SearchSubtitleKind.PLACE),
        missed = status == CalendarEntry.STATUS_MISSED,
    )
    return day.toString() to entry
}

private fun SearchResult.part(kind: SearchSubtitleKind): String? = subtitle.firstOrNull { it.kind == kind }?.value

/** An event or a task as the agenda shows it; the agenda has no derived entries, and any other kind is left out. */
private fun CalendarEntry.toAgenda(): CalendarAgendaEntry? {
    val agendaKind = when (kind) {
        CalendarEntryKind.EVENT -> CalendarAgendaKind.EVENT
        CalendarEntryKind.TASK -> CalendarAgendaKind.TASK
        else -> return null
    }
    val owner = (tenant as? Tenant.Space)?.id
    return CalendarAgendaEntry(
        id = id,
        kind = agendaKind,
        title = title,
        timeFrom = timeFrom?.toString(),
        timeTo = timeTo?.toString(),
        allDay = allDay,
        done = isDone,
        place = place,
        missed = isMissed,
        spaceId = owner,
        key = owner?.let { "$it:$id" } ?: id,
    )
}
