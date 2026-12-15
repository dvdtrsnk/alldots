package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val ADDED = "Change oil"

/** What [FakeCollections.create] records for a task [ADDED] to [projectId]: one write with one relation. */
private fun createdIn(projectId: String) =
    listOf(Triple<String, String, Pair<String, String>?>(TASKS_DB, ADDED, "project" to projectId))

/**
 * An item created in the related collection of a project that has subprojects, over the fixtures of the all-projects
 * list. It is tied to the project of the list it is made in, with one relation, whether that list holds the
 * subprojects' items or only the project's own: never to a subproject of it and never to two projects. Coming back to
 * the list, it shows in the lists it belongs in and in no other.
 */
@OptIn(ExperimentalCoroutinesApi::class, ExperimentalEncodingApi::class)
class CollectionCreatedInSubtreeTest : ProjectSectionsTestBase() {
    private val server = SubtreeTaskServer(everyone)
    private val opened = mutableListOf<CollectionViewModel>()

    init {
        server.store("Parent task", listOf("p1"))
        server.store("Child task", listOf("p2"))
        server.store("Grandchild task", listOf("p3"))
        server.store("Other task", listOf("p4"))
        fake.schemaAnswer = { RepositoryResult.Content(testSchema.copy(databases = testSchema.databases + tasksDb)) }
        fake.queryAnswer = { database, query ->
            page(*(if (database.key == "tasks") tasksRead(query) else emptyList()).toTypedArray())
        }
        fake.createAnswer = {
            val (_, title, relation) = fake.creates.last()
            val edges = listOfNotNull(relation?.takeIf { (key, _) -> key == "project" }?.second)
            RepositoryResult.Content(server.asCollectionItem(server.store(title, edges)))
        }
    }

    @AfterTest fun closeTheLists() = opened.forEach(CollectionViewModel::close)

    /** The tasks the server answers a read: the project of a related scope, with its subtree when the scope says. */
    private fun tasksRead(query: CollectionQuery): List<CollectionItem> {
        val tasks = when (val scope = query.scope) {
            is CollectionScope.Related -> when (scope.propertyKey) {
                "project" -> server.tasksOf(scope.itemId, scope.includeSubprojects)
                else -> emptyList()
            }
            CollectionScope.Everything, is CollectionScope.Matching -> error("the test reads no such list")
        }
        return tasks.map(server::asCollectionItem)
    }

    private fun TestScope.openList(
        projectId: String,
        includeSubprojects: Boolean,
        database: String = "tasks",
        relation: String = "project",
    ): CollectionViewModel {
        val target = CollectionTarget.OfItem(database, relation, projectId, includeSubprojects)
        val list = factory.collectionViewModel(target)
        opened += list
        runCurrent()
        return list
    }

    /** The list of [projectId] in which a task is created and which then appears again, as it does after the item. */
    private fun TestScope.createIn(projectId: String, includeSubprojects: Boolean): CollectionViewModel {
        val list = openList(projectId, includeSubprojects)
        list.onAction(CollectionAction.Write.Create(ADDED))
        runCurrent()
        list.onAction(CollectionAction.Refresh)
        runCurrent()
        return list
    }

    private fun CollectionViewModel.rows() = state.value.sections.flatMap { it.rows }

    private fun CollectionViewModel.titles() = rows().map { it.title }.sorted()

    private fun CollectionViewModel.chips() = rows().associate { it.title to it.subproject }

    /** One create, with one relation to [projectId], and no other write of a relation. */
    private fun assertWrittenOnlyTo(projectId: String) {
        assertEquals(createdIn(projectId), fake.creates)
        assertEquals(listOf(projectId), server.tasks.last().projectIds)
        assertEquals(emptyList<String>(), fake.calls.filter { it.startsWith("link:") || it.startsWith("set:") })
        assertTrue(fake.projectMoves.isEmpty())
    }

    @Test fun `a task created in the list of a parent that holds its subprojects is written to the parent alone`() =
        runTest(dispatcher) {
            val parent = openList("p1", includeSubprojects = true)
            assertEquals(listOf("Child task", "Grandchild task", "Parent task"), parent.titles())

            parent.onAction(CollectionAction.Write.Create(ADDED))
            runCurrent()

            assertWrittenOnlyTo("p1")
            assertEquals(5, server.tasks.size)
        }

    @Test fun `the task created for the parent shows in its list as its own among the tasks of its subprojects`() =
        runTest(dispatcher) {
            val parent = createIn("p1", includeSubprojects = true)

            assertEquals(listOf("Change oil", "Child task", "Grandchild task", "Parent task"), parent.titles())
            assertEquals(
                mapOf(
                    ADDED to null,
                    "Child task" to "Child project",
                    "Grandchild task" to "Grandchild project",
                    "Parent task" to null,
                ),
                parent.chips(),
            )
        }

    @Test fun `the task created for the parent is not in the related list of its subproject`() = runTest(dispatcher) {
        createIn("p1", includeSubprojects = true)

        assertEquals(listOf("Child task", "Grandchild task"), openList("p2", includeSubprojects = true).titles())
        assertEquals(listOf("Child task"), openList("p2", includeSubprojects = false).titles())
    }

    @Test fun `the task created for the parent is in the related list of the parent that leaves its subprojects out`() =
        runTest(dispatcher) {
            createIn("p1", includeSubprojects = true)

            assertEquals(listOf("Change oil", "Parent task"), openList("p1", includeSubprojects = false).titles())
        }

    @Test fun `a task created in the list of a parent that leaves its subprojects out is written to the parent`() =
        runTest(dispatcher) {
            val parent = createIn("p1", includeSubprojects = false)

            assertWrittenOnlyTo("p1")
            assertEquals(listOf("Change oil", "Parent task"), parent.titles())
            assertEquals(listOf("Child task", "Grandchild task"), openList("p2", includeSubprojects = true).titles())
            assertEquals(
                listOf("Change oil", "Child task", "Grandchild task", "Parent task"),
                openList("p1", includeSubprojects = true).titles(),
            )
        }

    @Test fun `a task created in the list of a subproject is written to the subproject and not to its parent`() =
        runTest(dispatcher) {
            val child = openList("p2", includeSubprojects = true)

            child.onAction(CollectionAction.Write.Create(ADDED))
            runCurrent()

            assertWrittenOnlyTo("p2")
            assertEquals(5, server.tasks.size)
        }

    @Test fun `the task created for the subproject shows in its list and in the list of the parent under its name`() =
        runTest(dispatcher) {
            val child = createIn("p2", includeSubprojects = true)

            assertEquals(listOf("Change oil", "Child task", "Grandchild task"), child.titles())
            assertEquals(null, child.chips().getValue(ADDED))

            val parent = openList("p1", includeSubprojects = true)

            assertEquals(listOf("Change oil", "Child task", "Grandchild task", "Parent task"), parent.titles())
            assertEquals("Child project", parent.chips().getValue(ADDED))
        }

    @Test fun `the task created for the subproject is not in the list of the parent that leaves its subprojects out`() =
        runTest(dispatcher) {
            createIn("p2", includeSubprojects = true)

            assertEquals(listOf("Parent task"), openList("p1", includeSubprojects = false).titles())
        }

    @Test fun `a task created in the related list of a subproject that leaves its own subprojects out is its own`() =
        runTest(dispatcher) {
            val child = createIn("p2", includeSubprojects = false)

            assertWrittenOnlyTo("p2")
            assertEquals(listOf("Change oil", "Child task"), child.titles())
            assertEquals(listOf("Parent task"), openList("p1", includeSubprojects = false).titles())
            assertEquals(
                listOf("Change oil", "Child task", "Grandchild task", "Parent task"),
                openList("p1", includeSubprojects = true).titles(),
            )
        }

    @Test fun `a file uploaded into the list of a parent that holds its subprojects is attached to the parent`() =
        runTest(dispatcher) {
            val files = openList("p1", includeSubprojects = true, database = "files", relation = "projects")

            files.onAction(CollectionAction.Write.Upload("a.pdf", "application/pdf", Base64.encode(byteArrayOf(1))))
            runCurrent()

            assertEquals(Triple("a.pdf", "application/pdf", "projects" to "p1"), fake.uploads.single())
            val reloaded = fake.queries.last().scope
            assertEquals(CollectionScope.Related("projects", "p1", includeSubprojects = true), reloaded)
            assertEquals(emptyList<String>(), fake.calls.filter { it.startsWith("link:") || it.startsWith("set:") })
        }
}
