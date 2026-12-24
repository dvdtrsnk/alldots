package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.SpacesRepository
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** Who created an item of a space and who last changed it, on an item and on a task's sheet. */
@OptIn(ExperimentalCoroutinesApi::class)
class MemberAttributionTest : MainDispatcherTest() {
    private val collections = FakeCollections()
    private val work = FakeWork()

    private val attributions = listOf(
        ("u1" to "u2") to Attribution(JANA, UNNAMED),
        (null to "u3") to Attribution(null, EVA_MEMBER),
        ("u3" to null) to Attribution(EVA_MEMBER, null),
        ("u4" to "u1") to Attribution(KAREL_FORMER, JANA),
        (null to null) to null,
    )

    private fun TestScope.item(
        created: String?,
        edited: String?,
        access: SpaceAccess? = accessAs(SpaceRole.EDITOR),
        directory: SpaceDirectory? = directoryOf(),
    ): ItemViewModel {
        collections.schemaAnswer = { RepositoryResult.Content(memberSchema) }
        collections.itemAnswer = { RepositoryResult.Content(memberProject(createdBy = created, editedBy = edited)) }
        val vm = CollectionViewModelFactory(collections, collections, access = access, directory = directory)
            .itemViewModel("p1", "projects")
        runCurrent()
        return vm
    }

    private fun TestScope.sheet(
        created: String?,
        edited: String?,
        access: SpaceAccess? = accessAs(SpaceRole.EDITOR),
        directory: SpaceDirectory? = directoryOf(),
    ): ItemDetailsViewModel {
        work.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1", createdBy = created, lastEditedBy = edited)) }
        val vm = work.factory(access, directory).itemDetailsViewModel(ItemKind.TASK, "t1")
        runCurrent()
        return vm
    }

    @Test fun `an item of a space names who created it and who last changed it`() = runTest(dispatcher) {
        for ((ids, expected) in attributions) {
            val vm = item(ids.first, ids.second)
            assertEquals(expected, vm.state.value.attribution, "$ids")
            vm.close()
        }
    }

    @Test fun `the sheet of a task of a space names who created it and who last changed it`() = runTest(dispatcher) {
        for ((ids, expected) in attributions) {
            val vm = sheet(ids.first, ids.second)
            assertEquals(expected, vm.state.value.attribution, "$ids")
            vm.close()
        }
    }

    @Test fun `an edit made while the names of a read are read stays and the next one names its version`() =
        runTest(dispatcher) {
            val namesRead = CompletableDeferred<Unit>()
            var holdsNames = false
            val spaces = object : SpacesRepository by FakeSpaces() {
                override suspend fun members(spaceId: String) = FakeSpaces().members(spaceId).also {
                    if (holdsNames) namesRead.await()
                }
            }
            val vm = sheet("u1", "u1", directory = SpaceDirectory(FAMILY.id, spaces) { "u1" })
            work.onUpdate = { item, change ->
                RepositoryResult.Content(item.copy(title = (change as ItemChange.Title).text, version = "v2"))
            }
            holdsNames = true
            // Only the members list read again names who changed the task meanwhile.
            work.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1", createdBy = "u1", lastEditedBy = "new")) }
            work.elsewhere.emit(Unit)
            runCurrent()

            vm.onAction(ItemDetailsAction.SetTitle("Roof"))
            runCurrent()
            namesRead.complete(Unit)
            runCurrent()
            assertEquals("Roof", vm.state.value.title)

            vm.onAction(ItemDetailsAction.SetTitle("New roof"))
            runCurrent()
            assertEquals("v2", work.updates.last().first.version)
            vm.close()
        }

    @Test fun `an item outside a space shows no attribution even when the server names the members`() =
        runTest(dispatcher) {
            val own = item("u1", "u2", access = null, directory = null)
            assertNull(own.state.value.attribution)
            own.close()

            val ownSheet = sheet("u1", "u2", access = null, directory = null)
            assertNull(ownSheet.state.value.attribution)
            ownSheet.close()
        }

    @Test fun `a member the list cannot name is shown as nothing`() = runTest(dispatcher) {
        val vm = item("stranger", "u3")
        assertEquals(Attribution(null, EVA_MEMBER), vm.state.value.attribution)
        vm.close()
    }

    @Test fun `a member property is empty while nothing is assigned and holds the members once it is`() =
        runTest(dispatcher) {
            val vm = item("u1", "u1")
            val field = vm.state.value.fields.first { it.propertyKey == "assignees" }
            assertEquals(FieldContent.Empty, field.content)
            assertEquals(FieldKind.MEMBER, field.kind)
            vm.close()

            collections.itemAnswer = { RepositoryResult.Content(memberProject(listOf("u3", "u4"))) }
            val assigned = CollectionViewModelFactory(
                collections,
                collections,
                access = accessAs(SpaceRole.EDITOR),
                directory = directoryOf(),
            ).itemViewModel("p1", "projects")
            runCurrent()
            assertEquals(
                FieldContent.Members(listOf(EVA_MEMBER, KAREL_FORMER)),
                assigned.state.value.fields.first { it.propertyKey == "assignees" }.content,
            )
            assigned.close()
        }
}
