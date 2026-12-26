package cz.alldots.app.data

import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.SearchEverything
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceSearch
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class BatchedSpaceSearchesTest {
    @Test fun `one search of fifty spaces is one batch`() = runTest {
        val server = ScriptedTenants()
        val spaces = List(50) {
            val tenant = Tenant.Space("s$it")
            SpaceSearch(
                Space(tenant.id, SpaceRole.EDITOR, "UTC", tenant.id, "en"),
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
            Space("s1", SpaceRole.EDITOR, "UTC", "s1", "en"),
            SearchEverything(HttpSearchRepository(server.apiOf(Tenant.Space("s1")))),
        )

        BatchedSpaceSearches(server.shared) { listOf(space) }.search("   ", null)

        assertEquals(emptyList(), server.requests)
    }
}
