package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/** The Files database, whose `projects` relation points at the nesting Projects database. */
private val filesDatabase = CollectionDatabase(
    id = "db-files",
    key = "files",
    name = "Files",
    icon = null,
    color = null,
    searchPlaceholder = null,
    properties = listOf(
        CollectionProperty("id-fname", "name", "Name", PropertyKind.TITLE, emptyList(), null, false, false),
        CollectionProperty(
            "id-fprojects", "projects", "Projects", PropertyKind.RELATION, emptyList(), "db-projects", false, true,
        ),
    ),
    quickFilters = emptyList(),
    defaultSort = SortSpec(null, "createdAt", true),
    dateLabels = null,
    collectionFilter = null,
    pickerFilter = null,
)

/** A [CollectionReads] over the Projects database that answers [items] as one page and counts the queries. */
private class ProjectsOnlyReads(
    private val items: List<CollectionItem>,
    private val answer: RepositoryResult<CollectionPage>? = null,
) : CollectionReads {
    val queries = mutableListOf<CollectionQuery>()

    override suspend fun schema() =
        RepositoryResult.Content(CollectionSchema("2026-12-15", listOf(filesDatabase, nestedProjectsDatabase)))
    override suspend fun refreshSchema() = schema()
    override suspend fun query(database: CollectionDatabase, query: CollectionQuery): RepositoryResult<CollectionPage> {
        queries += query
        return answer ?: RepositoryResult.Content(CollectionPage(items, null))
    }

    override suspend fun related(itemId: String, includeSubprojects: Boolean) = error("not asked")
    override suspend fun item(itemId: String, expand: List<String>) = error("not asked")
    override suspend fun facets(database: CollectionDatabase, query: CollectionQuery, propertyKeys: List<String>) =
        error("not asked")
    override suspend fun deleteImpact(itemId: String) = error("not asked")
    override suspend fun page(itemId: String) = error("not asked")
    override suspend fun blob(blobId: String) = error("not asked")
}

private val relation = requireNotNull(filesDatabase.property("projects")) { "files has no projects relation" }

private suspend fun found(reads: CollectionReads, search: String): List<RelationTarget> =
    assertIs<RepositoryResult.Content<List<RelationTarget>>>(FindRelationTargets(reads)(relation, search)).value

class FindProjectTargetsTest {
    private val items = listOf(
        treeItem("alpha", "Alpha"),
        treeItem("alpha-child", "Alpha child", parent = "alpha"),
        treeItem("alpha-grandchild", "Alpha grandchild", parent = "alpha-child"),
        treeItem("beta", "Beta"),
        treeItem("gamma", "Gamma", status = "done"),
        treeItem("gamma-child", "Gamma child", parent = "gamma"),
        treeItem("calendar", "Calendar", system = true),
    )

    @Test fun `the projects are offered in tree order each with the names above it`() = runTest {
        assertEquals(
            listOf(
                RelationTarget("alpha", "projects", "Alpha", null, listOf("Alpha")),
                RelationTarget("alpha-child", "projects", "Alpha child", null, listOf("Alpha", "Alpha child")),
                RelationTarget(
                    "alpha-grandchild", "projects", "Alpha grandchild", null,
                    listOf("Alpha", "Alpha child", "Alpha grandchild"),
                ),
                RelationTarget("beta", "projects", "Beta", null, listOf("Beta")),
                RelationTarget("gamma-child", "projects", "Gamma child", null, listOf("Gamma", "Gamma child")),
            ),
            found(ProjectsOnlyReads(items), ""),
        )
    }

    @Test fun `done archived and system projects are not offered but the child of a done one is`() = runTest {
        val ids = found(ProjectsOnlyReads(items + treeItem("arch", "Archived", status = "archived")), "").map { it.id }
        assertTrue("gamma" !in ids)
        assertTrue("arch" !in ids)
        assertTrue("calendar" !in ids)
        assertTrue("gamma-child" in ids)
    }

    @Test fun `a project the person only reads is not offered`() = runTest {
        val read = treeItem("theirs", "Theirs").copy(readOnly = true)

        assertTrue(found(ProjectsOnlyReads(items + read), "").none { it.id == "theirs" })
    }

    @Test fun `a search finds a project by its own name`() = runTest {
        assertEquals(listOf("alpha-grandchild"), found(ProjectsOnlyReads(items), "grandchild").map { it.id })
    }

    @Test fun `a search finds a project by the name of the project above it and ignores case`() = runTest {
        val reads = ProjectsOnlyReads(items)
        assertEquals(listOf("alpha", "alpha-child", "alpha-grandchild"), found(reads, "ALPHA").map { it.id })
        assertEquals(listOf("gamma-child"), found(reads, "gamma").map { it.id })
        assertEquals(listOf("alpha-child", "alpha-grandchild"), found(reads, "Alpha > Alpha child").map { it.id })
    }

    @Test fun `a search that matches nothing offers nothing`() = runTest {
        assertEquals(emptyList(), found(ProjectsOnlyReads(items), "nothing like it"))
    }

    @Test fun `a blank search offers every open project and at most twenty five`() = runTest {
        val many = (1..40).map { treeItem("p$it", "Project $it") }
        val targets = found(ProjectsOnlyReads(many), "   ")
        assertEquals(25, targets.size)
        assertEquals("p1", targets.first().id)
    }

    @Test fun `the whole tree is read in one query with the parent expanded and no server search`() = runTest {
        val reads = ProjectsOnlyReads(items)
        found(reads, "alpha")
        val query = reads.queries.single()
        assertEquals(listOf(PROJECT_PARENT_KEY), query.expand)
        assertEquals(null, query.search)
    }

    @Test fun `a failed read of the projects is that failure`() = runTest {
        val reads = ProjectsOnlyReads(items, RepositoryResult.Failure(FailureKind.UNAVAILABLE))
        val result = FindRelationTargets(reads)(relation, "alpha")
        assertEquals(FailureKind.UNAVAILABLE, assertIs<RepositoryResult.Failure>(result).kind)
    }

    @Test fun `a path holds a search by any name above or by its own and a blank one always`() {
        val path = listOf("Parent project", "Child project")
        assertTrue(path.pathMatches("child"))
        assertTrue(path.pathMatches(" PARENT "))
        assertTrue(path.pathMatches("project > child"))
        assertTrue(path.pathMatches(""))
        assertTrue(!path.pathMatches("grandchild"))
    }
}
