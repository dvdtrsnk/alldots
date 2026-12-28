package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SearchAnswer
import cz.alldots.app.domain.SearchEverything
import cz.alldots.app.domain.SearchEverywhere
import cz.alldots.app.domain.SearchGroup
import cz.alldots.app.domain.SearchResult
import cz.alldots.app.domain.SpaceProject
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
import kotlin.test.assertIs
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

    @Test fun `matches are interleaved, cut to the limit and each listed once`() = runTest(dispatcher) {
        val shared = FAMILY.copy(project = SpaceProject("garden", "Garden"))
        fun found(total: Int, vararg ids: String) = SearchEverything(
            ScriptedSearchRepository({ tasks(total, *ids.map { task(it, it) }.toTypedArray()) }),
        )
        val spaces = object : SpaceSearches {
            override suspend fun active() = listOf(
                SpaceSearch(shared, found(5, "a-copy", "s1", "p2", "s3", "s4")),
                SpaceSearch(TEAM, found(2, "lone-copy", "t2")),
            )

            override suspend fun originals() = mapOf("a-copy" to "p1", "lone-copy" to "not-found")
        }
        val answer = SearchEverywhere(found(3, "p1", "p2", "p3"), spaces)("x", SearchGroupType.TASK)

        val group = assertIs<RepositoryResult.Content<SearchAnswer>>(answer).value.groups.single()
        assertEquals(listOf("p1", "lone-copy", "p2", "s1", "t2", "p3", "s3", "s4"), group.results.map { it.itemId })
        assertEquals(8, group.total, "a duplicate and a copy of a match are counted once")
        assertEquals(
            listOf("Garden" to false, "Tým" to false),
            group.results.filter { it.itemId == "s1" || it.itemId == "t2" }.map { it.spaceName to it.shared },
        )
    }

    @Test fun `a message found personally and in a space is listed once and one of two spaces twice`() =
        runTest(dispatcher) {
            fun mail(thread: String, messageId: String?, mine: String? = null) = SearchResult(
                "item-$thread", thread, "emails", thread, emptyList(), null, null, null,
                messageId = messageId, mine = mine,
            )
            fun found(vararg results: SearchResult) = SearchEverything(
                ScriptedSearchRepository({
                    RepositoryResult.Content(
                        listOf(SearchGroup(SearchGroupType.MAIL, results.size, results.toList())),
                    )
                }),
            )
            val spaces = SpaceSearches {
                listOf(
                    SpaceSearch(
                        FAMILY,
                        found(
                            mail("by-message", "<a>"),
                            mail("by-thread", "<newer>", mine = "p-thread"),
                            mail("no-ids", null),
                            mail("only-space", "<c>"),
                            mail("twice-a", "<d>"),
                        ),
                    ),
                    SpaceSearch(TEAM, found(mail("twice-b", "<d>"))),
                )
            }
            val personalMail = found(mail("p-message", "<a>"), mail("p-thread", "<b>"), mail("p-none", null))

            val answer = SearchEverywhere(personalMail, spaces)("x", SearchGroupType.MAIL)

            val group = assertIs<RepositoryResult.Content<SearchAnswer>>(answer).value.groups.single()
            assertEquals(
                setOf("p-message", "p-thread", "p-none", "no-ids", "only-space", "twice-a", "twice-b"),
                group.results.map { it.threadId }.toSet(),
            )
            assertEquals(7, group.results.size)
            assertEquals(7, group.total)
        }

    @Test fun `only the shared project itself is marked among the matches of its space`() = runTest(dispatcher) {
        fun match(id: String, databaseKey: String) =
            SearchResult(id, null, databaseKey, id, emptyList(), null, null, null)
        fun mail(thread: String) = SearchResult(null, thread, "emails", thread, emptyList(), null, null, null)
        val groups = listOf(
            SearchGroup(SearchGroupType.PROJECT, 2, listOf(match("root", "projects"), match("sub", "projects"))),
            SearchGroup(SearchGroupType.TASK, 1, listOf(match("task", "tasks"))),
            SearchGroup(SearchGroupType.EVENT, 1, listOf(match("event", "events"))),
            SearchGroup(SearchGroupType.MAIL, 1, listOf(mail("thread"))),
        )
        val space = SpaceSearch(
            FAMILY.copy(project = SpaceProject("root", "Garden")),
            SearchEverything(ScriptedSearchRepository({ RepositoryResult.Content(groups) })),
        )
        val handMade = SpaceSearch(
            TEAM,
            SearchEverything(
                ScriptedSearchRepository({
                    RepositoryResult.Content(listOf(SearchGroup(SearchGroupType.MAIL, 1, listOf(mail("by-hand")))))
                }),
            ),
        )
        val own = SearchEverything(ScriptedSearchRepository({ tasks(0) }))

        val answer = SearchEverywhere(own, SpaceSearches { listOf(space, handMade) })("x", null)

        val results = assertIs<RepositoryResult.Content<SearchAnswer>>(answer).value.groups.flatMap { it.results }
        assertEquals<Map<String?, Boolean>>(
            mapOf(
                "root" to true, "sub" to false, "task" to false, "event" to false, "thread" to false,
                "by-hand" to false
            ),
            results.associate { (it.itemId ?: it.threadId) to it.shared },
        )
    }

    @Test fun `a list of all kinds is cut to four after it is interleaved`() = runTest(dispatcher) {
        fun found(vararg ids: String) = SearchEverything(
            ScriptedSearchRepository({ tasks(ids.size, *ids.map { task(it, it) }.toTypedArray()) }),
        )
        val spaces = SpaceSearches { listOf(SpaceSearch(FAMILY, found("f1", "f2", "f3"))) }

        val answer = SearchEverywhere(found("p1", "p2", "p3"), spaces)("x", null)

        val group = assertIs<RepositoryResult.Content<SearchAnswer>>(answer).value.groups.single()
        assertEquals(listOf("p1", "f1", "p2", "f2"), group.results.map { it.itemId })
        assertEquals(6, group.total)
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

    @Test fun `a shared project that fails is named by its project`() = runTest(dispatcher) {
        active = listOf(SpaceSearch(TEAM.copy(project = SpaceProject("shed", "Shed")), SearchEverything(team)))
        val vm = viewModel()

        vm.type("invoice")
        advanceTimeBy(DEBOUNCE)
        runCurrent()

        assertEquals(listOf("Shed"), vm.state.value.unavailableSpaces)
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
                SearchEffect.OpenResult(SearchGroupType.TASK, "f1", null, "tasks", null, FAMILY.id),
                SearchEffect.OpenResult(SearchGroupType.TASK, "p1", null, "tasks", null),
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

    @Test fun `a space that did not answer leaves the notice when it is lost before the next search answers`() =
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
