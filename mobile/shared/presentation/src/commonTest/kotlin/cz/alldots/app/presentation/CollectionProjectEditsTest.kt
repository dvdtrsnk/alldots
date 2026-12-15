package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.SortSpec
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What the person changes about the nested all-projects list: the name of an area, and the order of the projects. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionProjectEditsTest : ProjectSectionsTestBase() {
    private fun CollectionItem.title() = (values["name"] as? FieldValue.Text)?.text.orEmpty()

    /** The server sorting the projects by their name when it is asked to, and in the order it holds them otherwise. */
    private fun serveSortedByName() {
        fake.queryAnswer = { _, query ->
            val list = if (isTheWholeList(query)) all else matching
            val byName = query.sort.firstOrNull()?.takeIf { it.propertyKey == "name" }
            val sorted = when {
                byName == null -> list
                byName.descending -> list.sortedByDescending { it.title() }
                else -> list.sortedBy { it.title() }
            }
            page(*sorted.toTypedArray())
        }
    }

    private fun renamed(key: String, label: String) = sectionedProjects.copy(
        properties = sectionedProjects.properties.map { property: CollectionProperty ->
            if (property.key != "tags") {
                property
            } else {
                property.copy(options = property.options.map { if (it.key == key) it.copy(label = label) else it })
            }
        },
    )

    // Editing an area.

    @Test fun `renaming an area of the nested list shows the name over the same tree and keeps what was closed`() =
        runTest(dispatcher) {
            val vm = open()
            vm.onAction(CollectionAction.Tree.ToggleExpanded("p1"))
            val closed = listOf(SECTION_A to listOf("p1@0+"), UNSORTED to listOf("p4@0"))
            assertEquals(closed, vm.layout())
            database = renamed("a", "Home")
            serve()

            vm.onAction(CollectionAction.EditSection("a", " Home ", null, null))
            runCurrent()

            assertEquals(listOf("updateOption:id-tags:a:Home:null", "refreshSchema"), fake.calls.take(2))
            assertEquals("Home", vm.section(SECTION_A).label)
            assertEquals(closed, vm.layout())
            assertEquals(listOf("p1", "p2"), vm.section(SECTION_A).rows.map { it.id })
            assertNotNull(vm.state.value.tree)
            assertNull(vm.state.value.writeFailure)
            vm.close()
        }

    // Changing the order.

    @Test fun `choosing the order by name reads the matching and the whole list by name and orders the top level`() =
        runTest(dispatcher) {
            val zeta = treeProject("z", "Zeta project", tags = listOf("a"))
            val alpha = treeProject("al", "Alpha project", tags = listOf("a"))
            all = listOf(zeta, alpha)
            matching = all
            val vm = open()
            serveSortedByName()
            assertEquals(listOf("z@0", "al@0"), vm.layout().first().second)

            vm.onAction(CollectionAction.SelectSort(SortAxis.TITLE))
            runCurrent()

            val ascending = listOf(SortSpec("name", null, false))
            assertEquals(ascending, fake.queries.last { isTheWholeList(it) }.sort)
            assertEquals(ascending, fake.queries.last { !isTheWholeList(it) }.sort)
            assertEquals(SortAxis.TITLE, vm.state.value.selectedSort)
            assertEquals(listOf("al@0", "z@0"), vm.layout().first().second)
            assertTrue(vm.state.value.sectionsMovable)
            vm.close()
        }

    @Test fun `choosing the order by name again reverses the top level and the children follow it`() =
        runTest(dispatcher) {
            val parent = treeProject("p", "Parent project", tags = listOf("a"))
            val zeta = treeProject("z", "Zeta child", parentId = "p")
            val alpha = treeProject("al", "Alpha child", parentId = "p")
            all = listOf(parent, zeta, alpha)
            matching = all
            val vm = open()
            serveSortedByName()
            vm.onAction(CollectionAction.SelectSort(SortAxis.TITLE))
            runCurrent()
            assertEquals(listOf("p@0-", "al@1", "z@1"), vm.layout().first().second)

            vm.onAction(CollectionAction.SelectSort(SortAxis.TITLE))
            runCurrent()

            val descending = listOf(SortSpec("name", null, true))
            assertEquals(descending, fake.queries.last { isTheWholeList(it) }.sort)
            assertEquals(listOf("p@0-", "z@1", "al@1"), vm.layout().first().second)
            assertTrue(vm.state.value.descending)
            vm.close()
        }
}
