package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SearchEverything
import cz.alldots.app.domain.SearchGroup
import cz.alldots.app.domain.SearchResult
import cz.alldots.app.domain.SpaceSearch
import cz.alldots.app.domain.SpaceSearches
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val DEBOUNCE = 250L

private fun task(id: String, title: String) = SearchResult(id, null, "tasks", title, emptyList(), null, null, null)

private fun tasks(total: Int, vararg results: SearchResult) =
    RepositoryResult.Content(listOf(SearchGroup(SearchGroupType.TASK, total, results.toList())))

/** The search overlay of the personal overview, which also asks each space the person is in. */
@OptIn(ExperimentalCoroutinesApi::class)
class SearchSpacesTest : MainDispatcherTest() {
    private val personal = ScriptedSearchRepository({ tasks(1, task("p1", "Invoice")) })
    private val family = ScriptedSearchRepository({ tasks(2, task("f1", "Invoice for the family")) })
    private val team = ScriptedSearchRepository({ RepositoryResult.Failure(FailureKind.UNAVAILABLE) })
    private val lost = MutableSharedFlow<String>(extraBufferCapacity = 1)

    private var active = listOf(
        SpaceSearch(FAMILY, SearchEverything(family)),
        SpaceSearch(TEAM, SearchEverything(team)),
    )

    private fun viewModel() = overviewFactory(
        search = personal,
        lostSpaces = lost,
        spaceSearches = SpaceSearches { active },
    ).searchViewModel()

    private fun SearchViewModel.type(text: String) {
        onAction(SearchAction.QueryChanged(text))
    }

    @Test fun `a result of a space names its space and a space that fails is left out and named`() =
        runTest(dispatcher) {
            val vm = viewModel()

            vm.type("invoice")
            advanceTimeBy(DEBOUNCE)
            runCurrent()

            val state = vm.state.value
            assertEquals(SearchPhase.RESULTS, state.phase)
            val group = state.groups.single()
            assertEquals(3, group.total)
            assertEquals(listOf("p1", "f1"), group.results.map { it.itemId })
            assertEquals(listOf(null, FAMILY.id), group.results.map { it.spaceId })
            assertEquals(listOf(null, "Rodina"), group.results.map { it.spaceName })
            assertEquals(listOf("Tým"), state.unavailableSpaces)
            assertEquals(listOf("invoice", "invoice"), listOf(personal, family).map { it.queries.single().first })
            vm.close()
        }

    @Test fun `opening a result of a space names the space and a personal one names none`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.type("invoice")
        advanceTimeBy(DEBOUNCE)
        runCurrent()
        val family = vm.state.value.groups.single().results.last()
        val mine = vm.state.value.groups.single().results.first()
        val received = mutableListOf<SearchEffect>()
        val collector = launch { vm.effects.collect { received += it } }

        vm.onAction(SearchAction.Open(SearchGroupType.TASK, family.key))
        vm.onAction(SearchAction.Open(SearchGroupType.TASK, mine.key))
        runCurrent()
        collector.cancel()

        assertEquals(
            listOf<SearchEffect>(
                SearchEffect.OpenResult(SearchGroupType.TASK, "f1", null, "tasks", null, null, FAMILY.id),
                SearchEffect.OpenResult(SearchGroupType.TASK, "p1", null, "tasks", null, null),
            ),
            received,
        )
        vm.close()
    }

    @Test fun `a space the person lost takes its results and its notice away`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.type("invoice")
        advanceTimeBy(DEBOUNCE)
        runCurrent()

        active = active.filterNot { it.space.id == FAMILY.id }
        lost.tryEmit(FAMILY.id)
        runCurrent()
        active = emptyList()
        lost.tryEmit(TEAM.id)
        advanceTimeBy(DEBOUNCE)
        runCurrent()

        assertEquals(listOf("p1"), vm.state.value.groups.single().results.map { it.itemId })
        assertTrue(vm.state.value.unavailableSpaces.isEmpty())
        vm.close()
    }

    @Test fun `a space that did not answer leaves the notice when it is lost, before the next search answers`() =
        runTest(dispatcher) {
            val pending = ScriptedSearchRepository({ tasks(1, task("p1", "Invoice")) }, { awaitCancellation() })
            val vm = overviewFactory(
                search = pending,
                lostSpaces = lost,
                spaceSearches = SpaceSearches { active },
            ).searchViewModel()
            vm.type("invoice")
            advanceTimeBy(DEBOUNCE)
            runCurrent()
            assertEquals(listOf("Tým"), vm.state.value.unavailableSpaces)

            lost.tryEmit(TEAM.id)
            runCurrent()

            assertEquals(SearchPhase.SEARCHING, vm.state.value.phase)
            assertTrue(vm.state.value.unavailableSpaces.isEmpty())
            vm.close()
        }

    @Test fun `a space lost before any query starts no search`() = runTest(dispatcher) {
        val vm = viewModel()
        runCurrent()

        active = active.filterNot { it.space.id == FAMILY.id }
        lost.tryEmit(FAMILY.id)
        advanceTimeBy(DEBOUNCE)
        runCurrent()

        assertEquals(SearchPhase.RECENTS, vm.state.value.phase)
        assertEquals(0, personal.calls)
        assertEquals(0, family.calls)
        vm.close()
    }
}
