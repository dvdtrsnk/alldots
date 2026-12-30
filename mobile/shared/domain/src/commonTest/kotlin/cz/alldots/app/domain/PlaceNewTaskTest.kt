package cz.alldots.app.domain

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private val SPACE = Tenant.Space("s1")

private fun tree(vararg nodes: ProjectNode) = ProjectTree.of(nodes.toList())

private fun node(id: String, readOnly: Boolean = false) =
    ProjectNode(id, id, null, tenant = SPACE, readOnly = readOnly)

class PlaceNewTaskTest {
    private var read: RepositoryResult<ProjectTree> = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

    /** The id the server gave the project the device made as `device`, once the projects were read again. */
    private var server: String? = null

    private val catalog = object : CatalogRepository {
        override suspend fun projects(): RepositoryResult<List<ProjectRef>> = error("not used")

        override suspend fun projectTree(): RepositoryResult<ProjectTree> = read.also { server = "server" }

        override suspend fun people(): RepositoryResult<List<EntityRef>> = error("not used")
    }

    private val lastingIds = LastingIds { id -> server?.takeIf { id == "device" } ?: id }

    @Test fun `a project that got its server id while the projects were read is found by it`() = runTest {
        listOf("the read" to true, "the registry" to false).forEach { (name, inRead) ->
            server = null
            read = RepositoryResult.Content(if (inRead) tree(node("server")) else tree(node("other")))
            val tenants = ItemTenants()
            if (!inRead) tenants.learn(listOf("server"), SPACE)

            val place = PlaceNewTask(catalog, tenants, lastingIds)("device", null) { null }

            assertEquals(NewTaskPlace.Known(SPACE), place, name)
        }
    }

    @Test fun `a space of the registry is judged by what was read of it, else by the registry`() = runTest {
        val cases = listOf(
            Triple("nothing was ever read", null, NewTaskPlace.Known(SPACE)),
            Triple("nothing of it was read", tree(), NewTaskPlace.Known(SPACE)),
            Triple("read before", tree(node("other")), NewTaskPlace.Known(SPACE)),
            Triple("only read", tree(node("other", readOnly = true)), NewTaskPlace.Refused(FailureKind.REJECTED)),
        )
        val tenants = ItemTenants().apply { learn(listOf("p"), SPACE) }
        cases.forEach { (name, last, expected) ->
            assertEquals(expected, PlaceNewTask(catalog, tenants, lastingIds)("p", null) { last }, name)
        }
        tenants.learnRole(SPACE, readsOnly = true)
        assertEquals(
            NewTaskPlace.Refused(FailureKind.REJECTED),
            PlaceNewTask(catalog, tenants, lastingIds)("p", null) { null },
            "only the registry knows it is only read",
        )
    }
}
