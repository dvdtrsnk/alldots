package cz.alldots.app.presentation

import cz.alldots.app.domain.PROJECT_TREE_MAX_DEPTH
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The "Move under..." choice of the all-projects list. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionProjectPickerTest : ProjectSectionsTestBase() {
    private fun CollectionViewModel.picker() = state.value.tree?.picker

    @Test fun `the choice of a project lists every project but itself and the ones below it in tree order`() =
        runTest(dispatcher) {
            val vm = open()

            vm.onAction(CollectionAction.Tree.OpenMovePicker("p2"))

            val picker = assertNotNull(vm.picker())
            assertEquals("p2", picker.projectId)
            assertEquals("", picker.search)
            assertEquals(
                listOf(
                    MoveCandidate("p1", "Parent project", listOf("Parent project")),
                    MoveCandidate("p4", "Other project", listOf("Other project")),
                ),
                picker.candidates,
            )
            vm.close()
        }

    @Test fun `the choice names its project and tells whether the project has a parent to leave`() =
        runTest(dispatcher) {
            val vm = open()

            vm.onAction(CollectionAction.Tree.OpenMovePicker("p2"))
            assertEquals("Child project", assertNotNull(vm.picker()).title)
            assertTrue(assertNotNull(vm.picker()).canClearParent)

            vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))
            assertEquals("Other project", assertNotNull(vm.picker()).title)
            assertTrue(!assertNotNull(vm.picker()).canClearParent)
            vm.close()
        }

    @Test fun `the choice of a top level project offers the whole subtree of the others with their paths`() =
        runTest(dispatcher) {
            val vm = open()

            vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))

            assertEquals(
                listOf(
                    listOf("Parent project"),
                    listOf("Parent project", "Child project"),
                    listOf("Parent project", "Child project", "Grandchild project"),
                ),
                assertNotNull(vm.picker()).candidates.map { it.path },
            )
            vm.close()
        }

    @Test fun `the choice leaves out a system project`() = runTest(dispatcher) {
        all = everyone + treeProject("s", "Calendar project", status = null, system = true)
        val vm = open()

        vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))

        assertTrue(assertNotNull(vm.picker()).candidates.none { it.id == "s" })
        vm.close()
    }

    @Test fun `the choice leaves out a project so deep that the move would pass the depth limit`() =
        runTest(dispatcher) {
            all = chain(PROJECT_TREE_MAX_DEPTH) + otherProject
            matching = all
            val vm = open()

            vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))

            val ids = assertNotNull(vm.picker()).candidates.map { it.id }
            assertTrue("l${PROJECT_TREE_MAX_DEPTH - 1}" in ids)
            assertTrue("l$PROJECT_TREE_MAX_DEPTH" !in ids)
            vm.close()
        }

    @Test fun `the choice of a project with a deep subtree leaves out the targets its height would push too deep`() =
        runTest(dispatcher) {
            all = chain(PROJECT_TREE_MAX_DEPTH - 1) + otherProject + treeProject("e", "Other child", parentId = "p4")
            matching = all
            val vm = open()

            vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))

            val ids = assertNotNull(vm.picker()).candidates.map { it.id }
            assertTrue("l${PROJECT_TREE_MAX_DEPTH - 2}" in ids)
            assertTrue("l${PROJECT_TREE_MAX_DEPTH - 1}" !in ids)
            vm.close()
        }

    @Test fun `the choice of a system project offers nothing`() = runTest(dispatcher) {
        all = everyone + treeProject("s", "Calendar project", status = null, system = true)
        val vm = open()

        vm.onAction(CollectionAction.Tree.OpenMovePicker("s"))

        assertTrue(assertNotNull(vm.picker()).candidates.isEmpty())
        vm.close()
    }

    @Test fun `the search narrows the choice by path and ignores case`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))

        vm.onAction(CollectionAction.Tree.SearchMovePicker("  CHILD "))

        val picker = assertNotNull(vm.picker())
        assertEquals("  CHILD ", picker.search)
        assertEquals(listOf("p2", "p3"), picker.candidates.map { it.id })
        vm.close()
    }

    @Test fun `a search that holds nothing leaves no candidate and a blank search leaves them all`() =
        runTest(dispatcher) {
            val vm = open()
            vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))

            vm.onAction(CollectionAction.Tree.SearchMovePicker("zzz"))
            assertTrue(assertNotNull(vm.picker()).candidates.isEmpty())

            vm.onAction(CollectionAction.Tree.SearchMovePicker("   "))
            assertEquals(3, assertNotNull(vm.picker()).candidates.size)
            vm.close()
        }

    @Test fun `a search with no choice open does nothing`() = runTest(dispatcher) {
        val vm = open()

        vm.onAction(CollectionAction.Tree.SearchMovePicker("child"))

        assertNull(vm.picker())
        vm.close()
    }

    @Test fun `closing the choice removes it`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))

        vm.onAction(CollectionAction.Tree.CloseMovePicker)

        assertNull(vm.picker())
        vm.close()
    }

    @Test fun `a project the list does not hold has no choice`() = runTest(dispatcher) {
        val vm = open()

        vm.onAction(CollectionAction.Tree.OpenMovePicker("missing"))

        assertNull(vm.picker())
        vm.close()
    }

    @Test fun `a move closes the choice`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))

        vm.move("p4", "p1")
        runCurrent()

        assertNull(vm.picker())
        vm.close()
    }

    @Test fun `the choice stays open over a refresh`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))

        vm.onAction(CollectionAction.Refresh)
        runCurrent()

        assertEquals("p4", assertNotNull(vm.picker()).projectId)
        vm.close()
    }
}
