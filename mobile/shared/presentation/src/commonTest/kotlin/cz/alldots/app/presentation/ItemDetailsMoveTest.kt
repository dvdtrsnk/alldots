package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemMoveOutcome
import cz.alldots.app.domain.ItemMovePreview
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The sheet of a task or event that moves between tenants. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsMoveTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val moves = FakeMoves()
    private val effects = mutableListOf<ItemDetailsEffect>()

    init {
        SharedProjectsFixture(fake)
    }

    private fun TestScope.open(item: WorkItem, own: Tenant, access: SpaceAccess? = null): ItemDetailsViewModel {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
        val vm = fake.factory(access, choices = ProjectChoices(own, fake.catalog, moves))
            .itemDetailsViewModel(item.kind, item.id)
        backgroundScope.launch { vm.effects.collect { effects += it } }
        runCurrent()
        vm.onAction(ItemDetailsAction.LoadChoices)
        runCurrent()
        return vm
    }

    private data class Case(val from: Tenant, val project: ProjectRef?, val to: ProjectRef?, val kind: ItemKind)

    @Test fun `a task and an event move into, out of and between shared projects`() = runTest(dispatcher) {
        val space = Tenant.Space("s1")
        val cases = listOf(ItemKind.TASK, ItemKind.EVENT).flatMap { kind ->
            listOf(
                Case(Tenant.Personal, OWN_PROJECT, SHARED_PROJECT, kind),
                Case(space, SHARED_PROJECT, OWN_PROJECT, kind),
                Case(space, SHARED_PROJECT, null, kind),
                Case(space, SHARED_PROJECT, OTHER_SHARED, kind),
            )
        }
        cases.forEach { case ->
            effects.clear()
            moves.previews.clear()
            val item = aTask("t", project = case.project).copy(kind = case.kind, tenant = case.from)
            val vm = open(item, case.from)

            vm.onAction(ItemDetailsAction.SelectProject(case.to?.id))
            runCurrent()
            assertEquals(listOf<Pair<String, String?>>("t" to case.to?.id), moves.previews, "$case")
            vm.onAction(ItemDetailsAction.ConfirmMove)
            runCurrent()

            val moved = ItemDetailsEffect.Moved("t", case.to?.spaceId)
            assertEquals(listOf<ItemDetailsEffect>(moved), effects, "$case")
            // The sheet is left: a change reported now reads nothing, so it never says the item was deleted.
            fake.onLoad = { _, _ -> RepositoryResult.Failure(cz.alldots.app.core.FailureKind.NOT_FOUND) }
            fake.elsewhere.tryEmit(Unit)
            runCurrent()
            assertEquals(listOf<ItemDetailsEffect>(moved), effects, "$case")
            vm.close()
        }
    }

    @Test fun `a project of the same tenant stays an edit`() = runTest(dispatcher) {
        val vm = open(aTask("t", project = SHARED_PROJECT).inSpace(), Tenant.Space("s1"))

        vm.onAction(ItemDetailsAction.SelectProject(SHARED_SUBPROJECT.id))
        runCurrent()

        assertTrue(moves.previews.isEmpty())
        assertEquals(listOf<ItemChange>(ItemChange.Project(SHARED_SUBPROJECT.id)), fake.updates.map { it.second })
    }

    @Test fun `an event of a series moves the whole series`() = runTest(dispatcher) {
        val occurrence = aTask("e1", project = OWN_PROJECT)
            .copy(kind = ItemKind.EVENT, series = SeriesPlace("series", WORK_TODAY))
        val vm = open(occurrence, Tenant.Personal)

        vm.onAction(ItemDetailsAction.SelectProject(SHARED_PROJECT.id))
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("series" to SHARED_PROJECT.id), moves.previews)
    }

    @Test fun `an occurrence that is not stored is stored first and its answered id is moved`() = runTest(dispatcher) {
        val occurrence = aTask("t@2026-10-16", project = OWN_PROJECT, seriesId = "series")
        fake.onUpdate = { item, _ -> RepositoryResult.Content(item.copy(id = "stored", version = "v2")) }
        val vm = open(occurrence, Tenant.Personal)

        vm.onAction(ItemDetailsAction.SelectProject(SHARED_PROJECT.id))
        runCurrent()

        assertEquals(listOf<ItemChange>(ItemChange.Project(OWN_PROJECT.id)), fake.updates.map { it.second })
        assertEquals(listOf<Pair<String, String?>>("stored" to SHARED_PROJECT.id), moves.previews)
    }

    @Test fun `the edits before the move go first and a failed one keeps the item`() = runTest(dispatcher) {
        val cases = listOf(true, false)
        cases.forEach { saved ->
            moves.previews.clear()
            fake.updates.clear()
            fake.onUpdate = { item, _ ->
                if (saved) {
                    RepositoryResult.Content(item)
                } else {
                    RepositoryResult.Failure(cz.alldots.app.core.FailureKind.UNAVAILABLE)
                }
            }
            val vm = open(aTask("t", project = OWN_PROJECT), Tenant.Personal)

            vm.onAction(ItemDetailsAction.SetTitle("New"))
            vm.onAction(ItemDetailsAction.SelectProject(SHARED_PROJECT.id))
            runCurrent()

            assertEquals(if (saved) 1 else 0, moves.previews.size, "saved $saved")
            assertEquals(1, fake.updates.size)
            vm.close()
        }
    }

    @Test fun `projects of every tenant are offered without those the person can only read`() = runTest(dispatcher) {
        fake.peopleAnswer = RepositoryResult.Content(listOf(cz.alldots.app.core.EntityRef("own-person", "Karel")))
        val vm = open(aTask("t", project = OWN_PROJECT), Tenant.Personal)

        assertEquals(
            listOf(OWN_PROJECT.id, SHARED_PROJECT.id, SHARED_SUBPROJECT.id, OTHER_SHARED.id),
            vm.state.value.projectChoices.map { it.id },
        )
        assertEquals(listOf("own-person"), vm.state.value.personChoices.map { it.id })
    }

    @Test fun `the reminder is offered only for a task in the person's day`() = runTest(dispatcher) {
        val cases = listOf(
            emptyList<String>() to true,
            listOf("u1") to true,
            listOf("u1", "u2") to true,
            listOf("u2") to false,
        )
        cases.forEach { (assignees, offered) ->
            fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t", assignees = assignees).inSpace()) }
            val vm = fake.factory(accessAs(cz.alldots.app.core.SpaceRole.EDITOR), directoryOf())
                .itemDetailsViewModel(ItemKind.TASK, "t")
            runCurrent()

            assertEquals(offered, vm.state.value.offersReminder, "$assignees")
            vm.close()
        }
    }

    @Test fun `the reminder follows the assignees and the switch of the day`() = runTest(dispatcher) {
        fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t", assignees = listOf("u1")).inSpace()) }
        fake.onUpdate = { item, change ->
            RepositoryResult.Content(
                when (change) {
                    is ItemChange.Assignees -> item.copy(assignees = change.userIds)
                    is ItemChange.InMyDay -> item.copy(
                        timelineVisibility = cz.alldots.app.core.TimelineVisibility.SHOWN,
                    )
                    else -> item
                },
            )
        }
        val vm = fake.factory(accessAs(cz.alldots.app.core.SpaceRole.EDITOR), directoryOf())
            .itemDetailsViewModel(ItemKind.TASK, "t")
        runCurrent()

        vm.onAction(ItemDetailsAction.SetAssignees(listOf("u2")))
        runCurrent()
        assertEquals(false, vm.state.value.offersReminder)
        vm.onAction(ItemDetailsAction.SetInMyDay(true))
        runCurrent()
        assertEquals(true, vm.state.value.offersReminder)
    }

    @Test fun `no edit is taken while a sent move is out, with or without a question`() = runTest(dispatcher) {
        listOf(true, false).forEach { asks ->
            fake.updates.clear()
            moves.previewAnswer =
                RepositoryResult.Content(ItemMoveOutcome.Done(ItemMovePreview(asks, null)))
            val gate = CompletableDeferred<Unit>().also { moves.moveGate = it }
            val vm = open(aTask("t", project = OWN_PROJECT), Tenant.Personal)
            vm.onAction(ItemDetailsAction.SelectProject(SHARED_PROJECT.id))
            runCurrent()
            if (asks) vm.onAction(ItemDetailsAction.ConfirmMove)
            runCurrent()

            listOf(
                ItemDetailsAction.SetFlagged(true),
                ItemDetailsAction.SetDate("2026-12-24"),
                ItemDetailsAction.SetAssignees(listOf("u2")),
            ).forEach { edit ->
                vm.onAction(edit)
                runCurrent()

                assertTrue(fake.updates.isEmpty(), "$edit, asks $asks")
                assertEquals(Failed(FailureKind.REJECTED), vm.state.value.notice, "$edit, asks $asks")
            }
            gate.complete(Unit)
            runCurrent()
            vm.close()
        }
    }

    @Test fun `texts are written while a sent move is out and after it, with or without a question`() =
        runTest(dispatcher) {
            val texts = listOf(
                ItemDetailsAction.SetTitle("New") to ItemChange.Title("New"),
                ItemDetailsAction.SetDescription("Agenda") to ItemChange.Description("Agenda"),
                ItemDetailsAction.SetPlace("Prague") to ItemChange.Place("Prague"),
                // Only an event of a space has a private note.
                ItemDetailsAction.SetPrivateNote("Mine") to ItemChange.PrivateNote("Mine"),
            )
            val moment = listOf(true to false, true to true, false to false, false to true)
            moment.forEach { (asks, answered) ->
                texts.forEach { (action, change) ->
                    fake.updates.clear()
                    fake.onUpdate = { item, _ -> RepositoryResult.Content(item) }
                    val vm = sentMove(anEventInSpace(), asks)
                    val gate = moves.moveGate!!
                    if (answered) {
                        gate.complete(Unit)
                        runCurrent()
                    }

                    vm.onAction(action)
                    runCurrent()

                    val case = "$change, asks $asks, answered $answered"
                    assertEquals(listOf<ItemChange>(change), fake.updates.map { it.second }, case)
                    assertEquals(null, vm.state.value.notice, case)
                    gate.complete(Unit)
                    runCurrent()
                    vm.close()
                }
            }
        }

    @Test fun `a text of a repeating event is written after the answer about its series`() = runTest(dispatcher) {
        val occurrence = anEventInSpace().copy(series = SeriesPlace("series", WORK_TODAY))
        val vm = sentMove(occurrence, asks = true)

        vm.onAction(ItemDetailsAction.SetTitle("New"))
        assertTrue(vm.state.value.askingScope)
        vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT))
        runCurrent()

        assertEquals(listOf<ItemChange>(ItemChange.Title("New")), fake.updates.map { it.second })
        moves.moveGate!!.complete(Unit)
    }

    @Test fun `every edit is taken again after a refused move`() = runTest(dispatcher) {
        moves.moveAnswer = RepositoryResult.Content(ItemMoveOutcome.Refused(ItemMoveRefusal.READ_ONLY))
        val vm = sentMove(anEventInSpace(), asks = true)
        moves.moveGate!!.complete(Unit)
        runCurrent()

        vm.onAction(ItemDetailsAction.SetDate("2026-12-24"))
        runCurrent()

        assertEquals(1, fake.updates.size)
    }

    private fun anEventInSpace() = aTask("t", project = SHARED_PROJECT).copy(kind = ItemKind.EVENT).inSpace()

    /** A sheet of the space whose move to the person's own project was sent and is not answered. */
    private fun TestScope.sentMove(item: WorkItem, asks: Boolean): ItemDetailsViewModel {
        moves.previewAnswer = RepositoryResult.Content(ItemMoveOutcome.Done(ItemMovePreview(asks, null)))
        moves.moveGate = CompletableDeferred()
        val vm = open(item, Tenant.Space("s1"), accessAs(cz.alldots.app.core.SpaceRole.EDITOR))
        vm.onAction(ItemDetailsAction.SelectProject(OWN_PROJECT.id))
        runCurrent()
        if (asks) vm.onAction(ItemDetailsAction.ConfirmMove)
        runCurrent()
        return vm
    }

    @Test fun `the root of a shared project carries its mark and no other project does`() = runTest(dispatcher) {
        // The item's own answer names a project without saying whether it is shared.
        listOf(ItemKind.TASK, ItemKind.EVENT).forEach { kind ->
            listOf(SHARED_PROJECT to true, SHARED_SUBPROJECT to false).forEach { (project, marked) ->
                val named = ProjectRef(project.id, project.title, project.color)
                val vm = open(aTask("t", project = named).copy(kind = kind).inSpace(), Tenant.Space("s1"))

                assertEquals(marked, vm.state.value.project?.isShared, "$kind ${project.id}")
                vm.close()
            }
        }
    }

    @Test fun `a confirmation without a question blocks no later edit`() = runTest(dispatcher) {
        val vm = open(aTask("t", project = OWN_PROJECT), Tenant.Personal)

        vm.onAction(ItemDetailsAction.ConfirmMove)
        vm.onAction(ItemDetailsAction.SetTitle("New"))
        runCurrent()

        assertEquals(listOf<ItemChange>(ItemChange.Title("New")), fake.updates.map { it.second })
    }

    @Test fun `an item not found while its move is out is read again once the move is refused`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>().also { moves.moveGate = it }
            moves.moveAnswer = RepositoryResult.Content(ItemMoveOutcome.Refused(ItemMoveRefusal.READ_ONLY))
            val vm = open(aTask("t", project = OWN_PROJECT), Tenant.Personal)
            vm.onAction(ItemDetailsAction.SelectProject(SHARED_PROJECT.id))
            runCurrent()
            vm.onAction(ItemDetailsAction.ConfirmMove)
            var reads = 0
            fake.onLoad = { _, _ ->
                reads += 1
                RepositoryResult.Failure(FailureKind.NOT_FOUND)
            }
            fake.elsewhere.tryEmit(Unit)
            runCurrent()
            assertEquals(1, reads)
            assertTrue(effects.isEmpty())

            fake.onLoad = { _, _ ->
                reads += 1
                RepositoryResult.Content(aTask("t", project = OWN_PROJECT))
            }
            gate.complete(Unit)
            runCurrent()

            assertEquals(2, reads)
            assertTrue(effects.isEmpty())
        }

    @Test fun `a project the person can only read is refused`() = runTest(dispatcher) {
        val vm = open(aTask("t", project = OWN_PROJECT), Tenant.Personal)

        vm.onAction(ItemDetailsAction.SelectProject(READ_ONLY_PROJECT.id))
        runCurrent()

        assertEquals(ItemMoveRefusal.READ_ONLY, vm.state.value.move.refusal)
        assertTrue(moves.previews.isEmpty())
        assertTrue(fake.updates.isEmpty())
    }

    @Test fun `a space made by hand offers its own projects and moves nothing`() = runTest(dispatcher) {
        val ownProject = ProjectRef("h1", "Ours", "#111111")
        fake.projectAnswer = RepositoryResult.Content(listOf(ownProject))
        val everyTenant = object : CatalogRepository by fake.catalog {
            override suspend fun projects(): RepositoryResult<List<ProjectRef>> =
                heldBack() ?: RepositoryResult.Content(listOf(OWN_PROJECT, SHARED_PROJECT))
        }
        listOf<String?>(null, "h1").forEach { chosen ->
            fake.updates.clear()
            val item = aTask("t", project = SHARED_SUBPROJECT).copy(tenant = Tenant.Space("hand"))
            fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
            val vm = fake.factory(choices = ProjectChoices(Tenant.Space("hand"), everyTenant, moves))
                .itemDetailsViewModel(ItemKind.TASK, "t")
            runCurrent()

            // The choice is made before anything asked for the projects.
            vm.onAction(ItemDetailsAction.SelectProject(chosen))
            runCurrent()

            assertTrue(moves.previews.isEmpty(), "$chosen")
            assertEquals(listOf<ItemChange>(ItemChange.Project(chosen)), fake.updates.map { it.second })
            assertEquals(listOf("h1"), vm.state.value.projectChoices.map { it.id })
            vm.close()
        }
    }

    @Test fun `the personal sheet moves an item from the tenant that holds it`() = runTest(dispatcher) {
        val tenants = ItemTenants().apply { learn(listOf("t"), Tenant.Space("s1")) }
        listOf(SHARED_SUBPROJECT.id to 0, null to 1).forEach { (chosen, asked) ->
            moves.previews.clear()
            fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t", project = SHARED_PROJECT)) }
            val vm = fake.factory(tenants = tenants, choices = ProjectChoices(Tenant.Personal, fake.catalog, moves))
                .itemDetailsViewModel(ItemKind.TASK, "t")
            runCurrent()
            vm.onAction(ItemDetailsAction.LoadChoices)
            runCurrent()

            vm.onAction(ItemDetailsAction.SelectProject(chosen))
            runCurrent()

            assertEquals(asked, moves.previews.size, "$chosen")
            vm.close()
        }
    }

    @Test fun `a person with no project of their own moves a task into a shared one`() = runTest(dispatcher) {
        fake.projectAnswer = RepositoryResult.Content(listOf(SHARED_PROJECT))
        val vm = open(aTask("t"), Tenant.Personal)

        vm.onAction(ItemDetailsAction.SelectProject(SHARED_PROJECT.id))
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("t" to SHARED_PROJECT.id), moves.previews)
    }

    @Test fun `a shared space whose project is closed is not taken for one made by hand`() = runTest(dispatcher) {
        // A closed project is in the tree and in no list of projects to pick.
        fake.projectAnswer = RepositoryResult.Content(listOf(OWN_PROJECT))
        val vm = open(aTask("t", project = SHARED_PROJECT).inSpace(), Tenant.Space("s1"))

        vm.onAction(ItemDetailsAction.SelectProject(null))
        runCurrent()

        assertEquals(listOf<Pair<String, String?>>("t" to null), moves.previews)
    }

    @Test fun `a shared space whose projects were not read offers nothing and moves nothing`() = runTest(dispatcher) {
        fake.projectTreeAnswer =
            RepositoryResult.Content(ProjectTree.of(emptyList(), unread = setOf(Tenant.Space("s1"))))
        fake.onLoad = { _, _ -> RepositoryResult.Content(aTask("t", project = SHARED_PROJECT).inSpace()) }
        val vm = fake.factory(choices = ProjectChoices(Tenant.Space("s1"), fake.catalog, moves))
            .itemDetailsViewModel(ItemKind.TASK, "t")
        runCurrent()

        vm.onAction(ItemDetailsAction.SelectProject(null))
        runCurrent()

        assertEquals(ChoicesPhase.ERROR, vm.state.value.choices)
        assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.notice)
        assertTrue(moves.previews.isEmpty())
        assertTrue(fake.updates.isEmpty())
    }
}
