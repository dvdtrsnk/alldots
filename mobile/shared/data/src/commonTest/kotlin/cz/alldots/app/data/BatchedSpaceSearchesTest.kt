package cz.alldots.app.data

import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SearchEverything
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceProject
import cz.alldots.app.domain.SpaceSearch
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class BatchedSpaceSearchesTest {
    @Test fun `one search of fifty spaces is one batch`() = runTest {
        val server = ScriptedTenants()
        val spaces = List(50) {
            val tenant = Tenant.Space("s$it")
            SpaceSearch(
                Space(tenant.id, SpaceRole.EDITOR, "UTC", "en", SpaceProject("p-$tenant.id", tenant.id)),
                SearchEverything(HttpSearchRepository(server.apiOf(tenant))),
            )
        }
        val searches = BatchedSpaceSearches(server.shared) { spaces }

        val answers = searches.search("roof", null)

        assertEquals(50, answers.size)
        assertEquals(listOf(50), server.batches)
    }

    @Test fun `a blank text asks no space`() = runTest {
        val server = ScriptedTenants()
        val space = SpaceSearch(
            Space("s1", SpaceRole.EDITOR, "UTC", "en", SpaceProject("p-s1", "s1")),
            SearchEverything(HttpSearchRepository(server.apiOf(Tenant.Space("s1")))),
        )

        BatchedSpaceSearches(server.shared) { listOf(space) }.search("   ", null)

        assertEquals(emptyList(), server.requests)
    }

    @Test fun `each space has its own answer or failure and the copies name their originals`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "one"), Shared("s2", "two"))
            copies = listOf(Triple("s1", "mine", "theirs"))
            search["s1"] = """{"groups":[]}"""
            failing += "s2"
        }
        val spaces = listOf("s1", "s2").map { id ->
            SpaceSearch(
                Space(id, SpaceRole.EDITOR, "UTC", "en", SpaceProject("p-$id", id)),
                SearchEverything(HttpSearchRepository(server.apiOf(Tenant.Space(id)))),
            )
        }
        val searches = BatchedSpaceSearches(server.shared) { spaces }

        val answers = searches.search("roof", null)

        assertEquals(listOf("s1", "s2"), answers.map { it.first.id })
        assertIs<RepositoryResult.Content<*>>(answers[0].second)
        assertIs<RepositoryResult.Failure>(answers[1].second)
        assertEquals(mapOf("theirs" to "mine"), searches.originals())
    }
}
