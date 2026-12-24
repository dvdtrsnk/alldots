package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceZones
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun accessOf(role: SpaceRole?) = SpaceAccess { role }

/** The roles of a space and whether a member of that role can only read. */
private val READ_ONLY_BY_ROLE = listOf(
    SpaceRole.OWNER to false,
    SpaceRole.EDITOR to false,
    SpaceRole.VIEWER to true,
)

/** The database of the projects with the pinned flag as the member's own value. */
private val personalProjectsDb = projectsDb.copy(
    properties = projectsDb.properties.map { if (it.key == "pinned") it.copy(personal = true) else it },
)

private val personalSchema = CollectionSchema("2026-10-16", listOf(personalProjectsDb, peopleDb, filesDb))

@OptIn(ExperimentalCoroutinesApi::class)
class SpaceScreensTest : MainDispatcherTest() {
    private val collections = FakeCollections()
    private val work = FakeWork()

    private fun TestScope.collection(access: SpaceAccess?): CollectionViewModel {
        val vm = CollectionViewModelFactory(collections, collections, access = access)
            .collectionViewModel(CollectionTarget.Whole("projects", null))
        runCurrent()
        return vm
    }

    private fun TestScope.item(access: SpaceAccess?): ItemViewModel {
        collections.schemaAnswer = { RepositoryResult.Content(personalSchema) }
        collections.itemAnswer = { RepositoryResult.Content(projectItem("p1", "Alpha")) }
        val vm = CollectionViewModelFactory(collections, collections, access = access).itemViewModel("p1", "projects")
        runCurrent()
        return vm
    }

    private fun TestScope.tasks(access: SpaceAccess?): TasksViewModel {
        work.onTasks = { RepositoryResult.Content(listOf(aTask("a"))) }
        val vm = work.factory(access).tasksViewModel({ WORK_TODAY }, TasksStart())
        runCurrent()
        return vm
    }

    private fun TestScope.details(access: SpaceAccess?): ItemDetailsViewModel {
        work.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1")) }
        val vm = work.factory(access).itemDetailsViewModel(ItemKind.TASK, "t1")
        runCurrent()
        return vm
    }

    @Test fun `a collection of a space follows the role of the member and one outside a space is never read-only`() =
        runTest(dispatcher) {
            READ_ONLY_BY_ROLE.forEach { (role, readOnly) ->
                val vm = collection(accessOf(role))
                assertTrue(vm.state.value.inSpace, "$role")
                assertEquals(readOnly, vm.state.value.readOnly, "$role")
                vm.close()
            }
            val own = collection(null)
            assertFalse(own.state.value.inSpace)
            assertFalse(own.state.value.readOnly)
            own.close()
        }

    @Test fun `a viewer creates nothing in a collection and an editor does`() = runTest(dispatcher) {
        val viewer = collection(accessOf(SpaceRole.VIEWER))
        viewer.onAction(CollectionAction.Write.Create("New"))
        runCurrent()
        assertTrue(collections.creates.isEmpty())
        viewer.close()

        val editor = collection(accessOf(SpaceRole.EDITOR))
        editor.onAction(CollectionAction.Write.Create("New"))
        runCurrent()
        assertEquals(1, collections.creates.size)
        editor.close()
    }

    @Test fun `a write the server refused as read-only turns an open collection read-only`() = runTest(dispatcher) {
        val access = accessOf(SpaceRole.EDITOR)
        val vm = collection(access)
        assertFalse(vm.state.value.readOnly)

        access.writeRefused()
        runCurrent()
        assertTrue(vm.state.value.readOnly)
        vm.onAction(CollectionAction.Write.Create("New"))
        runCurrent()
        assertTrue(collections.creates.isEmpty())
        vm.close()
    }

    @Test fun `a role that cannot be read keeps the member able to write until the server says otherwise`() =
        runTest(dispatcher) {
            val vm = collection(accessOf(null))
            assertTrue(vm.state.value.inSpace)
            assertFalse(vm.state.value.readOnly)
            vm.close()
        }

    @Test fun `a viewer can edit only the personal fields of an item`() = runTest(dispatcher) {
        val viewer = item(accessOf(SpaceRole.VIEWER))
        assertTrue(viewer.state.value.readOnly)
        assertEquals(
            listOf("pinned" to true, "status" to false),
            viewer.state.value.fields.filter { it.propertyKey in setOf("status", "pinned") }
                .map { it.propertyKey to it.editable }
                .sortedBy { it.first },
        )

        viewer.onAction(ItemAction.Edit.Rename("Renamed"))
        runCurrent()
        assertTrue(collections.updates.isEmpty())
        viewer.onAction(ItemAction.Edit.SetFlag("pinned", true))
        runCurrent()
        assertEquals(
            listOf<Map<String, FieldValue?>>(mapOf("pinned" to FieldValue.Flag(true))),
            collections.updates.map { it.third },
        )
        viewer.close()
    }

    @Test fun `of the edits that wait only the personal ones are written once the member can only read`() =
        runTest(dispatcher) {
            val access = accessOf(SpaceRole.EDITOR)
            val vm = item(access)
            val answer = collections.updateAnswer
            val sent = CompletableDeferred<Unit>()
            collections.updateAnswer = {
                sent.await()
                answer()
            }
            vm.onAction(ItemAction.Edit.Rename("Renamed"))
            runCurrent()
            vm.onAction(ItemAction.Edit.AddTarget("company", "c1"))
            vm.onAction(ItemAction.Edit.SetText("note", "Draft"))
            vm.onAction(ItemAction.Edit.SetFlag("pinned", true))
            collections.calls.clear()

            access.writeRefused()
            runCurrent()
            sent.complete(Unit)
            runCurrent()
            assertEquals(
                listOf<Map<String, FieldValue?>>(
                    mapOf("name" to FieldValue.Text("Renamed")),
                    mapOf("pinned" to FieldValue.Flag(true)),
                ),
                collections.updates.map { it.third },
            )
            assertTrue(collections.calls.none { it.startsWith("set:") || it.startsWith("link:") })
            assertFalse(vm.state.value.saving)
            vm.close()
        }

    @Test fun `an editor edits every field of an item of a space`() = runTest(dispatcher) {
        val editor = item(accessOf(SpaceRole.EDITOR))
        assertFalse(editor.state.value.readOnly)
        assertTrue(editor.state.value.inSpace)
        editor.onAction(ItemAction.Edit.Rename("Renamed"))
        runCurrent()
        assertEquals(1, collections.updates.size)
        editor.close()
    }

    @Test fun `only the owner of the space owns the space of an item`() = runTest(dispatcher) {
        for (role in SpaceRole.entries) {
            val vm = item(accessOf(role))
            assertEquals(role == SpaceRole.OWNER, vm.state.value.ownsSpace, "$role")
            vm.close()
        }
        val personal = item(null)
        assertFalse(personal.state.value.ownsSpace)
        personal.close()
    }

    @Test fun `an open item follows the ownership of its space`() = runTest(dispatcher) {
        val gone = listOf<(SpaceAccess) -> Unit>(SpaceAccess::ownerRefused, SpaceAccess::writeRefused)
        for (end in gone) {
            var role = SpaceRole.OWNER
            val access = SpaceAccess { role }
            val vm = item(access)
            assertTrue(vm.state.value.ownsSpace)

            role = SpaceRole.EDITOR
            end(access)
            runCurrent()

            assertFalse(vm.state.value.ownsSpace)
            assertEquals(ItemPhase.CONTENT, vm.state.value.phase)
            vm.close()
        }
    }

    @Test fun `a refresh of an item reads the role again`() = runTest(dispatcher) {
        var role = SpaceRole.OWNER
        val vm = item(SpaceAccess { role })
        role = SpaceRole.EDITOR

        vm.onAction(ItemAction.Refresh)
        runCurrent()

        assertFalse(vm.state.value.ownsSpace)
        vm.close()
    }

    @Test fun `a viewer changes no task and an editor does`() = runTest(dispatcher) {
        val viewer = tasks(accessOf(SpaceRole.VIEWER))
        assertTrue(viewer.state.value.readOnly)
        assertTrue(viewer.state.value.inSpace)
        viewer.onAction(TasksAction.ToggleDone("a"))
        runCurrent()
        assertTrue(work.updates.isEmpty())
        viewer.close()

        val editor = tasks(accessOf(SpaceRole.EDITOR))
        editor.onAction(TasksAction.ToggleDone("a"))
        runCurrent()
        assertEquals(1, work.updates.size)
        editor.close()
    }

    @Test fun `a viewer changes nothing of a sheet but its reminder as a personal value`() = runTest(dispatcher) {
        val viewer = details(accessOf(SpaceRole.VIEWER))
        assertTrue(viewer.state.value.readOnly)
        viewer.onAction(ItemDetailsAction.SetTitle("Renamed"))
        viewer.onAction(ItemDetailsAction.ToggleDone)
        runCurrent()
        assertTrue(work.updates.isEmpty())

        viewer.onAction(ItemDetailsAction.SetReminder(TaskReminder.ALARM))
        runCurrent()
        assertEquals(1, work.updates.size)
        viewer.close()
    }

    /** The sheet of a task of the first of [spaces] for a person whose schema names the zone [person]. */
    private fun TestScope.zoned(spaces: FakeSpaces, person: () -> String?): ItemDetailsViewModel {
        val zones = SpaceZones(spaces::spaces) {
            RepositoryResult.Content(CollectionSchema("2026-10-16", emptyList(), person()))
        }
        work.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1")) }
        val vm = work.factory(accessOf(SpaceRole.EDITOR), foreignZone = { zones.foreignZoneOf(FAMILY.id) })
            .itemDetailsViewModel(ItemKind.TASK, "t1")
        runCurrent()
        return vm
    }

    @Test fun `a sheet names the zone of its space unless the person's is the same`() = runTest(dispatcher) {
        val london = FakeSpaces(spaces = listOf(FAMILY.copy(timezone = "Europe/London")))
        listOf("Europe/Prague" to "Europe/London", "Europe/London" to null, null to "Europe/London")
            .forEach { (person, shown) ->
                val vm = zoned(london) { person }
                assertEquals(ItemDetailsPhase.CONTENT, vm.state.value.phase)
                assertEquals(shown, vm.state.value.timezone, "person=$person")
                vm.close()
            }

        val personal = details(null)
        assertNull(personal.state.value.timezone)
        personal.close()
    }

    @Test fun `a sheet shows its item before the zone is read and keeps the zone when a later read fails`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            val spaces = FakeSpaces()
            spaces.spacesStep = {
                gate.await()
                RepositoryResult.Content(listOf(FAMILY.copy(timezone = "Europe/London")))
            }
            val vm = zoned(spaces) { "Europe/Prague" }
            assertEquals(ItemDetailsPhase.CONTENT, vm.state.value.phase)
            assertNull(vm.state.value.timezone)

            gate.complete(Unit)
            runCurrent()
            assertEquals("Europe/London", vm.state.value.timezone)

            spaces.spacesStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
            vm.onAction(ItemDetailsAction.Retry)
            runCurrent()
            assertEquals("Europe/London", vm.state.value.timezone)
            vm.close()
        }

    @Test fun `a sheet reads its zone again after a change elsewhere and survives a read that throws`() =
        runTest(dispatcher) {
            work.onLoad = { _, _ -> RepositoryResult.Content(aTask("t1")) }
            var zone: () -> RepositoryResult<String?> = { RepositoryResult.Content("Europe/London") }
            val vm = work.factory(accessOf(SpaceRole.EDITOR), foreignZone = { zone() })
                .itemDetailsViewModel(ItemKind.TASK, "t1")
            runCurrent()

            listOf<Pair<() -> RepositoryResult<String?>, String?>>(
                { RepositoryResult.Content("Asia/Tokyo") } to "Asia/Tokyo",
                { error("broken") } to "Asia/Tokyo",
                { RepositoryResult.Content(null) } to null,
            ).forEach { (read, shown) ->
                zone = read
                work.serverChanges.emit(Unit)
                runCurrent()
                assertEquals(shown, vm.state.value.timezone)
                assertEquals(ItemDetailsPhase.CONTENT, vm.state.value.phase)
            }
            vm.close()
        }

    @Test fun `a viewer reads a page and writes none`() = runTest(dispatcher) {
        val pages = FakeNotePages().apply { put("p1", NOTE_PAGE) }
        val vm = NoteEditorViewModel(
            NoteEditorSource.Page("p1", titleEditable = true),
            pages,
            FakeJournalRepository(),
            NoteEditorSettings(saveDelayMillis = 700, now = { "NOW" }),
            access = accessOf(SpaceRole.VIEWER),
        )
        runCurrent()
        assertTrue(vm.state.value.readOnly)
        assertEquals(NoteEditorPhase.CONTENT, vm.state.value.phase)

        vm.onAction(NoteEditorAction.SetRuns(vm.state.value.blocks[1].id, listOf(NoteEditorRun("Mine"))))
        testScheduler.advanceTimeBy(1_000)
        runCurrent()
        assertFalse(pages.calls.any { it.startsWith("replace") })
        vm.close()
    }

    @Test fun `the overview of the own data lists the spaces and drops one that was lost`() = runTest(dispatcher) {
        val lost = MutableSharedFlow<String>(extraBufferCapacity = 1)
        val overview = ScriptedOverviewRepository({ RepositoryResult.Content(overviewData) })
        val spaces = FakeSpaces()
        val vm = overviewFactory(overview = overview, spaces = spaces, lostSpaces = lost).overviewViewModel()
        runCurrent()
        assertEquals(listOf("Rodina" to "s1", "Tým" to "s2"), vm.state.value.spaces.map { it.name to it.id })
        assertFalse(vm.state.value.inSpace)

        spaces.spaces = listOf(FAMILY)
        lost.tryEmit("s2")
        runCurrent()
        assertEquals(listOf("s1"), vm.state.value.spaces.map { it.id })
        assertEquals(2, overview.calls)
        vm.close()
    }

    @Test fun `a list of spaces that cannot be read keeps the rows shown and never fails the overview`() =
        runTest(dispatcher) {
            val spaces = FakeSpaces()
            val vm = overviewFactory(spaces = spaces).overviewViewModel()
            runCurrent()
            assertEquals(2, vm.state.value.spaces.size)

            spaces.spacesStep = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
            vm.onAction(OverviewAction.Refresh)
            runCurrent()
            assertEquals(2, vm.state.value.spaces.size)
            assertEquals(OverviewPhase.CONTENT, vm.state.value.phase)
            vm.close()
        }

    @Test fun `the overview of a space is marked and lists no spaces`() = runTest(dispatcher) {
        val vm = overviewFactory(inSpace = true).overviewViewModel()
        assertTrue(vm.state.value.inSpace)
        runCurrent()
        assertTrue(vm.state.value.inSpace)
        assertTrue(vm.state.value.spaces.isEmpty())
        vm.close()
    }

    @Test fun `a closed view model of a space no longer follows the role`() = runTest(dispatcher) {
        val access = accessOf(SpaceRole.EDITOR)
        val vm = collection(access)
        vm.close()
        access.writeRefused()
        runCurrent()
        assertFalse(vm.state.value.readOnly)
    }
}
