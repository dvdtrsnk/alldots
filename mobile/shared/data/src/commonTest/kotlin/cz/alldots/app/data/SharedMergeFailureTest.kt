package cz.alldots.app.data

import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionPage
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.RelatedAnswer
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotSame
import kotlin.test.assertNull
import kotlin.test.assertTrue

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

    @Test fun `the next account is asked for its spaces and keeps nothing of the one before`() = runTest {
        val server = ScriptedTenants().apply {
            byHand = listOf("hand")
            add(MINE, row("a"))
        }
        val reads = server.reads()
        val database = server.database(reads, "projects")
        server.api.spaces.refresh()
        server.shared.tenants.learn(listOf("first"), Tenant.Space("hand"))
        val access = server.api.spaces.accessOf("hand")
        val lost = mutableListOf<String>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { server.api.spaces.lost.toList(lost) }
        server.requests.clear()
        reads.query(database, CollectionQuery())
        assertFalse("$MINE GET /api/spaces" in server.requests)

        server.signIn("other")
        server.byHand = emptyList()
        server.projects = listOf(Shared("s1", "root", name = "Garden"))
        server.add("s1", row("root"))

        assertNull(server.api.spaces.active)
        assertNull(server.api.spaces.sharedProjectSpaces)
        assertEquals(Tenant.Personal, server.shared.tenants.of("first"))
        assertNotSame(access, server.api.spaces.accessOf("hand"))

        server.requests.clear()
        val page = assertIs<RepositoryResult.Content<CollectionPage>>(reads.query(database, CollectionQuery())).value

        assertTrue("$MINE GET /api/spaces" in server.requests)
        assertTrue("root" in page.items.map { it.id })
        server.api.spaces.refresh()
        assertEquals(emptyList(), lost)
    }

    @Test fun `answers that arrive after their session ended tell the next account nothing`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", name = "Garden"))
            add("s1", row("root"))
        }
        val reads = server.reads()
        val database = server.database(reads, "projects")
        server.api.spaces.refresh()
        val lost = mutableListOf<String>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { server.api.spaces.lost.toList(lost) }
        // Nothing is answered after the sign-out, so only the answer on its way could tell of an item.
        // Asked for each request, a batched one too.
        server.failingBody = { request, _ ->
            if (request.startsWith("s1 POST")) {
                server.signIn("other")
                server.unreachable = true
            }
            false
        }

        reads.query(database, CollectionQuery())

        assertEquals(Tenant.Personal, server.shared.tenants.of("root"))

        server.failingBody = { _, _ -> false }
        server.unreachable = false
        server.signIn("third")
        server.beforeAnswer = { if (it == "$MINE GET /api/spaces") server.signIn("fourth") }

        assertNull(server.api.spaces.refresh())
        assertNull(server.api.spaces.active)
        assertEquals(emptyList(), lost)
    }

    @Test fun `a list whose session ends at its first request tells the next account no tenant of an item`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", name = "Garden"))
            add("s1", row("root"))
        }
        val reads = server.reads()
        val database = server.database(reads, "projects")
        server.failingBody = { _, _ ->
            server.failingBody = { _, _ -> false }
            server.signIn("other")
            false
        }

        reads.query(database, CollectionQuery())

        assertEquals(Tenant.Personal, server.shared.tenants.of("root"))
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

    @Test fun `a copy of an original past the first thousand is not shown beside it`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            copies = listOf(Triple("s1", "p", "p-copy"), Triple("s1", "f1100", "f-copy"))
            repeat(1_101) { add(MINE, Scripted("f$it", "files", mapOf("name" to "f$it"))) }
            add("s1", Scripted("f-copy", "files", mapOf("name" to "f1100")))
        }
        val reads = server.reads()
        val files = server.database(reads, "files")
        val query = CollectionQuery(scope = CollectionScope.Related("people", "p"), limit = 200)

        val ids = mutableListOf<String>()
        var cursor: String? = null
        do {
            val read = reads.query(files, query.copy(cursor = cursor))
            val page = assertIs<RepositoryResult.Content<CollectionPage>>(read).value
            ids += page.items.map { it.id }
            cursor = page.nextCursor
        } while (cursor != null)

        assertEquals(1_101, ids.size)
        assertTrue("f-copy" !in ids)
    }

    @Test fun `areas that were stored are answered although the item cannot be read back`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root"))
            add("s1", row("root"))
        }
        val reads = server.reads()
        val database = server.database(reads, "projects")
        reads.query(database, CollectionQuery())
        server.failingRequests += "s1 GET /api/items/root"
        val writes = MergedCollectionWrites(Tenant.Personal, { server.shared.writesOf(it) }, reads, server.shared)

        val areas = mapOf("tags" to FieldValue.Choices(listOf("work")))
        val result = writes.update(database, "root", "1", areas, null)

        val item = assertIs<RepositoryResult.Content<CollectionItem>>(result).value
        assertEquals(areas.getValue("tags"), item.values["tags"])
        assertEquals("1", item.version)
    }

    @Test fun `an item fails where the personal database of its root's parent cannot be found`() = runTest {
        val server = ScriptedTenants().apply {
            projects = listOf(Shared("s1", "root", parent = "above"))
            add("s1", row("root"))
            failingRequests += "$MINE GET /api/databases"
        }

        assertIs<RepositoryResult.Failure>(server.reads(Tenant.Space("s1")).item("root", listOf("parent")))
    }
}
