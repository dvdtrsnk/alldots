package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.core.SearchSubtitleKind
import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private fun result(title: String) = SearchResult("i-$title", null, "tasks", title, emptyList(), null, null, null)

private fun call(query: String, scope: SearchGroupType?, limit: Int) = Triple(query, scope, limit)

private class RecordingSearch(var answer: RepositoryResult<List<SearchGroup>>) : SearchRepository {
    val calls = mutableListOf<Triple<String, SearchGroupType?, Int>>()

    override suspend fun search(
        query: String,
        scope: SearchGroupType?,
        perGroupLimit: Int,
    ): RepositoryResult<List<SearchGroup>> {
        calls += Triple(query, scope, perGroupLimit)
        return answer
    }
}

class SearchEverythingTest {
    @Test fun `a blank query matches nothing without asking`() = runTest {
        val repository = RecordingSearch(RepositoryResult.Content(emptyList()))

        val result = SearchEverything(repository)("   ", null)

        assertEquals(emptyList<SearchGroup>(), assertIs<RepositoryResult.Content<List<SearchGroup>>>(result).value)
        assertTrue(repository.calls.isEmpty())
    }

    @Test fun `the text is trimmed and all kinds list four of each`() = runTest {
        val repository = RecordingSearch(RepositoryResult.Content(emptyList()))

        SearchEverything(repository)("  faktura ", null)

        assertEquals(listOf(call("faktura", null, 4)), repository.calls)
    }

    @Test fun `one kind lists fifty and a long text is cut to what the server takes`() = runTest {
        val repository = RecordingSearch(RepositoryResult.Content(emptyList()))

        SearchEverything(repository)("a".repeat(MAX_SEARCH_LENGTH + 20), SearchGroupType.TASK)

        assertEquals(MAX_SEARCH_LENGTH, repository.calls.single().first.length)
        assertEquals(SearchGroupType.TASK, repository.calls.single().second)
        assertEquals(50, repository.calls.single().third)
    }

    @Test fun `groups without results are left out`() = runTest {
        val repository = RecordingSearch(
            RepositoryResult.Content(
                listOf(
                    SearchGroup(SearchGroupType.TASK, 1, listOf(result("a"))),
                    SearchGroup(SearchGroupType.EVENT, 0, emptyList()),
                ),
            ),
        )

        val result = SearchEverything(repository)("a", null)

        val groups = assertIs<RepositoryResult.Content<List<SearchGroup>>>(result).value
        assertEquals(listOf(SearchGroupType.TASK), groups.map { it.type })
    }

    @Test fun `a failure is kept`() = runTest {
        val repository = RecordingSearch(RepositoryResult.Failure(FailureKind.UNAVAILABLE))

        val result = SearchEverything(repository)("a", null)

        assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(result).kind)
    }
}

class SearchEverywhereCopiesTest {
    private val space = Space("s1", SpaceRole.EDITOR, "UTC", SpaceProject("p", "Flat"))

    private fun file(id: String, vararg parts: Pair<SearchSubtitleKind, String>) = SearchResult(
        id, null, "files", id, parts.map { SearchSubtitlePart(it.first, it.second, null) }, null, null, null,
    )

    private fun search(results: List<SearchResult>) = SearchEverything(
        RecordingSearch(RepositoryResult.Content(listOf(SearchGroup(SearchGroupType.FILE, results.size, results)))),
    )

    @Test fun `an original takes the project of its matched copy unless it has one`() = runTest {
        val project = SearchSubtitleKind.PROJECT
        val own = listOf(file("plain"), file("own", project to "Mine"))
        val theirs = listOf(file("plain-copy", project to "Flat"), file("own-copy", project to "Flat"))
        val spaces = object : SpaceSearches {
            override suspend fun active() = listOf(SpaceSearch(space, search(theirs)))

            override suspend fun originals() = mapOf("plain-copy" to "plain", "own-copy" to "own")
        }

        val answer = SearchEverywhere(search(own), spaces)("x", SearchGroupType.FILE)

        val found = assertIs<RepositoryResult.Content<SearchAnswer>>(answer).value.groups.single().results
        assertEquals(listOf("plain", "own"), found.map { it.itemId })
        assertEquals(listOf(listOf("Flat"), listOf("Mine")), found.map { it.subtitle.map { part -> part.value } })
        assertEquals(listOf(Tenant.Personal, Tenant.Personal), found.map { it.tenant })
    }
}
