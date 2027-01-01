package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.core.SearchSubtitleKind
import cz.alldots.app.domain.CalendarAgendaPage
import cz.alldots.app.domain.CalendarAgendaRepository
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SearchCalendar
import cz.alldots.app.domain.SearchEverything
import cz.alldots.app.domain.SearchEverywhere
import cz.alldots.app.domain.SearchGroup
import cz.alldots.app.domain.SearchRepository
import cz.alldots.app.domain.SearchResult
import cz.alldots.app.domain.SearchSubtitlePart
import cz.alldots.app.domain.SpaceZones
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun agendaEntry(id: String, kind: CalendarEntryKind, day: CalendarDay, from: String? = null) = CalendarEntry(
    id = id,
    kind = kind,
    title = id.uppercase(),
    calendarId = "c",
    date = day,
    endDate = null,
    timeFrom = from?.let { ClockTime.parse(it) },
    timeTo = null,
    effectiveTo = null,
    allDay = from == null,
    status = if (id == "done") CalendarEntry.STATUS_DONE else null,
    place = null,
    readOnly = false,
    version = "1",
)

private val AGENDA_MONDAY = CalendarDay(2026, 11, 16)
private val AGENDA_TUESDAY = CalendarDay(2026, 11, 17)

/** Agenda pages a test answers by cursor; every read is recorded. */
private class ScriptedAgenda : CalendarAgendaRepository {
    val reads = mutableListOf<Pair<CalendarDay, String?>>()
    var onPage: suspend (String?) -> RepositoryResult<CalendarAgendaPage> = { cursor ->
        when (cursor) {
            null -> RepositoryResult.Content(
                CalendarAgendaPage(
                    listOf(
                        agendaEntry("done", CalendarEntryKind.TASK, AGENDA_MONDAY),
                        agendaEntry("e1", CalendarEntryKind.EVENT, AGENDA_MONDAY, "14:00"),
                        agendaEntry("b1", CalendarEntryKind.BIRTHDAY, AGENDA_MONDAY),
                    ),
                    "next",
                ),
            )
            else -> RepositoryResult.Content(
                CalendarAgendaPage(listOf(agendaEntry("e2", CalendarEntryKind.EVENT, AGENDA_TUESDAY, "09:00")), null),
            )
        }
    }

    override suspend fun page(from: CalendarDay, cursor: String?): RepositoryResult<CalendarAgendaPage> {
        heldBack()?.let { return it }
        reads += from to cursor
        return onPage(cursor)
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class CalendarAgendaViewModelTest : MainDispatcherTest() {
    private val agenda = ScriptedAgenda()

    private val search = ScriptedCalendarSearch()

    /** The person has no space, so a search that asks for a zone fails. */
    private val noZones = SpaceZones({ error("No space is asked for") }, { error("No zone is asked for") })
    private val searchCalendar = SearchCalendar(SearchEverywhere(SearchEverything(search)), noZones)

    private fun viewModel(from: String = "2026-11-16") =
        CalendarAgendaViewModel(from, agenda, searchCalendar)

    private fun followingViewModel(changes: Flow<Unit>) =
        CalendarAgendaViewModel("2026-11-16", agenda, searchCalendar, changes)

    @Test fun `the first page shows its events and tasks by day`() = runTest(dispatcher) {
        val vm = viewModel()
        assertEquals(CalendarAgendaPhase.LOADING, vm.state.value.phase)
        runCurrent()
        val state = vm.state.value
        assertEquals(CalendarAgendaPhase.CONTENT, state.phase)
        assertEquals(listOf<Pair<CalendarDay, String?>>(AGENDA_MONDAY to null), agenda.reads)
        val monday = state.days.single()
        assertEquals("2026-11-16", monday.day)
        assertEquals(listOf("done", "e1"), monday.entries.map { it.id }, "Derived entries are not in the agenda")
        assertTrue(monday.entries[0].done)
        assertTrue(monday.entries[0].allDay)
        assertEquals("14:00", monday.entries[1].timeFrom)
        assertEquals(CalendarAgendaKind.EVENT, monday.entries[1].kind)
        assertTrue(state.hasMore)
        vm.close()
    }

    @Test fun `a day lists what has no time first and the rest by time whatever it is`() = runTest(dispatcher) {
        agenda.onPage = {
            RepositoryResult.Content(
                CalendarAgendaPage(
                    listOf(
                        agendaEntry("late", CalendarEntryKind.EVENT, AGENDA_MONDAY, "18:00"),
                        agendaEntry("reminder", CalendarEntryKind.TASK, AGENDA_MONDAY, "14:45"),
                        agendaEntry("early", CalendarEntryKind.EVENT, AGENDA_MONDAY, "08:00"),
                        agendaEntry("open", CalendarEntryKind.TASK, AGENDA_MONDAY),
                    ),
                    null,
                ),
            )
        }
        val vm = viewModel()
        runCurrent()
        assertEquals(listOf("open", "early", "reminder", "late"), vm.state.value.days.single().entries.map { it.id })
        vm.close()
    }

    @Test fun `a missed task stored or a day its series passed over is marked missed in the agenda`() =
        runTest(dispatcher) {
            val missed = { id: String, seriesId: String? ->
                agendaEntry(id, CalendarEntryKind.TASK, AGENDA_MONDAY).copy(
                    status = CalendarEntry.STATUS_MISSED,
                    seriesId = seriesId,
                    occurrenceDate = seriesId?.let { AGENDA_MONDAY },
                    readOnly = seriesId != null,
                )
            }
            agenda.onPage = {
                RepositoryResult.Content(
                    CalendarAgendaPage(
                        listOf(
                            missed("stored", null),
                            missed("s1@2026-11-16", "s1"),
                            agendaEntry("open", CalendarEntryKind.TASK, AGENDA_MONDAY),
                            agendaEntry("done", CalendarEntryKind.TASK, AGENDA_MONDAY),
                        ),
                        null,
                    ),
                )
            }
            val vm = viewModel()
            runCurrent()
            val marks = vm.state.value.days.single().entries.associate { it.id to (it.missed to it.done) }
            assertEquals(
                mapOf(
                    "stored" to (true to false),
                    "s1@2026-11-16" to (true to false),
                    "open" to (false to false),
                    "done" to (false to true),
                ),
                marks,
            )
            vm.close()
        }

    @Test fun `a search match of a done task is marked done and of a missed task missed as in the agenda`() =
        runTest(dispatcher) {
            val status = { value: String -> SearchSubtitlePart(SearchSubtitleKind.STATUS, value, null) }
            search.groups = mapOf(
                SearchGroupType.TASK to listOf(
                    match("t-missed", "2026-12-04", status("missed")),
                    match("t-done", "2026-12-05", status("done")),
                    match("t-wont", "2026-12-05", status("wontDo")),
                    match("t-open", "2026-12-06"),
                ),
            )
            val vm = viewModel()
            runCurrent()
            vm.onAction(CalendarAgendaAction.Search("daily"))
            advanceUntilIdle()

            val marks = vm.state.value.matches.flatMap { it.entries }.associate { it.id to (it.done to it.missed) }
            assertEquals(
                mapOf(
                    "t-missed" to (false to true),
                    "t-done" to (true to false),
                    "t-wont" to (false to false),
                    "t-open" to (false to false),
                ),
                marks,
            )
            vm.close()
        }

    @Test fun `an item listed as the person's own and then as a space's is listed once as the space has it`() =
        runTest(dispatcher) {
            val mine = agendaEntry("moved", CalendarEntryKind.EVENT, AGENDA_MONDAY, "14:00")
            val theirs = mine.copy(title = "Theirs", tenant = Tenant.Space("s1"))
            val task = agendaEntry("task", CalendarEntryKind.TASK, AGENDA_MONDAY).copy(tenant = Tenant.Space("s1"))
            agenda.onPage = { cursor ->
                val entries = if (cursor == null) listOf(mine) else listOf(theirs, task)
                RepositoryResult.Content(CalendarAgendaPage(entries, "next".takeIf { cursor == null }))
            }
            val vm = viewModel()
            runCurrent()

            vm.onAction(CalendarAgendaAction.LoadMore)
            runCurrent()

            val listed = vm.state.value.days.flatMap { it.entries }
            assertEquals(listOf("TASK", "Theirs"), listed.map { it.title })
            vm.close()
        }

    @Test fun `a further page joins the days and the last page ends the agenda`() = runTest(dispatcher) {
        val vm = viewModel()
        runCurrent()
        vm.onAction(CalendarAgendaAction.LoadMore)
        assertTrue(vm.state.value.loadingMore)
        runCurrent()
        val state = vm.state.value
        assertEquals(listOf("2026-11-16", "2026-11-17"), state.days.map { it.day })
        assertFalse(state.hasMore)
        assertFalse(state.loadingMore)
        vm.onAction(CalendarAgendaAction.LoadMore)
        runCurrent()
        assertEquals(listOf(null, "next"), agenda.reads.map { it.second }, "Nothing is read after the last page")
        vm.close()
    }

    @Test fun `a refused further page keeps the days and says why`() = runTest(dispatcher) {
        val vm = viewModel()
        runCurrent()
        agenda.onPage = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        vm.onAction(CalendarAgendaAction.LoadMore)
        runCurrent()
        val state = vm.state.value
        assertEquals(Failed(FailureKind.UNAVAILABLE), state.moreFailure)
        assertEquals(1, state.days.size)
        assertTrue(state.hasMore)
        vm.close()
    }

    @Test fun `a second further page waits for the first`() = runTest(dispatcher) {
        val vm = viewModel()
        runCurrent()
        val gate = CompletableDeferred<RepositoryResult<CalendarAgendaPage>>()
        agenda.onPage = { gate.await() }
        vm.onAction(CalendarAgendaAction.LoadMore)
        vm.onAction(CalendarAgendaAction.LoadMore)
        runCurrent()
        assertEquals(2, agenda.reads.size)
        gate.complete(RepositoryResult.Content(CalendarAgendaPage(emptyList(), null)))
        runCurrent()
        assertFalse(vm.state.value.hasMore)
        vm.close()
    }

    @Test fun `a failed first page is an error and retry reads again`() = runTest(dispatcher) {
        agenda.onPage = { RepositoryResult.Failure(FailureKind.UNAUTHORIZED) }
        val vm = viewModel()
        runCurrent()
        assertEquals(CalendarAgendaPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAUTHORIZED, vm.state.value.failure)
        vm.onAction(CalendarAgendaAction.LoadMore)
        runCurrent()
        assertEquals(1, agenda.reads.size, "An agenda that failed has no further page")
        agenda.onPage = { RepositoryResult.Content(CalendarAgendaPage(emptyList(), null)) }
        vm.onAction(CalendarAgendaAction.Retry)
        runCurrent()
        assertEquals(CalendarAgendaPhase.CONTENT, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `an unexpected exception is an error without a kind`() = runTest(dispatcher) {
        agenda.onPage = { error("boom") }
        val vm = viewModel()
        runCurrent()
        assertEquals(CalendarAgendaPhase.ERROR, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a first day that is no day is invalid data and nothing is read`() = runTest(dispatcher) {
        val vm = viewModel("someday")
        runCurrent()
        assertEquals(CalendarAgendaPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.INVALID_DATA, vm.state.value.failure)
        assertTrue(agenda.reads.isEmpty())
        vm.close()
    }

    @Test fun `opening an entry raises its details once and an unknown entry nothing`() = runTest(dispatcher) {
        val vm = viewModel()
        val seen = mutableListOf<CalendarAgendaEffect>()
        backgroundScope.launch { vm.effects.collect { seen += it } }
        runCurrent()
        vm.onAction(CalendarAgendaAction.Open("e1"))
        vm.onAction(CalendarAgendaAction.Open("done"))
        vm.onAction(CalendarAgendaAction.Open("missing"))
        runCurrent()
        assertEquals<List<CalendarAgendaEffect>>(
            listOf(
                CalendarAgendaEffect.OpenDetails(CalendarAgendaKind.EVENT, "e1"),
                CalendarAgendaEffect.OpenDetails(CalendarAgendaKind.TASK, "done"),
            ),
            seen,
        )
        vm.close()
    }

    @Test fun `a retry supersedes a slow page and closing ignores every action`() = runTest(dispatcher) {
        val slow = CompletableDeferred<RepositoryResult<CalendarAgendaPage>>()
        agenda.onPage = { slow.await() }
        val vm = viewModel()
        runCurrent()
        agenda.onPage = { RepositoryResult.Content(CalendarAgendaPage(emptyList(), null)) }
        vm.onAction(CalendarAgendaAction.Retry)
        runCurrent()
        slow.complete(RepositoryResult.Failure(FailureKind.UNAVAILABLE))
        runCurrent()
        assertEquals(CalendarAgendaPhase.CONTENT, vm.state.value.phase, "The superseded page is not shown")
        vm.close()
        vm.onAction(CalendarAgendaAction.Retry)
        runCurrent()
        assertEquals(2, agenda.reads.size)
    }

    @Test fun `a write elsewhere in the window reads the agenda again from its first day`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val vm = followingViewModel(changes)
        runCurrent()
        agenda.onPage = {
            RepositoryResult.Content(
                CalendarAgendaPage(listOf(agendaEntry("new", CalendarEntryKind.EVENT, AGENDA_MONDAY, "08:00")), null),
            )
        }
        changes.emit(Unit)
        runCurrent()
        assertEquals(listOf<Pair<CalendarDay, String?>>(AGENDA_MONDAY to null, AGENDA_MONDAY to null), agenda.reads)
        assertEquals(listOf("new"), vm.state.value.days.single().entries.map { it.id })
        vm.close()
    }

    @Test fun `a search finds events and tasks before the first day too by day`() = runTest(dispatcher) {
        search.groups = mapOf(
            SearchGroupType.EVENT to listOf(
                match("e-late", "2026-12-07", SearchSubtitlePart(SearchSubtitleKind.TIME_RANGE, "09:00-10:00", null)),
                match("e-past", "2026-11-02", SearchSubtitlePart(SearchSubtitleKind.PLACE, "Praha", null)),
            ),
            SearchGroupType.TASK to listOf(
                match("t-early", "2026-12-07", SearchSubtitlePart(SearchSubtitleKind.TIME, "08:00", null)),
                match("t-undated", null),
            ),
        )
        val vm = viewModel()
        runCurrent()
        vm.onAction(CalendarAgendaAction.Search(" k07 "))
        assertEquals(CalendarAgendaSearchPhase.SEARCHING, vm.state.value.searchPhase)
        advanceUntilIdle()

        val state = vm.state.value
        assertEquals(CalendarAgendaSearchPhase.RESULTS, state.searchPhase)
        assertEquals<List<Pair<String, SearchGroupType?>>>(
            listOf("k07" to SearchGroupType.EVENT, "k07" to SearchGroupType.TASK),
            search.queries,
        )
        assertEquals(listOf("2026-11-02", "2026-12-07"), state.matches.map { it.day }, "Days before the agenda's too")
        assertEquals(
            CalendarAgendaEntry("e-past", CalendarAgendaKind.EVENT, "E-PAST", null, null, true, false, "Praha"),
            state.matches[0].entries.single(),
        )
        val december = state.matches[1].entries
        assertEquals(listOf("t-early", "e-late"), december.map { it.id })
        assertEquals("08:00" to null, december[0].timeFrom to december[0].timeTo)
        assertEquals("09:00" to "10:00", december[1].timeFrom to december[1].timeTo)
        vm.close()
    }

    @Test fun `a search without matches ends a blank one stops searching and a failure says why`() =
        runTest(dispatcher) {
            val vm = viewModel()
            runCurrent()
            vm.onAction(CalendarAgendaAction.Search("nothing"))
            advanceUntilIdle()
            assertEquals(CalendarAgendaSearchPhase.EMPTY, vm.state.value.searchPhase)

            search.failure = FailureKind.UNAVAILABLE
            vm.onAction(CalendarAgendaAction.Search("again"))
            advanceUntilIdle()
            assertEquals(CalendarAgendaSearchPhase.ERROR, vm.state.value.searchPhase)
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.searchFailure)
            assertEquals<List<Pair<String, SearchGroupType?>>>(
                listOf("again" to SearchGroupType.EVENT),
                search.queries.drop(2),
                "A failure stops the search",
            )

            vm.onAction(CalendarAgendaAction.Search("  "))
            assertEquals(CalendarAgendaSearchPhase.IDLE, vm.state.value.searchPhase)
            assertNull(vm.state.value.searchFailure)
            vm.close()
        }

    @Test fun `a newer search text supersedes the one before it`() = runTest(dispatcher) {
        val vm = viewModel()
        runCurrent()
        vm.onAction(CalendarAgendaAction.Search("k"))
        vm.onAction(CalendarAgendaAction.Search("k0"))
        advanceUntilIdle()
        assertEquals(listOf("k0", "k0"), search.queries.map { it.first })
        vm.close()
    }

    @Test fun `a write in the window asks the search again at once and shows a task done from its matches`() =
        runTest(dispatcher) {
            val done = SearchSubtitlePart(SearchSubtitleKind.STATUS, CalendarEntry.STATUS_DONE, null)
            search.groups = mapOf(SearchGroupType.TASK to listOf(match("t-open", "2026-12-11")))
            val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
            val vm = followingViewModel(changes)
            runCurrent()
            vm.onAction(CalendarAgendaAction.Search("u-c01"))
            advanceUntilIdle()
            assertFalse(vm.state.value.matches.single().entries.single().done)

            search.groups = mapOf(SearchGroupType.TASK to listOf(match("t-open", "2026-12-11", done)))
            changes.emit(Unit)
            runCurrent()
            assertEquals(CalendarAgendaSearchPhase.RESULTS, vm.state.value.searchPhase)
            assertTrue(vm.state.value.matches.single().entries.single().done)
            assertEquals(List(4) { "u-c01" }, search.queries.map { it.first })

            // Without a search nothing is asked of it after a write.
            vm.onAction(CalendarAgendaAction.Search(""))
            changes.emit(Unit)
            advanceUntilIdle()
            assertEquals(4, search.queries.size)
            vm.close()
        }

    @Test fun `changes during a search asked again wait for its answer and ask once more`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val vm = followingViewModel(changes)
        vm.onAction(CalendarAgendaAction.Search("past"))
        advanceUntilIdle()
        // One search asks for the events and then for the tasks.
        assertEquals(2, search.queries.size)
        val gate = CompletableDeferred<Unit>()
        search.gate = gate
        repeat(3) {
            changes.emit(Unit)
            runCurrent()
        }
        assertEquals(3, search.queries.size)
        gate.complete(Unit)
        runCurrent()
        assertEquals(6, search.queries.size)
        vm.close()
    }

    @Test fun `a match opens its details and a new read of the agenda keeps the search`() = runTest(dispatcher) {
        search.groups = mapOf(SearchGroupType.EVENT to listOf(match("e-past", "2026-11-02")))
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val vm = followingViewModel(changes)
        val seen = mutableListOf<CalendarAgendaEffect>()
        backgroundScope.launch { vm.effects.collect { seen += it } }
        runCurrent()
        vm.onAction(CalendarAgendaAction.Search("past"))
        advanceUntilIdle()
        changes.emit(Unit)
        runCurrent()
        assertEquals(listOf("e-past"), vm.state.value.matches.single().entries.map { it.id })
        vm.onAction(CalendarAgendaAction.Open("e-past"))
        runCurrent()
        assertEquals<List<CalendarAgendaEffect>>(
            listOf(CalendarAgendaEffect.OpenDetails(CalendarAgendaKind.EVENT, "e-past")),
            seen,
        )
        vm.close()
    }
}

internal fun match(id: String, date: String?, vararg parts: SearchSubtitlePart) = SearchResult(
    itemId = id,
    threadId = null,
    databaseKey = null,
    title = id.uppercase(),
    subtitle = listOfNotNull(date?.let { SearchSubtitlePart(SearchSubtitleKind.DATE, it, null) }) + parts,
    snippet = null,
    journalType = null,
    journalPeriod = null,
)

/**
 * Search answers a test sets by kind; every query is recorded with its kind. While [gate] is set, an answer is what it
 * was when it was asked for and comes once the gate opens, also when nobody waits for it any more.
 */
internal class ScriptedCalendarSearch : SearchRepository {
    val queries = mutableListOf<Pair<String, SearchGroupType?>>()
    var groups: Map<SearchGroupType, List<SearchResult>> = emptyMap()
    var failure: FailureKind? = null
    var failures: Map<SearchGroupType, FailureKind> = emptyMap()
    var gate: CompletableDeferred<Unit>? = null

    override suspend fun search(
        query: String,
        scope: SearchGroupType?,
        perGroupLimit: Int,
    ): RepositoryResult<List<SearchGroup>> {
        heldBack()?.let { return it }
        queries += query to scope
        val refused = failure ?: failures[scope]
        val found = groups.filterKeys { scope == null || it == scope }
        gate?.let { withContext(NonCancellable) { it.await() } }
        return if (refused != null) {
            RepositoryResult.Failure(refused)
        } else {
            RepositoryResult.Content(found.map { (type, results) -> SearchGroup(type, results.size, results) })
        }
    }
}
