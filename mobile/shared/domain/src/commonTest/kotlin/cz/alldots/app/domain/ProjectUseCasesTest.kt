package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectTreeRefusal
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class MoveProjectTest {
    private val tree = ProjectTree.of(listOf(node("a"), node("b"), node("a1", "a"), node("sys", system = true)))

    @Test fun `a valid move is one write of the parent`() = runTest {
        val writes = RecordingWrites()
        val outcome = MoveProject(writes)(tree, "a1", "b")
        assertEquals(RepositoryResult.Content(ProjectMoveOutcome.Moved), outcome)
        assertEquals<List<Pair<String, String?>>>(listOf("a1" to "b"), writes.moves)
    }

    @Test fun `a move names the parent the person saw the project under`() = runTest {
        val writes = RecordingWrites()
        MoveProject(writes)(tree, "a1", "b")
        MoveProject(writes)(tree, "b", "a")
        assertEquals<List<ShownTarget?>>(listOf(ShownTarget("a"), ShownTarget(null)), writes.movedOver)
    }

    @Test fun `clearing the parent writes null`() = runTest {
        val writes = RecordingWrites()
        MoveProject(writes)(tree, "a1", null)
        assertEquals(listOf<Pair<String, String?>>("a1" to null), writes.moves)
    }

    @Test fun `a project under itself is refused without a write`() = runTest {
        val writes = RecordingWrites()
        val outcome = MoveProject(writes)(tree, "a", "a")
        assertEquals(RepositoryResult.Content(ProjectMoveOutcome.Refused(ProjectTreeRefusal.OWN_PARENT)), outcome)
        assertTrue(writes.moves.isEmpty())
    }

    @Test fun `a project under its own subproject is refused without a write`() = runTest {
        val writes = RecordingWrites()
        val outcome = MoveProject(writes)(tree, "a", "a1")
        assertEquals(RepositoryResult.Content(ProjectMoveOutcome.Refused(ProjectTreeRefusal.CYCLE)), outcome)
        assertTrue(writes.moves.isEmpty())
    }

    @Test fun `a system project is refused without a write`() = runTest {
        val writes = RecordingWrites()
        val outcome = MoveProject(writes)(tree, "a", "sys")
        assertEquals(
            RepositoryResult.Content(ProjectMoveOutcome.Refused(ProjectTreeRefusal.SYSTEM_NOT_NESTABLE)),
            outcome,
        )
        assertTrue(writes.moves.isEmpty())
    }

    @Test fun `a refusal the tree could not see is the server's and passes through`() = runTest {
        val writes = RecordingWrites(onMove = {
            RepositoryResult.Content(ProjectMoveOutcome.Refused(ProjectTreeRefusal.DEPTH_EXCEEDED))
        })
        val outcome = MoveProject(writes)(tree, "a1", "b")
        assertEquals(RepositoryResult.Content(ProjectMoveOutcome.Refused(ProjectTreeRefusal.DEPTH_EXCEEDED)), outcome)
        assertEquals(1, writes.moves.size)
    }

    @Test fun `any other failure stays its kind`() = runTest {
        val writes = RecordingWrites(onMove = { failure(FailureKind.UNAVAILABLE) })
        assertEquals(failure(FailureKind.UNAVAILABLE), MoveProject(writes)(tree, "a1", "b"))
    }
}

class CloseSubprojectsTest {
    private val items = listOf(
        treeItem("p", status = "done"),
        treeItem("c1", parent = "p"),
        treeItem("c1x", parent = "c1"),
        treeItem("c2", parent = "p", status = "done"),
        treeItem("c2x", parent = "c2", status = "inProgress"),
        treeItem("c3", parent = "p", status = "archived"),
        treeItem("other"),
    )
    private val context = ProjectContext(nestedProjectsDatabase, items)

    @Test fun `only the active projects below are written each with its own version and the status`() = runTest {
        val writes = RecordingWrites()
        val closed = CloseSubprojects(writes)(context, "p", "done")
        assertEquals(RepositoryResult.Content(3), closed)
        val status = mapOf<String, FieldValue?>("status" to FieldValue.Choices(listOf("done")))
        assertEquals(
            listOf(Triple("c1", "v-c1", status), Triple("c1x", "v-c1x", status), Triple("c2x", "v-c2x", status)),
            writes.updates,
        )
    }

    @Test fun `a project outside the subtree and a closed subproject are left alone`() = runTest {
        val writes = RecordingWrites()
        CloseSubprojects(writes)(context, "p", "archived")
        assertTrue(writes.updates.none { it.first in setOf("other", "c2", "c3", "p") })
        assertEquals(
            FieldValue.Choices(listOf("archived")),
            writes.updates.map { it.third.getValue("status") }.toSet().single(),
        )
    }

    @Test fun `a project with nothing active below closes nothing and writes nothing`() = runTest {
        val writes = RecordingWrites()
        assertEquals(RepositoryResult.Content(0), CloseSubprojects(writes)(context, "c3", "done"))
        assertEquals(RepositoryResult.Content(0), CloseSubprojects(writes)(context, "unknown", "done"))
        assertTrue(writes.updates.isEmpty())
    }

    @Test fun `the first write that fails stops it and is the answer`() = runTest {
        val writes = RecordingWrites(onUpdate = { id ->
            if (id == "c1x") failure(FailureKind.REJECTED) else RepositoryResult.Content(treeItem(id))
        })
        val closed = CloseSubprojects(writes)(context, "p", "done")
        assertEquals(failure(FailureKind.REJECTED), closed)
        assertEquals(listOf("c1", "c1x"), writes.updates.map { it.first })
    }

    @Test fun `a project the person only reads is not closed`() = runTest {
        val writes = RecordingWrites()
        val below = listOf(
            treeItem("p", status = "done"),
            treeItem("open", parent = "p"),
            treeItem("over", parent = "p", status = "done"),
            treeItem("read", parent = "p").copy(readOnly = true),
        )

        val closed = CloseSubprojects(writes)(ProjectContext(nestedProjectsDatabase, below), "p", "done")

        assertEquals(RepositoryResult.Content(1), closed)
        assertEquals(listOf("open"), writes.updates.map { it.first })
    }

    @Test fun `closing where a shared project could not be read does not answer that all was closed`() = runTest {
        val writes = RecordingWrites()
        val below = listOf(treeItem("p", status = "done"), treeItem("open", parent = "p"))
        val context = ProjectContext(nestedProjectsDatabase, below, unavailableProjects = listOf("Shared"))

        val closed = CloseSubprojects(writes)(context, "p", "done")

        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), closed)
        assertEquals(listOf("open"), writes.updates.map { it.first })
    }
}
