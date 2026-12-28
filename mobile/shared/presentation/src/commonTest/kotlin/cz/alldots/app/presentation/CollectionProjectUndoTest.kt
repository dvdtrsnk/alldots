package cz.alldots.app.presentation

import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ShownTarget
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** What moving a project in the tree leaves in the undo center. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionProjectUndoTest : ProjectSectionsTestBase() {
    @Test fun `a project move is put back under its old parent by undo and repeated by redo`() = runTest(dispatcher) {
        fake.moveProjectAnswer = { RepositoryResult.Content(ProjectMoveOutcome.Moved) }
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { work.undo.recorded.collect { kinds += it } }
        val vm = open()

        vm.move("p4", "p2")
        runCurrent()
        work.undo.undo()
        runCurrent()
        work.undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.MOVE_ITEM), kinds)
        assertEquals(listOf<Pair<String, String?>>("p4" to "p2", "p4" to null, "p4" to "p2"), fake.projectMoves)
        assertEquals<List<ShownTarget?>>(
            listOf(ShownTarget("p2"), ShownTarget(null)),
            fake.shownTargets.drop(1),
            "Undo and redo each name where the other step left the project",
        )
        vm.close()
    }
}
