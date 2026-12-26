package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.PersonalLink
import cz.alldots.app.domain.PersonalLinks
import cz.alldots.app.domain.PersonalLinksRepository
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val SPACE = Tenant.Space("space-a")

/** What a person who only reads a shared project still places, and how a list of several tenants moves and opens. */
@OptIn(ExperimentalCoroutinesApi::class)
class SharedPlaceViewerTest : ProjectSectionsTestBase() {
    private val moves = FakeItemMoves()
    private val tenants = ItemTenants()

    private fun readOnlyRoot() = otherProject.copy(tenant = SPACE, shared = true, readOnly = true)

    private fun readOnlySubproject() = childProject.copy(tenant = SPACE, readOnly = true)

    private fun sharedList() {
        all = listOf(parentProject, readOnlySubproject(), grandchildProject, readOnlyRoot())
        matching = listOf(parentProject, readOnlySubproject(), readOnlyRoot())
    }

    private fun TestScope.openShared(): CollectionViewModel {
        serve()
        val factory = CollectionViewModelFactory(
            fake,
            fake,
            items = work.itemRepository,
            moves = moves,
            tenants = tenants,
        )
        val vm = factory.collectionViewModel(CollectionTarget.Whole("projects", null))
        runCurrent()
        return vm
    }

    @Test fun `a viewer moves a shared root and only that of what they read`() = runTest(dispatcher) {
        sharedList()
        val vm = openShared()

        vm.move("p4", "p1")
        vm.onAction(CollectionAction.Tree.ClearParent("p2"))
        vm.move("p2", "p4")
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("p4" to "p1"), fake.projectMoves)
        vm.close()
    }

    @Test fun `a viewer moves a shared root the search only dims`() = runTest(dispatcher) {
        sharedList()
        matching = listOf(parentProject)
        val vm = openShared()

        vm.move("p4", "p1")
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("p4" to "p1"), fake.projectMoves)
        vm.close()
    }

    @Test fun `a viewer puts a shared project into another area but not under another parent by it`() =
        runTest(dispatcher) {
            sharedList()
            val vm = openShared()

            vm.moveToSection("p4", "", "b")
            runCurrent()

            assertEquals(listOf("p4"), fake.updates.map { it.first })
            assertTrue(fake.projectMoves.isEmpty())
            vm.close()
        }

    @Test fun `an offered move stays shown when the list cannot be read again`() = runTest(dispatcher) {
        fake.moveProjectAnswer = {
            RepositoryResult.Content(ProjectMoveOutcome.NeedsItemMove(ProjectRef("p2", "Child", spaceId = "space-a")))
        }
        val vm = openShared()
        vm.move("p4", "p2")
        runCurrent()
        fake.queryAnswer = { _, _ -> failure(FailureKind.UNAVAILABLE) }

        vm.onAction(CollectionAction.Refresh)
        runCurrent()

        assertNotNull(vm.state.value.move.offer)
        vm.close()
    }

    @Test fun `a newer move of a project ends the preview of the older one`() = runTest(dispatcher) {
        val held = CompletableDeferred<Unit>()
        moves.beforePreview = { projectId -> if (projectId == "p2") held.await() }
        fake.moveProjectAnswer = {
            val to = fake.projectMoves.last().second
            RepositoryResult.Content(
                if (to == "p2") ProjectMoveOutcome.NeedsItemMove(ProjectRef(to, "Child", spaceId = "space-a"))
                else ProjectMoveOutcome.Moved,
            )
        }
        val vm = openShared()
        vm.move("p4", "p2")
        runCurrent()

        vm.move("p4", "p1")
        runCurrent()
        held.complete(Unit)
        runCurrent()

        assertEquals(ItemMoveView(), vm.state.value.move)
        assertEquals(listOf("preview p4 p2"), moves.calls)
        vm.close()
    }

    // The page of an item.

    private fun TestScope.openPage(
        item: CollectionItem,
        links: PersonalLinksRepository? = null,
        access: SpaceAccess? = null,
    ): ItemViewModel {
        fake.schemaAnswer = {
            RepositoryResult.Content(
                testSchema.withDatabase(nestedProjectsDb).let { it.copy(databases = it.databases + eventsDb) },
            )
        }
        fake.itemAnswer = { id -> RepositoryResult.Content(if (id == item.id) item else parentProject) }
        fake.queryAnswer = { _, _ -> page(*everyone.toTypedArray()) }
        val factory = CollectionViewModelFactory(
            fake,
            fake,
            access = access,
            moves = moves,
            tenants = tenants,
            personalLinks = links,
        )
        val vm = factory.itemViewModel(item.id, if (item.databaseId == EVENTS) "events" else "projects")
        runCurrent()
        return vm
    }

    private val event = CollectionItem(
        "e1",
        EVENTS,
        mapOf("name" to FieldValue.Text("Party")),
        emptyMap(),
        "2026-10-01",
        "v-e1",
    )

    @Test fun `an event given a project of another tenant moves and of its own is linked`() = runTest(dispatcher) {
        tenants.learn(listOf("p1"), SPACE)
        val vm = openPage(event)

        vm.onAction(ItemAction.Edit.AddTarget("project", "p1"))
        runCurrent()

        assertEquals(listOf("preview e1 p1"), moves.calls)
        assertTrue(fake.calls.none { it.startsWith("set:") || it.startsWith("link:") })

        vm.onAction(ItemAction.Edit.AddTarget("project", "p4"))
        runCurrent()

        assertEquals(listOf("preview e1 p1"), moves.calls)
        assertTrue(fake.calls.any { it.startsWith("set:e1:project:p4") })
        assertEquals(ItemMoveView(), vm.state.value.move)
        vm.close()
    }

    @Test fun `removing the parent of a project is a move of the project`() = runTest(dispatcher) {
        val vm = openPage(childProject)

        vm.onAction(ItemAction.Edit.RemoveTarget("parent", "p1"))
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("p2" to null), fake.projectMoves)
        vm.close()
    }

    @Test fun `an opened target names its tenant and a personal link none`() = runTest(dispatcher) {
        tenants.learn(listOf("p1"), SPACE)
        val vm = openPage(childProject.copy(tenant = SPACE))
        val effects = mutableListOf<ItemEffect>()
        val collector = launch { vm.effects.collect { effects += it } }

        vm.onAction(ItemAction.Navigate.OpenTarget("p1", "projects"))
        vm.onAction(ItemAction.Navigate.OpenPersonalLink("n1", "notes"))
        runCurrent()

        assertEquals(
            listOf<ItemEffect>(
                ItemEffect.OpenItem("p1", "projects", "space-a"),
                ItemEffect.OpenItem("n1", "notes", null),
            ),
            effects,
        )
        collector.cancel()
        vm.close()
    }

    @Test fun `a viewer of a shared project pins it and renames nothing`() = runTest(dispatcher) {
        val vm = openPage(readOnlyRoot(), access = SpaceAccess { SpaceRole.VIEWER })

        vm.onAction(ItemAction.Edit.Rename("Mine"))
        vm.onAction(ItemAction.Edit.SetFlag("pinned", true))
        runCurrent()

        assertEquals(listOf(setOf("pinned")), fake.updates.map { it.third.keys })
        vm.close()
    }

    @Test fun `personal links are read on the page of a space and a failed read keeps them`() = runTest(dispatcher) {
        var answer: RepositoryResult<List<PersonalLinks>> = RepositoryResult.Content(
            listOf(PersonalLinks("db-notes", "notes", "Notes", 1, listOf(PersonalLink("n1", "Plan")))),
        )
        val links = object : PersonalLinksRepository {
            override suspend fun links(projectId: String, includeSubprojects: Boolean) = answer
        }
        val vm = openPage(childProject.copy(tenant = SPACE), links, SpaceAccess { SpaceRole.EDITOR })

        val shown = listOf(PersonalLinkGroup("db-notes", "notes", "Notes", 1, listOf(PersonalLinkItem("n1", "Plan"))))
        assertEquals(shown, vm.state.value.personalLinks)

        answer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        vm.onAction(ItemAction.Refresh)
        runCurrent()

        assertEquals(shown, vm.state.value.personalLinks)
        vm.close()
    }

    @Test fun `a page outside a space reads no personal links`() = runTest(dispatcher) {
        var asked = 0
        val links = object : PersonalLinksRepository {
            override suspend fun links(projectId: String, includeSubprojects: Boolean) =
                RepositoryResult.Content(emptyList<PersonalLinks>()).also { asked++ }
        }
        val vm = openPage(childProject, links)

        assertEquals(0, asked)
        assertNull(vm.state.value.move.offer)
        vm.close()
    }
}
