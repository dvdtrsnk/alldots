package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** The search of the project picker of the Podrobnosti sheet, which matches the whole path of a project. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsProjectSearchTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val parent = ProjectRef("p-parent", "Parent project")
    private val child = ProjectRef("p-child", "Child project", null, "p-parent", listOf("Parent project"))
    private val other = ProjectRef("p-other", "Other project")

    private fun sheet() = fake.factory().itemDetailsViewModel(ItemKind.TASK, "t1")

    private fun task() {
        fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1")) }
        fake.projectAnswer = RepositoryResult.Content(listOf(parent, child, other))
    }

    @Test fun `the search narrows the projects to those whose path holds it and a blank one shows them all`() =
        runTest(dispatcher) {
            task()
            val vm = sheet()
            runCurrent()
            vm.onAction(ItemDetailsAction.LoadChoices)
            runCurrent()

            vm.onAction(ItemDetailsAction.SearchProjects("  PARENT "))
            assertEquals("  PARENT ", vm.state.value.projectSearch)
            assertEquals(listOf("p-parent", "p-child"), vm.state.value.projectChoices.map { it.id })

            vm.onAction(ItemDetailsAction.SearchProjects("child"))
            assertEquals(listOf("p-child"), vm.state.value.projectChoices.map { it.id })

            vm.onAction(ItemDetailsAction.SearchProjects("zzz"))
            assertEquals(emptyList(), vm.state.value.projectChoices)

            vm.onAction(ItemDetailsAction.SearchProjects("   "))
            assertEquals(listOf("p-parent", "p-child", "p-other"), vm.state.value.projectChoices.map { it.id })
            vm.close()
        }

    @Test fun `the search is kept when the item is shown again and applies to choices that load after it`() =
        runTest(dispatcher) {
            task()
            val vm = sheet()
            runCurrent()
            vm.onAction(ItemDetailsAction.SearchProjects("other"))
            assertEquals(emptyList(), vm.state.value.projectChoices)

            vm.onAction(ItemDetailsAction.LoadChoices)
            runCurrent()
            assertEquals(listOf("p-other"), vm.state.value.projectChoices.map { it.id })

            vm.onAction(ItemDetailsAction.SetTitle("Renamed"))
            runCurrent()
            assertEquals("other", vm.state.value.projectSearch)
            assertEquals(listOf("p-other"), vm.state.value.projectChoices.map { it.id })
            vm.close()
        }
}
