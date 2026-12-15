package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectTreeRefusal
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.ValueKind
import cz.alldots.app.domain.ValueOrigin
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Dropping a project that lies under another on a section of the all-projects list. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionProjectSectionDropTest : ProjectSectionsTestBase() {
    private val savedChild = treeProject("p2", "Child project", tags = listOf("b"))

    /** The server after the clearing and the new tag of [childProject]: it holds [savedChild] and nothing under p1. */
    private fun serverHoldsMovedChild() {
        val grandchild = treeProject("p3", "Grandchild project", "p2", "done", tags = listOf("b"))
        all = listOf(parentProject, savedChild, grandchild, otherProject)
        matching = listOf(parentProject, savedChild, otherProject)
    }

    @Test fun `a project without a parent dropped on another section is moved as before with no parent written`() =
        runTest(dispatcher) {
            val answer = CompletableDeferred<RepositoryResult<CollectionItem>>()
            fake.updateAnswer = { answer.await() }
            val vm = open()

            vm.moveToSection("p1", "a", "b")
            runCurrent()

            assertEquals(listOf("update:p1:v-p1"), fake.writeOrder)
            assertEquals(
                mapOf<String, FieldValue?>(
                    "tags" to FieldValue.Choices(listOf("b")),
                ),
                fake.updates.single().third,
            )
            assertTrue(fake.projectMoves.isEmpty())
            assertEquals(
                listOf(
                    SECTION_A to listOf("p2@0"),
                    SECTION_B to listOf("p1@0-", "p2@1"),
                    UNSORTED to listOf("p4@0"),
                ),
                vm.layout(),
            )
            answer.complete(RepositoryResult.Content(treeProject("p1", "Parent project", tags = listOf("b"))))
            runCurrent()
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `a project without a parent dropped on its own section writes nothing`() = runTest(dispatcher) {
        val vm = open()

        vm.moveToSection("p1", "a", "a")
        runCurrent()

        assertTrue(fake.writeOrder.isEmpty())
        assertEquals(startLayout, vm.layout())
        vm.close()
    }

    @Test fun `a nested project dropped on another section leaves its parent first and then writes its tags`() =
        runTest(dispatcher) {
            val clear = CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>()
            val save = CompletableDeferred<RepositoryResult<CollectionItem>>()
            fake.moveProjectAnswer = { clear.await() }
            fake.updateAnswer = { save.await() }
            val vm = open()
            val readsBefore = fake.queries.size

            vm.moveToSection("p2", "a", "b")
            runCurrent()

            assertEquals(listOf("parent:p2:null"), fake.writeOrder)
            assertEquals(
                listOf(SECTION_A to listOf("p1@0"), SECTION_B to listOf("p2@0"), UNSORTED to listOf("p4@0")),
                vm.layout(),
            )
            assertTrue(!vm.rowOf(SECTION_B, "p2").hasParent)

            clear.complete(RepositoryResult.Content(ProjectMoveOutcome.Moved))
            runCurrent()
            assertEquals(listOf("parent:p2:null", "update:p2:v-p2"), fake.writeOrder)
            assertEquals(
                mapOf<String, FieldValue?>(
                    "tags" to FieldValue.Choices(listOf("b")),
                ),
                fake.updates.single().third,
            )
            assertEquals(readsBefore, fake.queries.size)

            serverHoldsMovedChild()
            save.complete(RepositoryResult.Content(savedChild))
            runCurrent()
            assertEquals(readsBefore + 2, fake.queries.size)
            assertEquals(
                listOf(SECTION_A to listOf("p1@0"), SECTION_B to listOf("p2@0"), UNSORTED to listOf("p4@0")),
                vm.layout(),
            )
            assertNull(vm.state.value.writeFailure)
            assertNull(vm.refusal())
            vm.close()
        }

    @Test fun `a nested project dropped on the unsorted section leaves its parent and loses its tags`() =
        runTest(dispatcher) {
            fake.updateAnswer = { RepositoryResult.Content(treeProject("p2", "Child project")) }
            val vm = open()

            vm.moveToSection("p2", "a", "")
            runCurrent()

            assertEquals(listOf("parent:p2:null", "update:p2:v-p2"), fake.writeOrder)
            assertEquals(
                mapOf<String, FieldValue?>("tags" to null),
                fake.updates.single().third,
            )
            vm.close()
        }

    @Test fun `a nested project dropped on the section it came from only leaves its parent`() = runTest(dispatcher) {
        val vm = open()
        val cleared = treeProject("p2", "Child project", tags = listOf("a"))
        all = listOf(parentProject, cleared, grandchildProject, otherProject)
        matching = listOf(parentProject, cleared, otherProject)

        vm.moveToSection("p2", "a", "a")
        runCurrent()

        assertEquals(listOf("parent:p2:null"), fake.writeOrder)
        assertTrue(fake.updates.isEmpty())
        assertEquals(listOf(SECTION_A to listOf("p1@0", "p2@0"), UNSORTED to listOf("p4@0")), vm.layout())
        vm.close()
    }

    @Test fun `a nested project dropped on a section that shows it only through its parent writes no tags`() =
        runTest(dispatcher) {
            val parent = treeProject("p1", "Parent project", tags = listOf("a", "b"))
            all = listOf(parent, childProject, grandchildProject, otherProject)
            matching = listOf(parent, childProject, otherProject)
            val vm = open()
            val shownTwice = listOf("p1@0-", "p2@1")
            assertEquals(
                listOf(SECTION_A to shownTwice, SECTION_B to shownTwice, UNSORTED to listOf("p4@0")),
                vm.layout(),
            )
            val cleared = treeProject("p2", "Child project", tags = listOf("a"))
            all = listOf(parent, cleared, grandchildProject, otherProject)
            matching = listOf(parent, cleared, otherProject)

            vm.moveToSection("p2", "b", "b")
            runCurrent()

            assertEquals(listOf("parent:p2:null"), fake.writeOrder)
            assertTrue(fake.updates.isEmpty())
            assertEquals(
                listOf(
                    SECTION_A to listOf("p1@0", "p2@0"),
                    SECTION_B to listOf("p1@0"),
                    UNSORTED to listOf("p4@0"),
                ),
                vm.layout(),
            )
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `a nested project dropped on a section whose value it already holds only leaves its parent`() =
        runTest(dispatcher) {
            val parent = treeProject("p1", "Parent project", tags = listOf("a", "b"))
            all = listOf(parent, childProject, grandchildProject, otherProject)
            matching = listOf(parent, childProject, otherProject)
            val vm = open()
            val cleared = treeProject("p2", "Child project", tags = listOf("a"))
            all = listOf(parent, cleared, grandchildProject, otherProject)
            matching = listOf(parent, cleared, otherProject)

            vm.moveToSection("p2", "b", "a")
            runCurrent()

            assertEquals(listOf("parent:p2:null"), fake.writeOrder)
            assertTrue(fake.updates.isEmpty())
            assertEquals(
                listOf(
                    SECTION_A to listOf("p1@0", "p2@0"),
                    SECTION_B to listOf("p1@0"),
                    UNSORTED to listOf("p4@0"),
                ),
                vm.layout(),
            )
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `a tagged project dropped on the unsorted section that shows it under its parent keeps its tags`() =
        runTest(dispatcher) {
            val untaggedParent = treeProject("p1", "Parent project")
            val tagged = treeProject("p2", "Child project", parentId = "p1", tags = listOf("a"))
            all = listOf(untaggedParent, tagged, otherProject)
            matching = all
            val vm = open()
            assertEquals(
                listOf(SECTION_A to listOf("p2@0"), UNSORTED to listOf("p1@0-", "p2@1", "p4@0")),
                vm.layout(),
            )
            val cleared = treeProject("p2", "Child project", tags = listOf("a"))
            all = listOf(untaggedParent, cleared, otherProject)
            matching = all

            vm.moveToSection("p2", "", "")
            runCurrent()

            assertEquals(listOf("parent:p2:null"), fake.writeOrder)
            assertTrue(fake.updates.isEmpty())
            assertEquals(
                listOf(SECTION_A to listOf("p2@0"), UNSORTED to listOf("p1@0", "p4@0")),
                vm.layout(),
            )
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `a project at the top level of a section but under a parent elsewhere still leaves that parent`() =
        runTest(dispatcher) {
            val both = treeProject("p6", "Child in two sections", parentId = "p1", tags = listOf("a", "b"))
            all = everyone + both
            matching = matching + both
            val saved = treeProject("p6", "Child in two sections", tags = listOf("a"))
            fake.updateAnswer = { RepositoryResult.Content(saved) }
            val vm = open()

            vm.moveToSection("p6", "b", "a")
            runCurrent()

            assertEquals(listOf("parent:p6:null", "update:p6:v-p6"), fake.writeOrder)
            assertEquals(
                mapOf<String, FieldValue?>(
                    "tags" to FieldValue.Choices(listOf("a")),
                ),
                fake.updates.single().third,
            )
            vm.close()
        }

    @Test fun `a refused clearing writes no tags puts the project back and shows the reason`() = runTest(dispatcher) {
        fake.moveProjectAnswer = {
            RepositoryResult.Content(ProjectMoveOutcome.Refused(ProjectTreeRefusal.SYSTEM_NOT_NESTABLE))
        }
        val vm = open()
        val readsBefore = fake.queries.size

        vm.moveToSection("p2", "a", "b")
        runCurrent()

        assertEquals(listOf("parent:p2:null"), fake.writeOrder)
        assertTrue(fake.updates.isEmpty())
        assertEquals(startLayout, vm.layout())
        assertEquals(ProjectTreeRefusal.SYSTEM_NOT_NESTABLE, vm.refusal())
        assertNull(vm.state.value.writeFailure)
        assertEquals(readsBefore, fake.queries.size)
        assertEquals(listOf("p1", "p2"), vm.section(SECTION_A).rows.map { it.id })
        vm.close()
    }

    @Test fun `a failing clearing writes no tags puts the project back and shows the failure`() = runTest(dispatcher) {
        fake.moveProjectAnswer = { failure(FailureKind.UNAVAILABLE) }
        val vm = open()
        val readsBefore = fake.queries.size

        vm.moveToSection("p2", "a", "b")
        runCurrent()

        assertEquals(listOf("parent:p2:null"), fake.writeOrder)
        assertTrue(fake.updates.isEmpty())
        assertEquals(startLayout, vm.layout())
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.writeFailure?.kind)
        assertNull(vm.refusal())
        assertEquals(readsBefore, fake.queries.size)
        vm.close()
    }

    @Test fun `a refused clearing leaves the project a newer read replaced`() = runTest(dispatcher) {
        val clear = CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>()
        fake.moveProjectAnswer = { clear.await() }
        val vm = open()
        vm.moveToSection("p2", "a", "b")
        runCurrent()
        val replaced = treeProject("p2", "Child project", parentId = "p1", tags = listOf("z"))
        all = listOf(parentProject, replaced, otherProject)
        matching = all
        vm.onAction(CollectionAction.Refresh)
        runCurrent()
        val shown = vm.layout()

        clear.complete(RepositoryResult.Content(ProjectMoveOutcome.Refused(ProjectTreeRefusal.DEPTH_EXCEEDED)))
        runCurrent()

        assertEquals(shown, vm.layout())
        assertTrue(vm.state.value.sections.any { it.key == "z" })
        assertEquals(ProjectTreeRefusal.DEPTH_EXCEEDED, vm.refusal())
        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `a failing tag write after the clearing keeps the clearing puts the tags back and reads again`() =
        runTest(dispatcher) {
            val save = CompletableDeferred<RepositoryResult<CollectionItem>>()
            fake.updateAnswer = { save.await() }
            val vm = open()
            val readsBefore = fake.queries.size

            vm.moveToSection("p2", "a", "b")
            runCurrent()
            assertEquals(listOf("parent:p2:null", "update:p2:v-p2"), fake.writeOrder)
            val cleared = treeProject("p2", "Child project", tags = listOf("a"))
            all = listOf(parentProject, cleared, grandchildProject, otherProject)
            matching = listOf(parentProject, cleared, otherProject)
            save.complete(failure(FailureKind.REJECTED))
            runCurrent()

            assertEquals(FailureKind.REJECTED, vm.state.value.writeFailure?.kind)
            assertEquals(readsBefore + 2, fake.queries.size)
            assertEquals(listOf(SECTION_A to listOf("p1@0", "p2@0"), UNSORTED to listOf("p4@0")), vm.layout())
            assertEquals(2, fake.writeOrder.size)
            assertEquals(1, fake.projectMoves.size)
            vm.close()
        }

    @Test fun `a change announced between the clearing and the tag write ends with what the last read has`() =
        runTest(dispatcher) {
            val clear = CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>()
            val save = CompletableDeferred<RepositoryResult<CollectionItem>>()
            fake.moveProjectAnswer = { clear.await() }
            fake.updateAnswer = { save.await() }
            val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
            serve()
            val vm = CollectionViewModelFactory(fake, fake, changes)
                .collectionViewModel(CollectionTarget.Whole("projects", null))
            runCurrent()
            vm.moveToSection("p2", "a", "b")
            runCurrent()
            val cleared = treeProject("p2", "Child project", tags = listOf("a"))
            all = listOf(parentProject, cleared, grandchildProject, otherProject)
            matching = listOf(parentProject, cleared, otherProject)
            clear.complete(RepositoryResult.Content(ProjectMoveOutcome.Moved))
            runCurrent()
            assertEquals(listOf("parent:p2:null", "update:p2:v-p2"), fake.writeOrder)

            changes.emit(Unit)
            runCurrent()
            assertEquals(listOf(SECTION_A to listOf("p1@0", "p2@0"), UNSORTED to listOf("p4@0")), vm.layout())

            serverHoldsMovedChild()
            save.complete(RepositoryResult.Content(savedChild))
            runCurrent()
            assertEquals(
                listOf(SECTION_A to listOf("p1@0"), SECTION_B to listOf("p2@0"), UNSORTED to listOf("p4@0")),
                vm.layout(),
            )
            assertEquals(1, fake.updates.size)
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `a second move of a project whose clearing is still being written is ignored`() = runTest(dispatcher) {
        fake.moveProjectAnswer = { CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>().await() }
        val vm = open()
        vm.moveToSection("p2", "a", "b")
        runCurrent()

        vm.moveToSection("p2", "b", "")
        vm.move("p2", "p4")
        vm.onAction(CollectionAction.Tree.ClearParent("p2"))
        runCurrent()

        assertEquals(listOf("parent:p2:null"), fake.writeOrder)
        vm.close()
    }

    @Test fun `a drop on a section of a project whose move under another is still being written is ignored`() =
        runTest(dispatcher) {
            fake.moveProjectAnswer = { CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>().await() }
            val vm = open()
            vm.move("p4", "p2")
            runCurrent()

            vm.moveToSection("p4", "", "a")
            runCurrent()

            assertEquals(listOf("parent:p4:p2"), fake.writeOrder)
            assertTrue(fake.updates.isEmpty())
            vm.close()
        }

    @Test fun `a project that is shown only as the context of another is not moved by a drop on a section`() =
        runTest(dispatcher) {
            val vm = open()
            matching = listOf(childProject)
            vm.onAction(CollectionAction.Search("Child"))
            runCurrent()

            vm.moveToSection("p1", "a", "b")
            runCurrent()

            assertTrue(fake.writeOrder.isEmpty())
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    @Test fun `a nested project whose tags are derived is refused before anything is written`() = runTest(dispatcher) {
        val derived = childProject.copy(
            origins = mapOf(
                "tags" to ValueOrigin(ValueKind.DERIVED, emptyList(), null),
            ),
        )
        all = listOf(parentProject, derived, grandchildProject, otherProject)
        matching = listOf(parentProject, derived, otherProject)
        val vm = open()

        vm.moveToSection("p2", "a", "b")
        runCurrent()

        assertTrue(fake.writeOrder.isEmpty())
        assertEquals(FailureKind.REJECTED, vm.state.value.writeFailure?.kind)
        assertEquals(startLayout, vm.layout())
        vm.close()
    }

    @Test fun `a retry cancels a drop on a section that is still being written`() = runTest(dispatcher) {
        val clear = CompletableDeferred<RepositoryResult<ProjectMoveOutcome>>()
        fake.moveProjectAnswer = { clear.await() }
        val vm = open()
        vm.moveToSection("p2", "a", "b")
        runCurrent()

        vm.onAction(CollectionAction.Retry)
        runCurrent()
        clear.complete(RepositoryResult.Content(ProjectMoveOutcome.Moved))
        runCurrent()

        assertTrue(fake.updates.isEmpty())
        assertEquals(startLayout, vm.layout())
        vm.close()
    }
}
