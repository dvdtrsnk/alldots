package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarAgendaPage
import cz.alldots.app.domain.CalendarAgendaRepository
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.SearchCalendar
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.agendaDays
import cz.alldots.app.domain.sharedIds
import cz.alldots.app.domain.withoutShadowedBy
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
 * The [search] asks the personal tenant and every active space. A match of a space opens in its space.
 *
 * A space that [lostSpaces] names leaves the list and the matches with its entries and its name at once; the list is
 * read and the search is asked again.
 */
class CalendarAgendaViewModel internal constructor(
    from: String,
    private val repository: CalendarAgendaRepository,
    private val search: SearchCalendar,
    changes: Flow<Unit> = emptyFlow(),
    lostSpaces: Flow<String> = emptyFlow(),
) : ScreenViewModel<CalendarAgendaState, CalendarAgendaAction, CalendarAgendaEffect>(CalendarAgendaState()) {
    private val first: CalendarDay? = CalendarDay.parse(from)
    private var job: Job? = null
    private var searchJob: Job? = null
    private var cursor: String? = null
    private var entries: List<CalendarEntry> = emptyList()

    /** The names of the spaces a page of the agenda could not be read of. */
    private var unavailable: List<String> = emptyList()

    /** The names of the spaces missing from the search's last answer, by their ids. */
    private var unsearched: Map<String, String> = emptyMap()

    /** The text of the search under way or answered; blank when there is none. */
    private var searchText = ""

    init {
        reloadOnChanges(changes, reading = { job?.takeIf { it.isActive } ?: searchJob }) {
            load()
            askSearchAgain()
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
            publish { it.withAgenda(CalendarAgendaState(CalendarAgendaPhase.ERROR, FailureKind.INVALID_DATA)) }
            return
        }
        publish { it.withAgenda(CalendarAgendaState()) }
        job = viewModelScope.launch {
            val read = answer { repository.page(day, null) }
            ensureActive()
            when (read) {
                is Answer.Done -> show(read.value)
                is Answer.Rejected ->
                    publish { it.withAgenda(CalendarAgendaState(CalendarAgendaPhase.ERROR, read.kind)) }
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
        // An item the person's own tenant and a space both answered, on whichever pages, is listed as the space has it.
        val read = entries + page.entries.filter { it.toAgenda() != null }
        entries = read.withoutShadowedBy(read.sharedIds())
        unavailable = (unavailable + page.unavailableSpaces).distinct()
        publish {
            it.copy(
                phase = CalendarAgendaPhase.CONTENT,
                failure = null,
                days = entries.toDays(),
                hasMore = page.nextCursor != null,
                loadingMore = false,
                moreFailure = null,
            )
        }
    }

    /** Publishes the [next] state with the names of the spaces missing: the search's, or without one the agenda's. */
    private fun publish(next: (CalendarAgendaState) -> CalendarAgendaState) = update { current ->
        val state = next(current)
        val searching = state.searchPhase != CalendarAgendaSearchPhase.IDLE
        state.copy(unavailableSpaces = if (searching) unsearched.values.toList() else unavailable)
    }

    /**
     * The space is gone: its search matches and its name leave the screen, and the agenda is read and the search asked
     * again without it. A search with no match left is shown as under way until it answers.
     */
    private fun dropSpace(spaceId: String) {
        unsearched = unsearched - spaceId
        publish { current ->
            val left = current.matches
                .map { day -> day.copy(entries = day.entries.filterNot { it.spaceId == spaceId }) }
                .filter { it.entries.isNotEmpty() }
            val emptied = current.searchPhase == CalendarAgendaSearchPhase.RESULTS && left.isEmpty()
            current.copy(
                searchPhase = if (emptied) CalendarAgendaSearchPhase.SEARCHING else current.searchPhase,
                matches = left,
            )
        }
        load()
        askSearchAgain()
    }

    private fun startSearch(text: String) {
        searchText = text
        if (text.isBlank()) {
            searchJob?.cancel()
            unsearched = emptyMap()
            publish {
                it.copy(searchPhase = CalendarAgendaSearchPhase.IDLE, searchFailure = null, matches = emptyList())
            }
            return
        }
        askSearch(text, typed = true)
    }

    private fun askSearchAgain() {
        if (searchText.isNotBlank()) askSearch(searchText, typed = false)
    }

    /**
     * Asks the search for [text], superseding the search before it: a [typed] text a moment after the keystroke, with
     * the search shown as under way; a search asked again at once, its matches staying until it answers.
     */
    private fun askSearch(text: String, typed: Boolean) {
        searchJob?.cancel()
        if (typed) publish { it.copy(searchPhase = CalendarAgendaSearchPhase.SEARCHING, searchFailure = null) }
        searchJob = viewModelScope.launch {
            if (typed) delay(SEARCH_DEBOUNCE_MILLIS)
            val found = answer { search(text) }
            ensureActive()
            unsearched = (found as? Answer.Done)?.value?.unavailableSpaces.orEmpty()
            publish {
                when (found) {
                    is Answer.Done -> it.copy(
                        searchPhase = if (found.value.entries.isEmpty()) {
                            CalendarAgendaSearchPhase.EMPTY
                        } else {
                            CalendarAgendaSearchPhase.RESULTS
                        },
                        searchFailure = null,
                        matches = found.value.entries.toDays(),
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

/** The key of an entry: an item of a space is named with its space, so two tenants' items with one id stay two. */
private fun agendaKey(spaceId: String?, id: String): String = spaceId?.let { "$it:$id" } ?: id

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
        key = agendaKey(owner, id),
    )
}
