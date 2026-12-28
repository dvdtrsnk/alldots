package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.RelationTarget
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private val PARENT = RelationTarget("p1", "projects", "Parent project", "#007AFF")
private val CHILD = RelationTarget("p2", "projects", "Child project", "#AF52DE")
private val COMPANY = RelationTarget("c1", "companies", "Some company", null)

private fun fileOf(id: String, vararg projects: RelationTarget): CollectionItem {
    val file = fileItem(id, "File $id")
    return file.copy(values = file.values + ("projects" to FieldValue.Targets(projects.toList())))
}

/**
 * The list of a project's subtree names, on each item that is tied to a project below it and not to the project itself,
 * the subproject it comes from.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionSubprojectChipTest : MainDispatcherTest() {
    private val fake = FakeCollections()
    private val factory = CollectionViewModelFactory(fake, fake)

    init {
        fake.queryAnswer = { _, _ ->
            page(
                fileOf("own", PARENT),
                fileOf("child", CHILD),
                fileOf("both", PARENT, CHILD),
                fileOf("loose"),
                fileOf("other", COMPANY),
            )
        }
    }

    private fun TestScope.open(target: CollectionTarget): CollectionViewModel {
        val vm = factory.collectionViewModel(target)
        runCurrent()
        return vm
    }

    private fun CollectionViewModel.chips(): Map<String, String?> =
        state.value.sections.flatMap { it.rows }.associate { it.id to it.subproject }

    @Test fun `a file of a subproject carries its name and a file of the project itself or without one does not`() =
        runTest(dispatcher) {
            val vm = open(CollectionTarget.OfItem("files", "projects", "p1", includeSubprojects = true))

            assertEquals(
                mapOf("own" to null, "child" to "Child project", "both" to null, "loose" to null, "other" to null),
                vm.chips(),
            )
            vm.close()
        }

    @Test fun `the chip has the colour of the subproject`() = runTest(dispatcher) {
        val vm = open(CollectionTarget.OfItem("files", "projects", "p1", includeSubprojects = true))

        val child = vm.state.value.sections.flatMap { it.rows }.first { it.id == "child" }

        assertEquals("#AF52DE", child.subprojectColor)
        vm.close()
    }

    @Test fun `a row carries the colour its item was given and only a colour`() = runTest(dispatcher) {
        fun coloured(id: String, color: String) =
            fileOf(id).let { it.copy(values = it.values + ("color" to FieldValue.Text(color))) }
        fake.queryAnswer = { _, _ -> page(coloured("blue", "#007AFF"), coloured("odd", "teal"), fileOf("none")) }
        val vm = open(CollectionTarget.Whole("files", null))

        val colors = vm.state.value.sections.flatMap { it.rows }.associate { it.id to it.color }

        assertEquals(mapOf("blue" to "#007AFF", "odd" to null, "none" to null), colors)
        vm.close()
    }

    @Test fun `a list of the project alone has no chips`() = runTest(dispatcher) {
        val vm = open(CollectionTarget.OfItem("files", "projects", "p1", includeSubprojects = false))

        assertEquals(setOf<String?>(null), vm.chips().values.toSet())
        vm.close()
    }

    @Test fun `a related collection that holds the subtree is told which project it is of and names the subprojects`() =
        runTest(dispatcher) {
            val target = CollectionTarget.Matching("files", null, """{"type":"and","nodes":[]}""", subtreeOf = "p1")
            val vm = open(target)

            assertEquals("Child project", vm.chips().getValue("child"))
            assertEquals(null, vm.chips().getValue("own"))
            assertEquals(null, vm.chips().getValue("both"))
            vm.close()
        }

    @Test fun `a filtered collection that is not the subtree of a project has no chips`() = runTest(dispatcher) {
        val vm = open(CollectionTarget.Matching("files", null, """{"type":"and","nodes":[]}"""))

        assertEquals(setOf<String?>(null), vm.chips().values.toSet())
        vm.close()
    }

    @Test fun `a list of the whole database has no chips`() = runTest(dispatcher) {
        val vm = open(CollectionTarget.Whole("files", null))

        assertEquals(setOf<String?>(null), vm.chips().values.toSet())
        vm.close()
    }
}
