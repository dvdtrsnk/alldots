package cz.alldots.app.data

import cz.alldots.app.domain.CollectionPage
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.RelatedAnswer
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

    @Test fun `a failed personal read of a root's parent fails the list and the item`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", name = "Garden", parent = "above"))
            add("s1", row("root"))
        }
        val reads = server.reads(Tenant.Space("s1"))
        val database = server.database(reads, "projects")
        server.failingRequests += "$MINE POST /api/databases/$MINE-projects/query"

        assertIs<RepositoryResult.Failure>(reads.query(database, CollectionQuery()))
        assertIs<RepositoryResult.Failure>(reads.item("root", listOf("parent")))
    }

    @Test fun `counting the facets of projects reads the list of a shared project once`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", areas = listOf("work")))
            add("s1", row("root"), row("child", parent = "root"))
        }
        val reads = server.reads()
        val database = server.database(reads, "projects")
        server.requests.clear()

        reads.facets(database, CollectionQuery(), listOf("status"))

        assertEquals(1, server.requests.count { it == "s1 POST /api/databases/s1-projects/query" })
    }

    @Test fun `copies that cannot be read again stay as they were read`() = runTest {
        val server = ScriptedTenants().apply { copies = listOf(Triple("s1", "p", "p-copy")) }
        server.shared.copies.copies(anew = true)
        server.failingRequests += "$MINE GET /api/shared-projects/copies"

        assertEquals("p", server.shared.copies.copies(anew = true).originalOf("p-copy"))
    }

    @Test fun `a related count stays the sum where the list of the items is cut`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            copies = listOf(Triple("s1", "p", "p-copy"))
            related[MINE] = mapOf("files" to 1_001)
            related["s1"] = mapOf("files" to 1)
            relatedFilters[MINE] = """{"type":"relationTo","property":"people","itemId":"p"}"""
            repeat(1_001) { add(MINE, Scripted("f$it", "files", mapOf("name" to "f$it"))) }
        }

        val answer = server.reads().relatedAnswer("p", includeSubprojects = false)

        val rows = assertIs<RepositoryResult.Content<RelatedAnswer>>(answer).value.collections
        assertEquals(listOf(1_002), rows.map { it.count })
    }
}
