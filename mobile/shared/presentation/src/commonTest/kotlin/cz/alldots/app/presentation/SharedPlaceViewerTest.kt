package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CloseSubprojects
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionPage
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.PersonalLink
import cz.alldots.app.domain.PersonalLinks
import cz.alldots.app.domain.PersonalLinksRepository
import cz.alldots.app.domain.ProjectContext
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.ValueKind
import cz.alldots.app.domain.ValueOrigin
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
private fun flatListOf(databaseKey: String) =
    CollectionTarget.OfItem(databaseKey, relationKey = "people", itemId = "person-1")

private val WHOLE = CollectionTarget.Whole("projects", null)

/** The projects of one person: a list that reads no tree. */
private val FLAT = flatListOf("projects")

private class SectionCase(
    val name: String,
    val item: CollectionItem,
    val takes: Boolean,
    /** What it takes in a list that reads no tree, where no parent is loaded. */
    val flatTakes: Boolean = takes,
    val access: SpaceAccess? = null,
    /** The projects the server holds besides the parent, and those the list's filter matches. */
    val others: List<CollectionItem>? = null,
    val matched: List<CollectionItem>? = null,
    val board: Boolean = false,
    val database: CollectionDatabase = sectionedProjects,
)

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

    private val viewer = SpaceAccess { SpaceRole.VIEWER }
    private val editor = SpaceAccess { SpaceRole.EDITOR }

    private fun TestScope.openShared(
        access: SpaceAccess? = null,
        target: CollectionTarget = WHOLE,
    ): CollectionViewModel {
        serve()
        val factory = CollectionViewModelFactory(
            fake,
            fake,
            items = work.itemRepository,
            access = access,
            moves = moves,
            tenants = tenants,
        )
        val vm = factory.collectionViewModel(target)
        runCurrent()
        return vm
    }

    @Test fun `a row says whether it takes a new parent`() = runTest(dispatcher) {
        sharedList()
        val vm = openShared()

        val rows = vm.state.value.sections.flatMap { it.rows }.associate { it.id to it.takesNewParent }

        val asked = rows.filterKeys { it in setOf("p1", "p2", "p4") }
        assertEquals(mapOf("p1" to true, "p2" to false, "p4" to true), asked)
        vm.close()
    }

    private fun sectionCases(): List<SectionCase> {
        val derived = otherProject.copy(origins = mapOf("tags" to ValueOrigin(ValueKind.DERIVED, emptyList(), null)))
        return listOf(
            SectionCase("an own project", otherProject, takes = true),
            SectionCase("an own subproject", childProject, takes = true),
            SectionCase("a shared root only read", readOnlyRoot(), takes = true),
            SectionCase("a read-only subproject", readOnlySubproject(), takes = false, flatTakes = true),
            SectionCase("an editor's subproject", childProject.copy(tenant = SPACE), takes = true, access = editor),
            SectionCase(
                "a read-only subproject whose parent is not loaded",
                readOnlySubproject(),
                takes = true,
                others = emptyList(),
            ),
            SectionCase(
                "a dimmed project",
                parentProject,
                takes = false,
                others = listOf(childProject),
                matched = listOf(childProject),
            ),
            SectionCase("a board", otherProject, takes = false, board = true),
            SectionCase(
                "an item of another database in a list only read",
                otherProject,
                takes = false,
                access = viewer,
                database = sectionedProjects.copy(id = peopleDb.id, key = peopleDb.key),
            ),
            SectionCase("a derived area", derived, takes = false),
            SectionCase("an own project of a space only read", otherProject, takes = false, access = viewer),
            SectionCase("an own subproject of a space only read", childProject, takes = false, access = viewer),
            SectionCase("a shared root of a space only read", readOnlyRoot(), takes = true, access = viewer),
        )
    }

    @Test fun `a row takes another section exactly when a move to it writes`() {
        val cases = sectionCases().flatMap { case ->
            // A board and a dimmed project are of the whole list alone.
            val lists = if (case.board || case.matched != null) listOf(false) else listOf(false, true)
            lists.map { flat -> case to flat }
        }
        for ((case, flat) in cases) {
            val takes = if (flat) case.flatTakes else case.takes
            val name = if (flat) "${case.name} in a flat list" else case.name
            runTest(dispatcher) {
                fake.updates.clear()
                fake.projectMoves.clear()
                database = case.database
                all = (case.others ?: listOf(parentProject)).plus(case.item).distinctBy { it.id }
                matching = case.matched ?: all
                val target = when {
                    flat -> flatListOf(checkNotNull(case.database.key))
                    else -> CollectionTarget.Whole(checkNotNull(case.database.key), null)
                }
                val vm = openShared(case.access, target)
                if (case.board) vm.onAction(CollectionAction.SelectLayout(CollectionLayout.BOARD))
                runCurrent()

                val sections = vm.state.value.sections
                val row = sections.flatMap { it.tree.map { nested -> nested.row } + it.rows }
                    .first { it.id == case.item.id }
                vm.moveToSection(case.item.id, "", "b")
                runCurrent()

                assertEquals(takes, row.takesNewSection, name)
                assertEquals(takes, fake.updates.isNotEmpty() || fake.projectMoves.isNotEmpty(), name)
                vm.close()
            }
        }
    }

    @Test fun `rows shown before the person can only read stop taking another section`() = runTest(dispatcher) {
        val gallery = sectionedProjects.copy(
            properties = sectionedProjects.properties +
                filesDb.properties.first { it.kind == PropertyKind.FILE || it.kind == PropertyKind.IMAGE },
        )
        for ((target, layout) in listOf(WHOLE to null, FLAT to null, WHOLE to CollectionLayout.GALLERY)) {
            database = if (layout == null) sectionedProjects else gallery
            all = listOf(otherProject)
            matching = all
            val access = SpaceAccess { SpaceRole.EDITOR }
            val vm = openShared(access, target)
            if (layout != null) vm.onAction(CollectionAction.SelectLayout(layout))
            runCurrent()
            assertEquals(layout ?: CollectionLayout.LIST, vm.state.value.layout)
            val before = vm.state.value.sections.flatMap { it.rows }.single().takesNewSection

            access.writeRefused()
            runCurrent()

            val rows = vm.state.value.sections.flatMap { it.rows + it.tree.map { row -> row.row } }
            assertTrue(before)
            assertTrue(rows.none { it.takesNewSection }, "$target $layout")
            vm.close()
        }
    }

    @Test fun `a role that changes after a failed read leaves the failure shown`() = runTest(dispatcher) {
        sharedList()
        val access = SpaceAccess { SpaceRole.EDITOR }
        val vm = openShared(access)
        fake.queryAnswer = { _, _ -> failure(FailureKind.UNAVAILABLE) }
        vm.onAction(CollectionAction.Refresh)
        runCurrent()

        access.writeRefused()
        runCurrent()

        assertEquals(CollectionPhase.ERROR, vm.state.value.phase)
        assertTrue(vm.state.value.readOnly)
        vm.close()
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

    @Test fun `an answer of an older move asks nothing once a newer one started`() = runTest(dispatcher) {
        val starts = mapOf<String, CollectionViewModel.() -> Unit>(
            "another project" to { move("p4", "p1") },
            "a drop on a section" to { moveToSection("p2", "", "b") },
        )
        for ((name, older) in starts) {
            moves.calls.clear()
            fake.projectMoves.clear()
            val answers = mutableListOf<CompletableDeferred<ProjectMoveOutcome>>()
            fake.moveProjectAnswer = {
                val answer = CompletableDeferred<ProjectMoveOutcome>().also(answers::add)
                RepositoryResult.Content(answer.await())
            }
            val vm = openShared()
            vm.older()
            runCurrent()
            vm.move("p3", "p4")
            runCurrent()

            answers.first().complete(
                ProjectMoveOutcome.NeedsItemMove(ProjectRef("p1", "Parent", spaceId = "space-a")),
            )
            runCurrent()

            assertEquals(2, answers.size, name)
            assertEquals(ItemMoveView(), vm.state.value.move, name)
            assertTrue(moves.calls.isEmpty(), name)
            vm.close()
        }
    }

    @Test fun `a viewer of the space places a shared root and deletes only their own`() = runTest(dispatcher) {
        sharedList()
        val vm = openShared(viewer)

        vm.onAction(CollectionAction.Tree.OpenMovePicker("p4"))
        runCurrent()
        assertNotNull(vm.state.value.tree?.picker)
        vm.move("p4", "p1")
        runCurrent()
        vm.moveToSection("p4", "", "b")
        vm.onAction(CollectionAction.Tree.ClearParent("p2"))
        vm.onAction(CollectionAction.Table.Delete(listOf("p2")))
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("p4" to "p1"), fake.projectMoves)
        assertEquals(listOf("p4"), fake.updates.map { it.first })
        assertTrue(fake.calls.none { it.startsWith("delete:") })
        vm.close()
    }

    @Test fun `a table writes only the place of a shared project that is only read`() {
        val row = readOnlyRoot()
        val writable = nestedProjectsDb.properties.filter { row.writableOn(nestedProjectsDb, it, true) }

        assertTrue(writable.all { it.key in setOf("tags", "pinned", "parent") }, writable.map { it.key }.toString())
        assertTrue(writable.any { it.key == "parent" })
    }

    @Test fun `closing the subprojects leaves those the person only reads`() = runTest(dispatcher) {
        val context = ProjectContext(nestedProjectsDb, listOf(parentProject, readOnlySubproject()))

        CloseSubprojects(fake)(context, "p1", "done")

        assertTrue(fake.updates.isEmpty())
        assertNull(context.closeOffer("p1", listOf("done")))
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
            override suspend fun links(projectId: String, includeSubprojects: Boolean) = heldBack() ?: answer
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
                heldBack() ?: RepositoryResult.Content(emptyList<PersonalLinks>()).also { asked++ }
        }
        val vm = openPage(childProject, links)

        assertEquals(0, asked)
        assertNull(vm.state.value.move.offer)
        vm.close()
    }

    @Test fun `a viewer of the space changes the parent of a shared root on its page`() = runTest(dispatcher) {
        val vm = openPage(readOnlyRoot(), access = viewer)

        vm.onAction(ItemAction.Edit.AddTarget("parent", "p1"))
        runCurrent()
        vm.onAction(ItemAction.Edit.RemoveTarget("parent", "p1"))
        runCurrent()
        vm.onAction(ItemAction.Edit.AddTarget("project", "p1"))
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("p4" to "p1", "p4" to null), fake.projectMoves)
        vm.close()
    }

    @Test fun `a viewer of the space sets their own area and pin on a shared project's page and renames nothing`() =
        runTest(dispatcher) {
            val vm = openPage(readOnlyRoot(), access = viewer)

            vm.onAction(ItemAction.Edit.ToggleChoice("tags", "work"))
            runCurrent()
            vm.onAction(ItemAction.Edit.SetFlag("pinned", true))
            runCurrent()
            vm.onAction(ItemAction.Edit.Rename("Other"))
            runCurrent()

            assertEquals(listOf(setOf("tags"), setOf("pinned")), fake.updates.map { it.third.keys })
            vm.close()
        }

    @Test fun `a project is not put under its own subproject from its page`() = runTest(dispatcher) {
        val vm = openPage(parentProject)

        vm.onAction(ItemAction.Edit.AddTarget("parent", "p2"))
        runCurrent()

        assertTrue(fake.projectMoves.isEmpty())
        assertNotNull(vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `an item opens in the space of its row, else of what the reads saw`() = runTest(dispatcher) {
        sharedList()
        tenants.learn(listOf("unlisted"), SPACE)
        val vm = openShared()
        val opened = mutableListOf<String?>()
        val collecting = launch {
            vm.effects.collect { if (it is CollectionEffect.OpenItem) opened += it.spaceId }
        }

        listOf("p4", "unlisted", "p1").forEach { vm.onAction(CollectionAction.OpenItem(it)) }
        runCurrent()

        assertEquals(listOf("space-a", "space-a", null), opened)
        collecting.cancel()
        vm.close()
    }

    @Test fun `the projects not read are named across pages and both reads of the tree`() = runTest(dispatcher) {
        val vm = openShared()
        var asked = 0
        fake.queryAnswer = { _, _ ->
            asked += 1
            RepositoryResult.Content(CollectionPage(everyone, null, listOf("Project $asked")))
        }

        vm.onAction(CollectionAction.Refresh)
        runCurrent()

        assertEquals((1..asked).map { "Project $it" }, vm.state.value.unavailableProjects)
        assertTrue(asked > 1)
        fake.queryAnswer = { _, _ -> page(*everyone.toTypedArray()) }
        vm.onAction(CollectionAction.Refresh)
        runCurrent()
        assertTrue(vm.state.value.unavailableProjects.isEmpty())
        vm.close()
    }

    @Test fun `a drop, a table edit and a deletion of a read-only subproject write nothing`() = runTest(dispatcher) {
        sharedList()
        val vm = openShared()

        vm.moveToSection("p2", "a", "b")
        vm.onAction(CollectionAction.Table.SetChoices(listOf("p2"), "status", listOf("done")))
        runCurrent()

        assertTrue(fake.updates.isEmpty())
        assertTrue(fake.projectMoves.isEmpty())
        vm.onAction(CollectionAction.Table.Delete(listOf("p2", "p1")))
        runCurrent()
        assertEquals(listOf("delete:p1"), fake.calls.filter { it.startsWith("delete:") })
        assertEquals(Failed(FailureKind.REJECTED), vm.state.value.writeFailure)
        vm.close()
    }

    @Test fun `a changed section keeps the projects not read named`() = runTest(dispatcher) {
        val vm = openShared()
        fake.queryAnswer = { _, _ -> RepositoryResult.Content(CollectionPage(everyone, null, listOf("Shed"))) }
        vm.onAction(CollectionAction.Refresh)
        runCurrent()

        vm.onAction(CollectionAction.EditSection("a", " Home ", null, null))
        runCurrent()

        assertEquals(listOf("Shed"), vm.state.value.unavailableProjects)
        vm.close()
    }

    @Test fun `an item created on the screen of a shared project opens in its space`() = runTest(dispatcher) {
        serve()
        val vm = CollectionViewModelFactory(fake, fake, own = SPACE)
            .collectionViewModel(CollectionTarget.Whole("projects", null))
        val effects = mutableListOf<CollectionEffect>()
        val collector = launch { vm.effects.collect { effects += it } }
        runCurrent()

        vm.onAction(CollectionAction.Write.Create("New"))
        runCurrent()

        assertEquals(listOf<CollectionEffect>(CollectionEffect.OpenItem("new", "projects", "space-a")), effects)
        collector.cancel()
        vm.close()
    }
}
