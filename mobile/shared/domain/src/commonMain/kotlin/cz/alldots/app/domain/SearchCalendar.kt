package cz.alldots.app.domain

import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.core.SearchSubtitleKind
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

/**
 * What a search of the calendar found: the [entries], in no order of time, and the names of the spaces missing from
 * them by their ids. An entry holds only what a search result names, so it has no calendar and no version, and nothing
 * is written with it.
 */
data class CalendarSearchAnswer(val entries: List<CalendarEntry>, val unavailableSpaces: Map<String, String>)

/**
 * Searches the events and the tasks of the person and of every space they are an active member of, once for each of the
 * two kinds. An entry of a space is on the person's clock, which [zones] give; a match without a day is in no calendar.
 *
 * A space that fails for one kind is named and keeps its matches of the other; one that has a match with a day and
 * whose clock is not known is named and left out. A failed personal search fails the answer.
 */
class SearchCalendar(private val search: SearchEverywhere, private val zones: SpaceZones) {
    suspend operator fun invoke(text: String): RepositoryResult<CalendarSearchAnswer> {
        val unavailable = mutableMapOf<String, String>()
        val matches = mutableListOf<Pair<SearchResult, CalendarEntry>>()
        for ((scope, kind) in SEARCHED_KINDS) {
            when (val found = search(text, scope)) {
                is RepositoryResult.Failure -> return found
                is RepositoryResult.Content -> {
                    found.value.unavailableSpaces.associateTo(unavailable) { it.id to it.project.name }
                    matches += found.value.groups.filter { it.type == scope }.flatMap { it.results }
                        .mapNotNull { result -> result.calendarEntry(kind)?.let { result to it } }
                }
            }
        }
        val clocks = clocksOf(matches.map { (_, entry) -> entry.tenant }.toSet())
        val entries = matches.mapNotNull { (result, entry) ->
            val tenant = entry.tenant
            val clock = clocks[tenant]
            if (clock == null && tenant is Tenant.Space) unavailable[tenant.id] = result.spaceName.orEmpty()
            clock?.shown(entry)
        }
        return RepositoryResult.Content(CalendarSearchAnswer(entries, unavailable))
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

    private companion object {
        val SEARCHED_KINDS = listOf(
            SearchGroupType.EVENT to CalendarEntryKind.EVENT,
            SearchGroupType.TASK to CalendarEntryKind.TASK,
        )
    }
}

/** The match as an entry of [kind] on its tenant's clock, `null` without an item or a day. */
private fun SearchResult.calendarEntry(kind: CalendarEntryKind): CalendarEntry? {
    val id = itemId
    val schedule = schedule()
    if (id == null || schedule == null) return null
    return CalendarEntry(
        id = id,
        kind = kind,
        title = title,
        calendarId = null,
        date = schedule.date,
        endDate = schedule.endDate,
        timeFrom = schedule.timeFrom,
        timeTo = schedule.timeTo,
        effectiveTo = schedule.timeTo,
        allDay = schedule.allDay,
        status = part(SearchSubtitleKind.STATUS),
        place = part(SearchSubtitleKind.PLACE),
        readOnly = true,
        version = null,
        tenant = tenant,
    )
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

private fun SearchResult.part(kind: SearchSubtitleKind): String? = subtitle.firstOrNull { it.kind == kind }?.value
