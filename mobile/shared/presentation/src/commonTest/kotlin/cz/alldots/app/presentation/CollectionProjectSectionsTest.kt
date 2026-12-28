package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.PROJECT_TREE_MAX_DEPTH
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.SortSpec
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The tag sections of the all-projects list with the projects nested inside them, the quick filter that keeps their
 * context, and opening and closing a project.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionProjectSectionsTest : ProjectSectionsTestBase() {
    @Test fun `the all-projects list keeps its tag sections with the projects nested inside them`() =
        runTest(dispatcher) {
            val vm = open()

            assertEquals(startLayout, vm.layout())
            assertTrue(vm.state.value.sectionsMovable)
            assertNotNull(vm.state.value.tree)
            vm.close()
        }

    @Test fun `a row of the tree carries the row of its project and whether it lies under another`() =
        runTest(dispatcher) {
            val vm = open()

            val parent = vm.rowOf(SECTION_A, "p1")
            assertEquals("Parent project", parent.row.title)
            assertEquals(OptionView("inProgress", "In progress", "#007AFF"), parent.row.group)
            assertEquals(1, parent.childCount)
            assertTrue(parent.expanded)
            assertTrue(!parent.hasParent)
            val child = vm.rowOf(SECTION_A, "p2")
            assertEquals(1, child.depth)
            assertEquals(0, child.childCount)
            assertTrue(child.hasParent)
            vm.close()
        }

    @Test fun `the flat rows of a section stay the projects it holds while the nested ones show more`() =
        runTest(dispatcher) {
            val vm = open()
            matching = everyone

            vm.onAction(CollectionAction.SelectQuickFilter("all"))
            runCurrent()

            assertEquals(listOf("p1", "p2"), vm.section(SECTION_A).rows.map { it.id })
            assertEquals(listOf("p1", "p2", "p3"), vm.section(SECTION_A).tree.map { it.row.id })
            vm.close()
        }

    @Test fun `the unsorted section stays while it holds no project`() = runTest(dispatcher) {
        val vm = open()
        matching = listOf(parentProject, childProject)

        vm.onAction(CollectionAction.Refresh)
        runCurrent()

        assertEquals(listOf(SECTION_A to listOf("p1@0-", "p2@1"), UNSORTED to emptyList()), vm.layout())
        assertTrue(vm.section(UNSORTED).rows.isEmpty())
        vm.close()
    }

    @Test fun `a section has nested rows exactly when it has rows even with every parent closed`() =
        runTest(dispatcher) {
            val vm = open()
            vm.onAction(CollectionAction.Tree.ToggleExpanded("p1"))

            assertEquals(listOf(SECTION_A to listOf("p1@0+"), UNSORTED to listOf("p4@0")), vm.layout())
            vm.state.value.sections.forEach { assertEquals(it.rows.isEmpty(), it.tree.isEmpty()) }
            vm.close()
        }

    @Test fun `the quick filter that leaves every project shows each child under its parent wherever it is shown`() =
        runTest(dispatcher) {
            val vm = open()
            matching = everyone

            vm.onAction(CollectionAction.SelectQuickFilter("all"))
            runCurrent()

            assertEquals(
                listOf(
                    SECTION_A to listOf("p1@0-", "p2@1-", "p3@2"),
                    SECTION_B to listOf("p3@0"),
                    UNSORTED to listOf("p4@0"),
                ),
                vm.layout(),
            )
            assertTrue(vm.rowOf(SECTION_B, "p3").hasParent)
            vm.close()
        }

    @Test fun `a project with several tags is a top level row in the section of each of them`() =
        runTest(dispatcher) {
            val both = treeProject("p5", "Two tags", tags = listOf("a", "b"))
            all = everyone + both
            matching = matching + both
            val vm = open()

            assertEquals(
                listOf(
                    SECTION_A to listOf("p1@0-", "p2@1", "p5@0"),
                    SECTION_B to listOf("p5@0"),
                    UNSORTED to listOf("p4@0"),
                ),
                vm.layout(),
            )
            vm.close()
        }

    @Test fun `a project is nested where its parent is shown and top level where it is not`() = runTest(dispatcher) {
        val both = treeProject("p6", "Child in two sections", parentId = "p1", tags = listOf("a", "b"))
        all = everyone + both
        matching = matching + both
        val vm = open()

        assertEquals(
            listOf(
                SECTION_A to listOf("p1@0-", "p2@1", "p6@1"),
                SECTION_B to listOf("p6@0"),
                UNSORTED to listOf("p4@0"),
            ),
            vm.layout(),
        )
        assertEquals(2, vm.rowOf(SECTION_A, "p1").childCount)
        assertTrue(vm.rowOf(SECTION_A, "p6").hasParent)
        assertTrue(vm.rowOf(SECTION_B, "p6").hasParent)
        vm.close()
    }

    @Test fun `the children of a project are under it in every section that shows it whatever their own tags`() =
        runTest(dispatcher) {
            val parent = treeProject("p1", "Parent project", tags = listOf("a", "b"))
            val untagged = treeProject("p7", "Untagged child", parentId = "p1")
            all = listOf(parent, childProject, grandchildProject, otherProject, untagged)
            matching = listOf(parent, childProject, otherProject, untagged)
            val vm = open()

            assertEquals(
                listOf(
                    SECTION_A to listOf("p1@0-", "p2@1", "p7@1"),
                    SECTION_B to listOf("p1@0-", "p2@1", "p7@1"),
                    UNSORTED to listOf("p4@0", "p7@0"),
                ),
                vm.layout(),
            )
            vm.close()
        }

    @Test fun `a project whose parent is trashed or not in the list is a top level project`() = runTest(dispatcher) {
        val orphan = treeProject("o", "Orphan project", parentId = "gone", tags = listOf("a"))
        all = everyone + orphan
        matching = matching + orphan
        val vm = open()

        assertEquals(listOf("p1@0-", "p2@1", "o@0"), vm.layout().first().second)
        assertTrue(!vm.rowOf(SECTION_A, "o").hasParent)
        vm.close()
    }

    @Test fun `a cycle of parents shows each of its projects once and the one cut loose at the top level`() =
        runTest(dispatcher) {
            val first = treeProject("c1", "Cycle one", parentId = "c2", tags = listOf("a"))
            val second = treeProject("c2", "Cycle two", parentId = "c1", tags = listOf("a"))
            all = everyone + first + second
            matching = matching + first + second
            val vm = open()

            assertEquals(listOf("p1@0-", "p2@1", "c2@0-", "c1@1"), vm.layout().first().second)
            vm.close()
        }

    @Test fun `a tree as deep as the limit is shown down to its last level`() = runTest(dispatcher) {
        all = chain(PROJECT_TREE_MAX_DEPTH)
        matching = all
        val vm = open()

        val expected = (1..PROJECT_TREE_MAX_DEPTH).map { level ->
            "l$level@${level - 1}" + if (level < PROJECT_TREE_MAX_DEPTH) "-" else ""
        }
        assertEquals(SECTION_A to expected, vm.layout().first())
        vm.close()
    }

    @Test fun `a section lists its top level projects by status then in database order and nested ones in order`() =
        runTest(dispatcher) {
            val done = treeProject("d1", "Done project", status = "done", tags = listOf("a"))
            val long = treeProject("d2", "Long term project", status = "longTerm", tags = listOf("a"))
            val active = treeProject("d3", "Active project", tags = listOf("a"))
            val laterChild = treeProject("d4", "Active child", parentId = "d1", status = "inProgress")
            val earlierChild = treeProject("d5", "Done child", parentId = "d1", status = "done")
            all = listOf(done, long, active, earlierChild, laterChild)
            matching = all
            val vm = open()

            assertEquals(listOf("d3@0", "d2@0", "d1@0-", "d5@1", "d4@1"), vm.layout().first().second)
            vm.close()
        }

    @Test fun `the tree reads the matching projects and then every project with its parent in list order`() =
        runTest(dispatcher) {
            val vm = open()

            assertEquals(2, fake.queries.size)
            val whole = fake.queries.single { isTheWholeList(it) }
            val matched = fake.queries.single { !isTheWholeList(it) }
            assertEquals(listOf(SortSpec(null, "createdAt", true)), whole.sort)
            assertNull(whole.quickFilter)
            assertEquals("""{"type":"in"}""", matched.quickFilter?.json)
            vm.close()
        }

    @Test fun `a matching project the tree does not know is a top level row at the end of its section`() =
        runTest(dispatcher) {
            val vm = open()
            matching = matching + treeProject("n", "New project", tags = listOf("a"))

            vm.onAction(CollectionAction.Refresh)
            runCurrent()

            assertEquals(listOf("p1@0-", "p2@1", "n@0"), vm.layout().first().second)
            assertEquals(0, vm.rowOf(SECTION_A, "n").childCount)
            vm.close()
        }

    // What the tree is not.

    @Test fun `the projects of a database that does not nest are sectioned and no tree with one page`() =
        runTest(dispatcher) {
            database = projectsDb.copy(facetBarProperty = "tags")
            serve()
            val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
            runCurrent()

            assertNull(vm.state.value.tree)
            assertEquals(1, fake.queries.size)
            assertTrue(vm.state.value.sections.isNotEmpty())
            assertTrue(vm.state.value.sections.all { it.tree.isEmpty() })
            vm.close()
        }

    @Test fun `a collection of another database is no tree`() = runTest(dispatcher) {
        serve()
        val vm = factory.collectionViewModel(CollectionTarget.Whole("files", null))
        runCurrent()

        assertNull(vm.state.value.tree)
        assertEquals(1, fake.queries.size)
        vm.close()
    }

    @Test fun `the projects tied to another item are no tree`() = runTest(dispatcher) {
        serve()
        val vm = factory.collectionViewModel(CollectionTarget.OfItem("projects", "company", "company-1"))
        runCurrent()

        assertNull(vm.state.value.tree)
        assertEquals(1, fake.queries.size)
        assertTrue(vm.state.value.sections.all { it.tree.isEmpty() })
        vm.close()
    }

    @Test fun `a database that nests but declares no section property lists its projects flat`() =
        runTest(dispatcher) {
            database = nestedProjectsDb
            val vm = open()

            assertTrue(vm.state.value.sections.all { it.tree.isEmpty() })
            assertTrue(!vm.state.value.sectionsMovable)
            vm.close()
        }

    @Test fun `a section property that is a system property is sectioned but neither nested nor movable`() =
        runTest(dispatcher) {
            database = sectionedProjects.copy(
                properties = sectionedProjects.properties.map { if (it.key == "tags") it.copy(system = true) else it },
            )
            val vm = open()

            assertTrue(vm.state.value.sections.isNotEmpty())
            assertTrue(vm.state.value.sections.all { it.tree.isEmpty() })
            assertTrue(!vm.state.value.sectionsMovable)
            vm.close()
        }

    @Test fun `the board keeps its status columns and the projects flat`() = runTest(dispatcher) {
        val vm = open()

        vm.onAction(CollectionAction.SelectLayout(CollectionLayout.BOARD))
        runCurrent()

        assertTrue(vm.state.value.sections.all { it.kind == SectionKind.OPTION && it.key != "a" })
        assertTrue(vm.state.value.sections.all { it.tree.isEmpty() })
        assertTrue(!vm.state.value.sectionsMovable)
        vm.close()
    }

    @Test fun `the gallery keeps the tag sections and the projects flat`() = runTest(dispatcher) {
        val cover =
            CollectionProperty("id-cover", "cover", "Cover", PropertyKind.IMAGE, emptyList(), null, false, false)
        database = sectionedProjects.copy(properties = sectionedProjects.properties + cover)
        val vm = open()
        assertEquals(startLayout, vm.layout())

        vm.onAction(CollectionAction.SelectLayout(CollectionLayout.GALLERY))
        runCurrent()

        assertEquals(CollectionLayout.GALLERY, vm.state.value.layout)
        assertEquals(listOf(SECTION_A, UNSORTED), vm.state.value.sections.map { "${it.kind}:${it.key}" })
        assertEquals(listOf("p1", "p2"), vm.section(SECTION_A).rows.map { it.id })
        assertTrue(vm.state.value.sections.all { it.tree.isEmpty() })
        vm.close()
    }

    @Test fun `a failing read of the whole list fails the collection with its kind`() = runTest(dispatcher) {
        serve()
        fake.queryAnswer = { _, query ->
            if (isTheWholeList(query)) failure(FailureKind.UNAVAILABLE) else page(parentProject)
        }
        val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
        runCurrent()

        assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        assertNull(vm.state.value.tree)
        vm.close()
    }

    @Test fun `a failing read of the matching projects fails the collection with its kind`() = runTest(dispatcher) {
        serve()
        fake.queryAnswer = { _, query ->
            if (isTheWholeList(query)) page(parentProject) else failure(FailureKind.UNAUTHORIZED)
        }
        val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
        runCurrent()

        assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAUTHORIZED, vm.state.value.failure)
        vm.close()
    }

    // The quick filter and the search keep the context of a project.

    @Test fun `a project that matches while its parent does not is shown under the parent dimmed and open`() =
        runTest(dispatcher) {
            val vm = open()
            matching = listOf(childProject)

            vm.onAction(CollectionAction.Search("Child"))
            runCurrent()

            assertEquals(listOf(SECTION_A to listOf("~p1@0-", "p2@1"), UNSORTED to emptyList()), vm.layout())
            assertTrue(vm.rowOf(SECTION_A, "p1").dimmed)
            assertTrue(!vm.rowOf(SECTION_A, "p2").dimmed)
            vm.close()
        }

    @Test fun `a done project says that it is closed`() = runTest(dispatcher) {
        matching = everyone
        val vm = open()

        assertTrue(!vm.rowOf(SECTION_A, "p1").closed)
        assertTrue(vm.rowOf(SECTION_B, "p3").closed)
        vm.close()
    }

    @Test fun `a dimmed parent cannot be closed`() = runTest(dispatcher) {
        val vm = open()
        matching = listOf(childProject)
        vm.onAction(CollectionAction.Search("Child"))
        runCurrent()

        vm.onAction(CollectionAction.Tree.ToggleExpanded("p1"))

        assertEquals(listOf("~p1@0-", "p2@1"), vm.layout().first().second)
        vm.close()
    }

    @Test fun `a matching child with two tags is under its dimmed parent in each of its sections`() =
        runTest(dispatcher) {
            val both = treeProject("p6", "Child in two sections", parentId = "p1", tags = listOf("a", "b"))
            all = everyone + both
            val vm = open()
            matching = listOf(both)

            vm.onAction(CollectionAction.Search("two sections"))
            runCurrent()

            assertEquals(
                listOf(
                    SECTION_A to listOf("~p1@0-", "p6@1"),
                    SECTION_B to listOf("~p1@0-", "p6@1"),
                    UNSORTED to emptyList(),
                ),
                vm.layout(),
            )
            vm.close()
        }

    @Test fun `every ancestor that does not match is shown dimmed above a matching project`() = runTest(dispatcher) {
        val vm = open()
        matching = listOf(grandchildProject)

        vm.onAction(CollectionAction.Search("Grandchild"))
        runCurrent()

        assertEquals(
            listOf(SECTION_B to listOf("~p1@0-", "~p2@1-", "p3@2"), UNSORTED to emptyList()),
            vm.layout(),
        )
        vm.close()
    }

    @Test fun `the dimmed ancestors stop at the first project that matches`() = runTest(dispatcher) {
        val vm = open()
        matching = listOf(parentProject, grandchildProject)

        vm.onAction(CollectionAction.Search("project"))
        runCurrent()

        assertEquals(
            listOf(
                SECTION_A to listOf("p1@0-", "~p2@1-", "p3@2"),
                SECTION_B to listOf("~p2@0-", "p3@1"),
                UNSORTED to emptyList(),
            ),
            vm.layout(),
        )
        vm.close()
    }

    @Test fun `the first match above a dimmed project is shown in a section of a project above it`() =
        runTest(dispatcher) {
            val top = treeProject("t", "Top project", tags = listOf("a"))
            val between = treeProject("g", "Matching between", parentId = "t", tags = listOf("b"))
            val hidden = treeProject("d", "Hidden project", parentId = "g", status = "done")
            val deep = treeProject("m", "Deep project", parentId = "d", tags = listOf("a"))
            all = listOf(top, between, hidden, deep)
            matching = listOf(top, between, deep)
            val vm = open()

            assertEquals(
                listOf(
                    SECTION_A to listOf("t@0-", "g@1-", "~d@2-", "m@3"),
                    SECTION_B to listOf("g@0-", "~d@1-", "m@2"),
                    UNSORTED to emptyList(),
                ),
                vm.layout(),
            )
            assertEquals(listOf("t", "m"), vm.section(SECTION_A).rows.map { it.id })
            vm.close()
        }

    // Opening and closing.

    @Test fun `closing a project hides its projects in every section that shows it and opening shows them again`() =
        runTest(dispatcher) {
            val parent = treeProject("p1", "Parent project", tags = listOf("a", "b"))
            all = listOf(parent, childProject, grandchildProject, otherProject)
            matching = listOf(parent, childProject, otherProject)
            val vm = open()
            assertEquals(
                listOf(
                    SECTION_A to listOf("p1@0-", "p2@1"),
                    SECTION_B to listOf("p1@0-", "p2@1"),
                    UNSORTED to listOf("p4@0"),
                ),
                vm.layout(),
            )

            vm.onAction(CollectionAction.Tree.ToggleExpanded("p1"))
            assertEquals(
                listOf(SECTION_A to listOf("p1@0+"), SECTION_B to listOf("p1@0+"), UNSORTED to listOf("p4@0")),
                vm.layout(),
            )

            vm.onAction(CollectionAction.Tree.ToggleExpanded("p1"))
            assertEquals(2, vm.section(SECTION_A).tree.size)
            assertEquals(2, vm.section(SECTION_B).tree.size)
            vm.close()
        }

    @Test fun `toggling a project with nothing below it changes no row`() = runTest(dispatcher) {
        val vm = open()

        vm.onAction(CollectionAction.Tree.ToggleExpanded("p4"))

        assertEquals(startLayout, vm.layout())
        vm.close()
    }

    @Test fun `what the person closed stays closed over a refresh`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(CollectionAction.Tree.ToggleExpanded("p1"))

        vm.onAction(CollectionAction.Refresh)
        runCurrent()

        assertEquals(listOf(SECTION_A to listOf("p1@0+"), UNSORTED to listOf("p4@0")), vm.layout())
        vm.close()
    }

    @Test fun `a retry starts the tree open again`() = runTest(dispatcher) {
        val vm = open()
        vm.onAction(CollectionAction.Tree.ToggleExpanded("p1"))
        vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))

        vm.onAction(CollectionAction.Retry)
        runCurrent()

        assertEquals(startLayout, vm.layout())
        assertNull(vm.state.value.tree?.picker)
        vm.close()
    }
}
