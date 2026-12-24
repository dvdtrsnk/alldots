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
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SearchEverywhere
import cz.alldots.app.domain.SearchGroup
import cz.alldots.app.domain.SearchResult
import cz.alldots.app.domain.SpaceClock
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.agendaDays
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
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
 * The search asks the personal tenant and every active space. A match of a space is shown on the person's clock, which
 * [zones] give, and opens in its space.
 *
 * A space that [lostSpaces] names leaves the list and the matches with its entries and its name at once; the list is
 * read and the search is asked again.
 */
class CalendarAgendaViewModel internal constructor(
    from: String,
    private val repository: CalendarAgendaRepository,
    search: SearchEverywhere,
    zones: SpaceZones,
    changes: Flow<Unit> = emptyFlow(),
    lostSpaces: Flow<String> = emptyFlow(),
) : ScreenViewModel<CalendarAgendaState, CalendarAgendaAction, CalendarAgendaEffect>(CalendarAgendaState()) {
    private val calendarSearch = CalendarSearch(search, zones)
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
        reloadOnChanges(changes) {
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
        entries = entries + page.entries.filter { it.toAgenda() != null }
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

    /** Publishes the [next] state with the names of the spaces missing from it: the search's, or without one the agenda's. */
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
            val found = answer { calendarSearch(text) }
            ensureActive()
            unsearched = (found as? Answer.Done)?.value?.unsearched.orEmpty()
            publish {
                when (found) {
                    is Answer.Done -> it.copy(
                        searchPhase = if (found.value.days.isEmpty()) {
                            CalendarAgendaSearchPhase.EMPTY
                        } else {
                            CalendarAgendaSearchPhase.RESULTS
                        },
                        searchFailure = null,
                        matches = found.value.days,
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

/** What a search of the calendar found, by day, and the names of the spaces missing from it by their ids. */
private class CalendarMatches(val days: List<CalendarAgendaDay>, val unsearched: Map<String, String>)

/** Searches the calendars of the person and of every space they are an active member of. */
private class CalendarSearch(private val search: SearchEverywhere, private val zones: SpaceZones) {
    /**
     * The events and the tasks that match [text], by day in date order on the person's clock; a match without a day is
     * in no calendar. A space that fails for one kind is named and keeps its matches of the other; one whose clock is
     * not known is named and left out. A failed personal search fails the answer.
     */
    suspend operator fun invoke(text: String): RepositoryResult<CalendarMatches> {
        val unsearched = mutableMapOf<String, String>()
        val matches = mutableListOf<CalendarMatch>()
        for (scope in listOf(SearchGroupType.EVENT, SearchGroupType.TASK)) {
            when (val found = search(text, scope)) {
                is RepositoryResult.Failure -> return found
                is RepositoryResult.Content -> {
                    found.value.unavailableSpaces.associateTo(unsearched) { it.id to it.name }
                    matches += found.value.groups.flatMap { it.calendarMatches() }
                }
            }
        }
        val clocks = clocksOf(matches.map { it.result.tenant }.toSet())
        matches.map { it.result }.forEach { result ->
            val tenant = result.tenant
            if (tenant is Tenant.Space && tenant !in clocks) unsearched[tenant.id] = result.spaceName.orEmpty()
        }
        val byTime = compareBy<CalendarAgendaEntry> { it.timeFrom != null }.thenBy { it.timeFrom }
        val days = matches.mapNotNull { match -> clocks[match.result.tenant]?.let(match::shown) }
            .groupBy({ it.first }, { it.second })
            .entries
            .sortedBy { it.key }
            .map { (day, list) -> CalendarAgendaDay(day.toString(), list.sortedWith(byTime)) }
        return RepositoryResult.Content(CalendarMatches(days, unsearched))
    }

    /** The clock of each of the [tenants]; a space whose clock is not known has none. */
    private suspend fun clocksOf(tenants: Set<Tenant>): Map<Tenant, SpaceClock> = coroutineScope {
        val clocks = tenants.map { tenant ->
            async {
                tenant to when (tenant) {
                    Tenant.Personal -> SpaceClock.Same
                    is Tenant.Space -> (zones.clockOf(tenant.id) as? RepositoryResult.Content)?.value
                }
            }
        }.awaitAll()
        buildMap { clocks.forEach { (tenant, clock) -> if (clock != null) put(tenant, clock) } }
    }
}

/** A search match that has a day: the item [id] at the [schedule] its tenant answered. */
private class CalendarMatch(
    val result: SearchResult,
    private val id: String,
    private val kind: CalendarAgendaKind,
    private val schedule: CalendarSchedule,
) {
    /** The match as an agenda entry with its day, on the person's clock that [clock] converts to. */
    fun shown(clock: SpaceClock): Pair<CalendarDay, CalendarAgendaEntry> {
        val entryKind = when (kind) {
            CalendarAgendaKind.EVENT -> CalendarEntryKind.EVENT
            CalendarAgendaKind.TASK -> CalendarEntryKind.TASK
        }
        val here = clock.shown(schedule, entryKind)
        val status = result.part(SearchSubtitleKind.STATUS)
        val owner = (result.tenant as? Tenant.Space)?.id
        return here.date to CalendarAgendaEntry(
            id = id,
            kind = kind,
            title = result.title,
            timeFrom = here.timeFrom?.toString(),
            timeTo = here.timeTo?.toString(),
            allDay = here.allDay,
            done = status == CalendarEntry.STATUS_DONE,
            place = result.part(SearchSubtitleKind.PLACE),
            missed = status == CalendarEntry.STATUS_MISSED,
            spaceId = owner,
            key = agendaKey(owner, id),
        )
    }
}

/** Each match of an event or a task group; one without an item or a day is left out. */
private fun SearchGroup.calendarMatches(): List<CalendarMatch> {
    val kind = when (type) {
        SearchGroupType.EVENT -> CalendarAgendaKind.EVENT
        SearchGroupType.TASK -> CalendarAgendaKind.TASK
        SearchGroupType.PROJECT, SearchGroupType.CONTACT, SearchGroupType.JOURNAL, SearchGroupType.FILE,
        SearchGroupType.MAIL, SearchGroupType.CHAT,
        -> return emptyList()
    }
    return results.mapNotNull { result ->
        val id = result.itemId
        val schedule = result.schedule()
        if (id == null || schedule == null) null else CalendarMatch(result, id, kind, schedule)
    }
}

/**
 * The day and the times the subtitle names, `null` without a day; the server's time range is `HH:mm-HH:mm`. It does not
 * name the last day, so an end that is not after the start is one of the next day.
 */
private fun SearchResult.schedule(): CalendarSchedule? {
    val day = part(SearchSubtitleKind.DATE)?.let(CalendarDay::parse) ?: return null
    val range = part(SearchSubtitleKind.TIME_RANGE)?.split('-')
    val from = (range?.getOrNull(0) ?: part(SearchSubtitleKind.TIME))?.let(ClockTime::parse)
    val to = range?.getOrNull(1)?.let(ClockTime::parse)
    val overnight = from != null && to != null && to <= from
    return CalendarSchedule(day, if (overnight) day.plusDays(1) else null, from, to)
}

/** The key of an entry: an item of a space is named with its space, so two tenants' items with one id stay two. */
private fun agendaKey(spaceId: String?, id: String): String = spaceId?.let { "$it:$id" } ?: id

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
        key = agendaKey(owner, id),
    )
}
