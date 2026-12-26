package cz.alldots.app.data

import cz.alldots.app.domain.CollectionPage
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

/** The merged reads where a read they need beside the asked one fails. */
class SharedMergeFailureTest {
    private fun row(id: String, parent: String? = null) = Scripted(
        id,
        "projects",
        mapOf("name" to id),
        parent?.let { mapOf("parent" to listOf(Ref(it, "projects"))) }.orEmpty(),
    )

    @Test fun `a shared project that does not answer for the parents of its page is named`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", name = "Garden", areas = listOf("work")))
            add("s1", row("child", parent = "mid"), row("mid", parent = "root"), row("root"))
        }
        val reads = server.reads(Tenant.Space("s1"))
        val database = server.database(reads, "projects")
        // Only the read of the whole list, for the parents, takes a page of the largest size.
        server.failingBody = { request, body -> request.startsWith("s1 POST") && "\"limit\":200" in body }

        val byName = CollectionQuery(sort = listOf(SortSpec("name", null, false)), limit = 1)

        val page = assertIs<RepositoryResult.Content<CollectionPage>>(reads.query(database, byName)).value

        assertEquals(listOf("Garden"), page.unavailableProjects)
    }

    @Test fun `the related counts fail where the items of a project with copies cannot be counted`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            copies = listOf(Triple("s1", "p", "p-copy"))
            related[MINE] = mapOf("files" to 1)
            related["s1"] = mapOf("files" to 1)
            relatedFilters[MINE] = """{"type":"relationTo","property":"people","itemId":"p"}"""
            failingRequests += "$MINE POST /api/databases/$MINE-files/query"
        }

        assertIs<RepositoryResult.Failure>(server.reads().relatedAnswer("p", includeSubprojects = false))
    }
}
