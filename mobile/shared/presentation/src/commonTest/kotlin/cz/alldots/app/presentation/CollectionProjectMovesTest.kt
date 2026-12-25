package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemMoveAudience
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.ProjectTreeRefusal
import cz.alldots.app.domain.PROJECT_TREE_MAX_DEPTH
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Putting a project under another, or at the top level, in the sections of the all-projects list. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionProjectMovesTest : ProjectSectionsTestBase() {
    @Test fun `a move shows the project under its new parent at once and writes it once`() = runTest(dispatcher) {
        val answer = CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>()
        fake.moveProjectAnswer = { answer.await() }
        val vm = open()

        vm.move("p4", "p2")
        runCurrent()

        assertEquals(
            listOf(SECTION_A to listOf("p1@0-", "p2@1-", "p4@2"), UNSORTED to listOf("p4@0")),
            vm.layout(),
        )
        assertTrue(vm.rowOf(UNSORTED, "p4").hasParent)
        assertEquals(listOf<Pair<String, String?>>("p4" to "p2"), fake.projectMoves)
        assertNull(vm.state.value.writeFailure)
        assertNull(vm.refusal())
        answer.complete(RepositoryResult.Content(ProjectMoveOutcome.Moved))
        runCurrent()
        vm.close()
    }

    @Test fun `a move opens the parent that was closed`() = runTest(dispatcher) {
        fake.moveProjectAnswer = { CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>().await() }
        val vm = open()
        vm.onAction(CollectionAction.Tree.ToggleExpanded("p1"))

        vm.move("p4", "p1")
        runCurrent()

        assertEquals(listOf("p1@0-", "p2@1", "p4@1"), vm.layout().first().second)
        vm.close()
    }

    @Test fun `a move that went through reads the collection again and shows what the server holds`() =
        runTest(dispatcher) {
            val vm = open()
            val readsBefore = fake.queries.size
            val moved = treeProject("p4", "Other project", "p2")
            all = listOf(parentProject, childProject, grandchildProject, moved)
            matching = listOf(parentProject, childProject, moved)

            vm.move("p4", "p2")
            runCurrent()

            assertEquals(readsBefore + 2, fake.queries.size)
            assertEquals(
                listOf(SECTION_A to listOf("p1@0-", "p2@1-", "p4@2"), UNSORTED to listOf("p4@0")),
                vm.layout(),
            )
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `a move the server refuses is undone and its reason is shown`() = runTest(dispatcher) {
        fake.moveProjectAnswer = {
            RepositoryResult.Content(ProjectMoveOutcome.Refused(ProjectTreeRefusal.DEPTH_EXCEEDED))
        }
        val vm = open()

        vm.move("p4", "p2")
        runCurrent()

        assertEquals(startLayout, vm.layout())
        assertEquals(ProjectTreeRefusal.DEPTH_EXCEEDED, vm.refusal())
        assertNull(vm.state.value.writeFailure)
        assertEquals(1, fake.projectMoves.size)
        vm.close()
    }

    @Test fun `a move that fails is undone and its kind is the write failure`() = runTest(dispatcher) {
        fake.moveProjectAnswer = { failure(FailureKind.UNAVAILABLE) }
        val vm = open()

        vm.move("p4", "p2")
        runCurrent()

        assertEquals(startLayout, vm.layout())
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
        assertNull(vm.refusal())
        vm.close()
    }

    @Test fun `a failed move leaves the rows a newer read replaced`() = runTest(dispatcher) {
        val answer = CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>()
        fake.moveProjectAnswer = { answer.await() }
        val vm = open()
        vm.move("p4", "p2")
        runCurrent()
        val child = treeProject("p2", "Child project", "p1", tags = listOf("a"))
        all = listOf(parentProject, child, treeProject("p4", "Other project", "p1"))
        matching = all
        vm.onAction(CollectionAction.Refresh)
        runCurrent()

        answer.complete(failure(FailureKind.UNAVAILABLE))
        runCurrent()

        assertEquals(
            listOf(SECTION_A to listOf("p1@0-", "p2@1", "p4@1"), UNSORTED to listOf("p4@0")),
            vm.layout(),
        )
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
        vm.close()
    }

    @Test fun `a project cannot be put under itself and nothing is written`() = runTest(dispatcher) {
        val vm = open()

        vm.move("p1", "p1")
        runCurrent()

        assertEquals(ProjectTreeRefusal.OWN_PARENT, vm.refusal())
        assertEquals(startLayout, vm.layout())
        assertTrue(fake.projectMoves.isEmpty())
        vm.close()
    }

    @Test fun `a project cannot be put under its own subproject and nothing is written`() = runTest(dispatcher) {
        val vm = open()

        vm.move("p1", "p2")
        runCurrent()

        assertEquals(ProjectTreeRefusal.CYCLE, vm.refusal())
        assertEquals(startLayout, vm.layout())
        assertTrue(fake.projectMoves.isEmpty())
        vm.close()
    }

    @Test fun `a project cannot be put under a project further down its own subtree`() = runTest(dispatcher) {
        val vm = open()

        vm.move("p1", "p3")
        runCurrent()

        assertEquals(ProjectTreeRefusal.CYCLE, vm.refusal())
        assertTrue(fake.projectMoves.isEmpty())
        vm.close()
    }

    @Test fun `a system project is not nested and nothing is written`() = runTest(dispatcher) {
        val calendar = treeProject("s", "Calendar project", status = null, system = true)
        all = everyone + calendar
        val vm = open()

        vm.move("p4", "s")
        runCurrent()

        assertEquals(ProjectTreeRefusal.SYSTEM_NOT_NESTABLE, vm.refusal())
        assertTrue(fake.projectMoves.isEmpty())
        vm.close()
    }

    @Test fun `a tree that would grow too deep is refused and nothing is written`() = runTest(dispatcher) {
        all = chain(PROJECT_TREE_MAX_DEPTH) + otherProject
        matching = all
        val vm = open()

        vm.move("p4", "l$PROJECT_TREE_MAX_DEPTH")
        runCurrent()

        assertEquals(ProjectTreeRefusal.DEPTH_EXCEEDED, vm.refusal())
        assertTrue(fake.projectMoves.isEmpty())
        vm.close()
    }

    @Test fun `a project goes under the deepest allowed parent`() = runTest(dispatcher) {
        all = chain(PROJECT_TREE_MAX_DEPTH - 1) + otherProject
        matching = all
        val vm = open()

        vm.move("p4", "l${PROJECT_TREE_MAX_DEPTH - 1}")
        runCurrent()

        assertNull(vm.refusal())
        assertEquals(listOf<Pair<String, String?>>("p4" to "l${PROJECT_TREE_MAX_DEPTH - 1}"), fake.projectMoves)
        vm.close()
    }

    @Test fun `clearing the parent shows the project at the top level and writes a null parent`() =
        runTest(dispatcher) {
            fake.moveProjectAnswer = { CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>().await() }
            val vm = open()

            vm.onAction(CollectionAction.Tree.ClearParent("p2"))
            runCurrent()

            assertEquals(listOf(SECTION_A to listOf("p1@0", "p2@0"), UNSORTED to listOf("p4@0")), vm.layout())
            assertTrue(!vm.rowOf(SECTION_A, "p2").hasParent)
            assertEquals(listOf<Pair<String, String?>>("p2" to null), fake.projectMoves)
            vm.close()
        }

    @Test fun `a move under the parent the project already has writes nothing`() = runTest(dispatcher) {
        val vm = open()

        vm.move("p2", "p1")
        runCurrent()

        assertTrue(fake.projectMoves.isEmpty())
        assertEquals(startLayout, vm.layout())
        vm.close()
    }

    @Test fun `clearing the parent of a top level project writes nothing`() = runTest(dispatcher) {
        val vm = open()

        vm.onAction(CollectionAction.Tree.ClearParent("p1"))
        runCurrent()

        assertTrue(fake.projectMoves.isEmpty())
        vm.close()
    }

    @Test fun `a move of a project the list does not hold writes nothing`() = runTest(dispatcher) {
        val vm = open()

        vm.move("missing", "p1")
        vm.onAction(CollectionAction.Tree.ClearParent("missing"))
        runCurrent()

        assertTrue(fake.projectMoves.isEmpty())
        assertNull(vm.refusal())
        vm.close()
    }

    @Test fun `a move under a project the list does not hold writes nothing`() = runTest(dispatcher) {
        val vm = open()

        vm.move("p4", "missing")
        runCurrent()

        assertTrue(fake.projectMoves.isEmpty())
        assertEquals(startLayout, vm.layout())
        vm.close()
    }

    @Test fun `a second move of a project whose move is still being written is ignored`() = runTest(dispatcher) {
        val answer = CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>()
        fake.moveProjectAnswer = { answer.await() }
        val vm = open()
        vm.move("p4", "p2")
        runCurrent()

        vm.move("p4", "p1")
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("p4" to "p2"), fake.projectMoves)
        assertEquals(
            listOf(SECTION_A to listOf("p1@0-", "p2@1-", "p4@2"), UNSORTED to listOf("p4@0")),
            vm.layout(),
        )
        answer.complete(RepositoryResult.Content(ProjectMoveOutcome.Moved))
        runCurrent()
        vm.close()
    }

    @Test fun `a move of one project does not wait for the write of another`() = runTest(dispatcher) {
        fake.moveProjectAnswer = { CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>().await() }
        val vm = open()
        vm.move("p4", "p2")
        runCurrent()

        vm.onAction(CollectionAction.Tree.ClearParent("p2"))
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("p4" to "p2", "p2" to null), fake.projectMoves)
        vm.close()
    }

    @Test fun `the next move clears the reason of the last refusal`() = runTest(dispatcher) {
        val vm = open()
        vm.move("p1", "p1")
        runCurrent()
        assertEquals(ProjectTreeRefusal.OWN_PARENT, vm.refusal())

        vm.move("p4", "p1")
        runCurrent()

        assertNull(vm.refusal())
        vm.close()
    }

    @Test fun `dismissing the write failure also dismisses the reason of a refusal`() = runTest(dispatcher) {
        val vm = open()
        vm.move("p1", "p1")
        runCurrent()

        vm.onAction(CollectionAction.DismissWriteFailure)

        assertNull(vm.refusal())
        assertEquals(startLayout, vm.layout())
        vm.close()
    }

    @Test fun `dismissing with no refusal to dismiss changes nothing`() = runTest(dispatcher) {
        val vm = open()
        val before = vm.state.value

        vm.onAction(CollectionAction.DismissWriteFailure)

        assertEquals(before, vm.state.value)
        vm.close()
    }

    @Test fun `a project that gains its first child is opened and one the person closed stays closed`() =
        runTest(dispatcher) {
            val vm = open()
            vm.onAction(CollectionAction.Tree.ToggleExpanded("p1"))
            all = everyone + treeProject("p5", "First", parentId = "p4")
            matching = all

            vm.onAction(CollectionAction.Refresh)
            runCurrent()

            assertEquals(listOf("p1@0+"), vm.layout().first().second)
            assertEquals(listOf("p4@0-", "p5@1"), vm.layout().last().second)
            vm.close()
        }

    // A move that leaves the tenant of the project.

    private val moves = FakeItemMoves()

    private fun TestScope.openWithMoves(): CollectionViewModel {
        serve()
        val factory = CollectionViewModelFactory(fake, fake, items = work.itemRepository, moves = moves)
        val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
        runCurrent()
        return vm
    }

    private val sharedParent = ProjectRef("p2", "Child project", spaceId = "space-a")

    @Test fun `a move to another tenant puts the row back and moves only once confirmed`() = runTest(dispatcher) {
        fake.moveProjectAnswer = { RepositoryResult.Content(ProjectMoveOutcome.NeedsItemMove(sharedParent)) }
        val vm = openWithMoves()

        vm.move("p4", "p2")
        runCurrent()

        assertEquals(startLayout, vm.layout())
        assertEquals(ItemMoveAudience.OTHERS_SEE, vm.state.value.move.offer?.audience)
        assertEquals(listOf("preview p4 p2"), moves.calls)

        vm.onAction(CollectionAction.ConfirmMove)
        runCurrent()

        assertEquals(listOf("preview p4 p2", "move p4 p2 Space(id=space-a)"), moves.calls)
        assertEquals(ItemMoveView(), vm.state.value.move)
        vm.close()
    }

    @Test fun `a dismissed move to another tenant writes nothing`() = runTest(dispatcher) {
        fake.moveProjectAnswer = { RepositoryResult.Content(ProjectMoveOutcome.NeedsItemMove(sharedParent)) }
        val vm = openWithMoves()
        vm.move("p4", "p2")
        runCurrent()

        vm.onAction(CollectionAction.DismissMove)
        vm.onAction(CollectionAction.ConfirmMove)
        runCurrent()

        assertEquals(listOf("preview p4 p2"), moves.calls)
        assertEquals(ItemMoveView(), vm.state.value.move)
        assertEquals(startLayout, vm.layout())
        vm.close()
    }

    @Test fun `clearing a parent that leaves the tenant asks first`() = runTest(dispatcher) {
        fake.moveProjectAnswer = { RepositoryResult.Content(ProjectMoveOutcome.NeedsItemMove(null)) }
        val vm = openWithMoves()

        vm.onAction(CollectionAction.Tree.ClearParent("p2"))
        runCurrent()

        assertEquals(startLayout, vm.layout())
        assertEquals(listOf("preview p2 null"), moves.calls)
        assertNull(vm.state.value.move.offer?.projectId)
        vm.close()
    }

    @Test fun `each refusal of sharing is shown and nothing is moved`() = runTest(dispatcher) {
        ItemMoveRefusal.entries.forEach { refusal ->
            fake.moveProjectAnswer = { RepositoryResult.Content(ProjectMoveOutcome.RefusedBySharing(refusal)) }
            val vm = openWithMoves()

            vm.move("p4", "p2")
            runCurrent()

            assertEquals(ItemMoveView(refusal = refusal), vm.state.value.move, "$refusal")
            assertEquals(startLayout, vm.layout(), "$refusal")
            vm.close()
        }
        assertTrue(moves.calls.isEmpty())
    }
}
