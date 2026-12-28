package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.core.SearchSubtitleKind
import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val DAY = "2026-12-21"

/** The person's clock is Prague's, the space's an hour less in winter. */
private val TEAM = Space("space-team", SpaceRole.VIEWER, "UTC", "en", SpaceProject("p-space-team", "Team"))

private fun match(id: String?, vararg parts: Pair<SearchSubtitleKind, String>) =
    SearchResult(id, null, null, "Roof", parts.map { SearchSubtitlePart(it.first, it.second, null) }, null, null, null)

private fun dated(id: String, time: Pair<SearchSubtitleKind, String>? = null) =
    match(id, *listOfNotNull(SearchSubtitleKind.DATE to DAY, time).toTypedArray())

/** Answers each kind with what a test sets for it; a kind without an answer is refused. */
private class KindSearch(vararg found: Pair<SearchGroupType, List<SearchResult>>) : SearchRepository {
    private val found = found.toMap()

    override suspend fun search(
        query: String,
        scope: SearchGroupType?,
        perGroupLimit: Int,
    ): RepositoryResult<List<SearchGroup>> {
        val results = found[scope] ?: return RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        return RepositoryResult.Content(listOf(SearchGroup(checkNotNull(scope), results.size, results)))
    }
}

class SearchCalendarTest {
    private var zone: RepositoryResult<CollectionSchema> =
        RepositoryResult.Content(CollectionSchema(DAY, emptyList(), "Europe/Prague"))
    private var zoneReads = 0

    private fun found(
        events: List<SearchResult> = emptyList(),
        tasks: List<SearchResult> = emptyList(),
    ) = KindSearch(SearchGroupType.EVENT to events, SearchGroupType.TASK to tasks)

    private suspend fun answer(
        personal: SearchRepository,
        team: SearchRepository,
        space: Space = TEAM,
    ) = SearchCalendar(
        SearchEverywhere(SearchEverything(personal)) { listOf(SpaceSearch(space, SearchEverything(team))) },
        SpaceZones({ RepositoryResult.Content(listOf(space)) }) {
            zoneReads += 1
            zone
        },
    )("roof")

    private suspend fun content(personal: SearchRepository, team: SearchRepository): CalendarSearchAnswer =
        assertIs<RepositoryResult.Content<CalendarSearchAnswer>>(answer(personal, team)).value

    @Test fun `an entry of a space is on the person's clock and one without a time keeps its day`() = runTest {
        val range = SearchSubtitleKind.TIME_RANGE
        val team = found(
            events = listOf(
                dated("all-day"),
                dated("open-end", SearchSubtitleKind.TIME to "15:00"),
                dated("next-day", range to "23:30-23:45"),
                dated("over-midnight-here", range to "22:30-23:30"),
                dated("over-midnight-there", range to "22:15-00:30"),
                dated("to-midnight", range to "22:00-23:00"),
            ),
            tasks = listOf(dated("task", range to "22:45-23:30")),
        )

        val shown = content(found(listOf(dated("mine", range to "22:15-00:30"))), team).entries

        assertEquals(
            listOf(
                "mine 2026-12-21 2026-12-22 22:15 00:30",
                "all-day 2026-12-21 null null null",
                "open-end 2026-12-21 null 16:00 null",
                "next-day 2026-12-22 null 00:30 00:45",
                "over-midnight-here 2026-12-21 2026-12-22 23:30 00:30",
                "over-midnight-there 2026-12-21 2026-12-22 23:15 01:30",
                "to-midnight 2026-12-21 null 23:00 24:00",
                "task 2026-12-21 null 23:45 24:00",
            ),
            shown.map { "${it.id} ${it.date} ${it.endDate} ${it.timeFrom} ${it.timeTo}" },
        )
        assertEquals(listOf(Tenant.Personal) + List(7) { Tenant.Space(TEAM.id) }, shown.map { it.tenant })
        assertEquals(List(7) { CalendarEntryKind.EVENT } + CalendarEntryKind.TASK, shown.map { it.kind })
    }

    @Test fun `the clock is asked only for a space with a match that has an item and a day`() = runTest {
        zone = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val undated = listOf(match("undated"), match(null, SearchSubtitleKind.DATE to DAY))

        val answer = content(found(listOf(dated("mine"))), found(undated))

        assertEquals(listOf("mine"), answer.entries.map { it.id })
        assertEquals(emptyMap(), answer.unavailableSpaces)
        assertEquals(0, zoneReads)
    }

    @Test fun `a space missing for one kind keeps the other and one without a known clock is left out`() = runTest {
        val eventsOnly = KindSearch(SearchGroupType.EVENT to listOf(dated("review")))
        val named = mapOf(TEAM.id to "Team")
        assertEquals(named, content(found(), eventsOnly).unavailableSpaces)
        assertEquals(listOf("review"), content(found(), eventsOnly).entries.map { it.id })

        zone = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val answer = content(found(listOf(dated("mine"))), found(listOf(dated("review"))))
        assertEquals(named, answer.unavailableSpaces)
        assertEquals(listOf("mine"), answer.entries.map { it.id })
    }

    @Test fun `a failed personal search of either kind fails the answer`() = runTest {
        listOf(SearchGroupType.EVENT, SearchGroupType.TASK).forEach { answered ->
            val personal = KindSearch(answered to listOf(dated("mine")))
            assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), answer(personal, found()))
        }
    }

    @Test fun `an entry found in two tenants is listed once`() = runTest {
        val answer = content(
            found(events = listOf(dated("same"), dated("mine"))),
            found(events = listOf(dated("same"), dated("theirs"))),
        )

        assertEquals(listOf("mine", "same", "theirs"), answer.entries.map { it.id }.sorted())
    }

    @Test fun `a shared project that fails for one kind is named by its project`() = runTest {
        val shared = TEAM.copy(project = SpaceProject("shed", "Shed"))
        val eventsOnly = KindSearch(SearchGroupType.EVENT to listOf(dated("review")))

        val answer = answer(found(), eventsOnly, shared)

        val read = assertIs<RepositoryResult.Content<CalendarSearchAnswer>>(answer).value
        assertEquals(mapOf(TEAM.id to "Shed"), read.unavailableSpaces)
    }
}
