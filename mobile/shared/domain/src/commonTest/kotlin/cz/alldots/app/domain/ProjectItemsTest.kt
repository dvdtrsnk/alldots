package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The value of a read that came through; any other result fails the assertion. */
private fun <T> RepositoryResult<T>.content(): T = assertIs<RepositoryResult.Content<T>>(this).value

/**
 * A [CollectionReads] over the Projects database whose pages and item answer a test scripts, and which records the
 * queries and the related calls it is asked.
 */
private class ProjectReads(
    val pages: MutableList<RepositoryResult<CollectionPage>> = mutableListOf(),
    var itemAnswer: RepositoryResult<CollectionItem> = RepositoryResult.Content(treeItem("p")),
    var database: CollectionDatabase = nestedProjectsDatabase,
) : CollectionReads {
    val queries = mutableListOf<CollectionQuery>()
    val relatedCalls = mutableListOf<Pair<String, Boolean>>()

    override suspend fun schema() = RepositoryResult.Content(CollectionSchema("2026-12-14", listOf(database)))
    override suspend fun refreshSchema() = schema()
    override suspend fun query(database: CollectionDatabase, query: CollectionQuery): RepositoryResult<CollectionPage> {
        queries += query
        return pages.removeFirst()
    }

    override suspend fun related(
        itemId: String,
        includeSubprojects: Boolean,
    ): RepositoryResult<List<RelatedCollection>> {
        relatedCalls += itemId to includeSubprojects
        return RepositoryResult.Content(emptyList())
    }

    override suspend fun item(itemId: String, expand: List<String>) = itemAnswer
    override suspend fun facets(database: CollectionDatabase, query: CollectionQuery, propertyKeys: List<String>) =
        error("not asked")
    override suspend fun deleteImpact(itemId: String) = error("not asked")
    override suspend fun page(itemId: String) = error("not asked")
    override suspend fun blob(blobId: String) = error("not asked")
}

/** The Projects database of a server that does not nest projects yet: without the `parent` relation. */
private fun withoutParent(database: CollectionDatabase) =
    database.copy(properties = database.properties.filter { it.key != "parent" })

private fun page(vararg items: CollectionItem, next: String? = null) =
    RepositoryResult.Content(CollectionPage(items.toList(), next))

class ProjectItemsTest {
    @Test fun `an item becomes a project node from its title and parent and status and colour and system marker`() {
        val item = treeItem("c", "Child", parent = "p", status = "archived", system = false)
        val node = item.toProjectNode(nestedProjectsDatabase)
        assertEquals(ProjectNode("c", "Child", "p", color = null, closed = true, system = true), node)
    }

    @Test fun `an open project without a parent or a marker is a plain top-level node`() {
        val node = treeItem("t", "Top").toProjectNode(nestedProjectsDatabase)
        assertEquals(ProjectNode("t", "Top", null), node)
    }

    @Test fun `done is closed and in progress is not`() {
        assertTrue(treeItem("d", status = "done").toProjectNode(nestedProjectsDatabase).closed)
        assertFalse(treeItem("i", status = "inProgress").toProjectNode(nestedProjectsDatabase).closed)
    }

    @Test fun `the Projects database nests only when it has the parent relation`() {
        assertTrue(nestedProjectsDatabase.nestsProjects)
        val old = withoutParent(nestedProjectsDatabase)
        assertFalse(old.nestsProjects)
        assertFalse(nestedProjectsDatabase.copy(key = "companies").nestsProjects)
    }

    @Test fun `nesting an item under a parent sets its one target and clearing removes it`() {
        val parent = ProjectNode("q", "Q", null, color = "#FF0000")
        val moved = treeItem("c", parent = "p").nestedUnder(parent)
        assertEquals(
            FieldValue.Targets(listOf(RelationTarget("q", PROJECTS_DATABASE_KEY, "Q", "#FF0000"))),
            moved.values["parent"],
        )
        assertFalse("parent" in moved.nestedUnder(null).values)
        assertEquals(treeItem("c").values, treeItem("c", parent = "p").nestedUnder(null).values)
    }

    @Test fun `a context holds its items and the tree they form and replaces one by id`() {
        val context = ProjectContext(nestedProjectsDatabase, listOf(treeItem("a"), treeItem("b", parent = "a")))
        assertEquals(listOf("b"), context.tree.childrenOf("a"))
        assertEquals("v-b", context.item("b")?.version)
        assertNull(context.item("zzz"))
        val replaced = context.replacing(treeItem("b", parent = null))
        assertEquals(listOf("a", "b"), replaced.tree.roots)
        assertEquals(context.database, replaced.database)
    }
}

class QueryAllItemsTest {
    private val database = nestedProjectsDatabase

    @Test fun `every page is read until the cursor ends asking for 200 at a time`() = runTest {
        val reads = ProjectReads(
            pages = mutableListOf(
                page(treeItem("a"), next = "c1"),
                page(treeItem("b"), next = "c2"),
                page(treeItem("c")),
            ),
        )
        val all = QueryAllItems(reads)(database, CollectionQuery(search = "x"))
        assertEquals(listOf("a", "b", "c"), all.content().map { it.id })
        assertEquals(listOf<String?>(null, "c1", "c2"), reads.queries.map { it.cursor })
        assertEquals(listOf(200, 200, 200), reads.queries.map { it.limit })
        assertEquals(listOf("x", "x", "x"), reads.queries.map { it.search })
    }

    @Test fun `a page that fails fails the read`() = runTest {
        val reads = ProjectReads(
            pages = mutableListOf(page(treeItem("a"), next = "c1"), RepositoryResult.Failure(FailureKind.UNAVAILABLE)),
        )
        assertEquals(failure(FailureKind.UNAVAILABLE), QueryAllItems(reads)(database, CollectionQuery()))
        assertEquals(2, reads.queries.size)
    }

    @Test fun `a page without items ends the read even when it names a next cursor`() = runTest {
        val reads = ProjectReads(
            pages = mutableListOf(page(treeItem("a"), next = "c1"), page(next = "c2"), page(treeItem("never"))),
        )
        val all = QueryAllItems(reads)(database, CollectionQuery())
        assertEquals(listOf("a"), all.content().map { it.id })
        assertEquals(listOf<String?>(null, "c1"), reads.queries.map { it.cursor })
    }

    @Test fun `a list longer than the limit is cut there and no further page is asked`() = runTest {
        val full = (1..200).map { treeItem("i$it") }.toTypedArray()
        val reads = ProjectReads(pages = MutableList(6) { page(*full, next = "more") })
        val all = QueryAllItems(reads)(database, CollectionQuery())
        assertEquals(QUERY_ALL_LIMIT, all.content().size)
        assertEquals(5, reads.queries.size)
    }
}

class LoadProjectContextTest {
    @Test fun `every project is read with its parent in the given order and shaped as a tree`() = runTest {
        val reads = ProjectReads(pages = mutableListOf(page(treeItem("a"), treeItem("b", parent = "a"))))
        val sort = listOf(SortSpec("name", null, false))
        val context = LoadProjectContext(reads)(nestedProjectsDatabase, sort).content()
        assertEquals(listOf("a"), context.tree.roots)
        assertEquals(listOf("b"), context.tree.childrenOf("a"))
        val query = reads.queries.single()
        assertEquals(listOf("parent"), query.expand)
        assertEquals(sort, query.sort)
        assertEquals(CollectionScope.Everything, query.scope)
        assertNull(query.quickFilter)
    }

    @Test fun `a failed read is the failure`() = runTest {
        val reads = ProjectReads(pages = mutableListOf(RepositoryResult.Failure(FailureKind.UNAUTHORIZED)))
        assertEquals(failure(FailureKind.UNAUTHORIZED), LoadProjectContext(reads)(nestedProjectsDatabase))
    }
}

class LoadItemDetailProjectsTest {
    @Test fun `a project is read with its related collections over its subprojects by default`() = runTest {
        val reads = ProjectReads(pages = mutableListOf(page(treeItem("p"), treeItem("c", parent = "p"))))
        val detail = LoadItemDetail(reads)("p", "projects").content()
        assertEquals(listOf("p" to true), reads.relatedCalls)
        assertEquals(listOf("c"), detail.projects?.tree?.childrenOf("p"))
    }

    @Test fun `the related collections are read over the project alone when asked`() = runTest {
        val reads = ProjectReads(pages = mutableListOf(page(treeItem("p"))))
        LoadItemDetail(reads)("p", "projects", includeSubprojects = false)
        assertEquals(listOf("p" to false), reads.relatedCalls)
    }

    @Test fun `a project whose neighbours cannot be read still shows without them`() = runTest {
        val reads = ProjectReads(pages = mutableListOf(RepositoryResult.Failure(FailureKind.UNAVAILABLE)))
        val detail = LoadItemDetail(reads)("p", "projects").content()
        assertNull(detail.projects)
        assertEquals("p", detail.item.id)
    }

    @Test fun `an item of a database that does not nest reads no projects`() = runTest {
        val plain = withoutParent(nestedProjectsDatabase)
        val reads = ProjectReads(database = plain)
        val detail = LoadItemDetail(reads)("p", "projects").content()
        assertNull(detail.projects)
        assertTrue(reads.queries.isEmpty())
    }
}
