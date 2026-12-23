package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SearchGroupType
import cz.alldots.app.domain.CalendarAgendaPage
import cz.alldots.app.domain.CalendarAgendaRepository
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.EventTaskEntry
import cz.alldots.app.domain.EventTaskState
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SearchEverything
import cz.alldots.app.domain.SearchGroup
import cz.alldots.app.domain.SearchRepository
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val FAMILY_ID = "space-family"
private const val TEAM_ID = "space-team"
private val IN_FAMILY = Tenant.Space(FAMILY_ID)
private val IN_TEAM = Tenant.Space(TEAM_ID)

private val OWN_MEETING = entry("same-id", schedule = schedule("09:00", "10:00"))
private val FAMILY_DINNER = entry(
    "same-id",
    schedule = schedule("18:00", "19:00"),
    calendarId = "shared",
    tenant = IN_FAMILY,
)
private val FAMILY_TASK = entry(
    "family-task",
    CalendarEntryKind.TASK,
    schedule("12:00", null),
    calendarId = null,
    tenant = IN_FAMILY,
)
private val TEAM_REVIEW = entry(
    "team-review",
    schedule = schedule("14:00", "15:00"),
    calendarId = "shared",
    tenant = IN_TEAM,
    memberReadOnly = true,
)

/** The calendar over a personal tenant and two spaces: keys, the notice, a lost space and what a viewer may do. */
@OptIn(ExperimentalCoroutinesApi::class)
class CalendarSpacesTest : MainDispatcherTest() {
    private val repository = FakeCalendarRepository()
    private val lost = MutableSharedFlow<String>(extraBufferCapacity = 4)

    private fun serve(vararg entries: CalendarEntry, unavailable: List<String> = emptyList()) {
        repository.onWindow = { _, _ ->
            RepositoryResult.Content(
                window(
                    entries.toList(),
                    listOf(
                        calendarInfo("work"),
                        calendarInfo("shared", "#34C759", tenant = IN_FAMILY, spaceName = "Family"),
                        calendarInfo("shared", "#FF2D55", tenant = IN_TEAM, spaceName = "Team"),
                    ),
                    unavailableSpaces = unavailable,
                ),
            )
        }
    }

    private fun TestScope.loaded(): CalendarViewModel =
        CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            lostSpaces = lost,
        ).calendarViewModel("2026-10-16").also { runCurrent() }

    private fun CalendarViewModel.items() = state.value.days.flatMap { it.items }

    private fun TestScope.effectsOf(vm: CalendarViewModel): List<CalendarEffect> {
        val received = mutableListOf<CalendarEffect>()
        backgroundScope.launch { vm.effects.collect { received += it } }
        return received
    }

    @Test fun `items of two tenants with one id are two items with their own keys and colours`() =
        runTest(dispatcher) {
            serve(OWN_MEETING, FAMILY_DINNER, TEAM_REVIEW.copy(id = "same-id"))
            val vm = loaded()

            val items = vm.items()
            assertEquals(listOf("same-id", "same-id", "same-id"), items.map { it.id })
            assertEquals(listOf("same-id", "$FAMILY_ID:same-id", "$TEAM_ID:same-id"), items.map { it.key })
            assertEquals(3, items.map { it.key }.toSet().size)
            assertEquals(listOf(null, FAMILY_ID, TEAM_ID), items.map { it.spaceId })
            assertEquals(listOf("#007AFF", "#34C759", "#FF2D55"), items.map { it.color })
            vm.close()
        }

    @Test fun `a space whose timeline could not be read is named in the state and the others show`() =
        runTest(dispatcher) {
            serve(OWN_MEETING, FAMILY_TASK, unavailable = listOf("Team"))
            val vm = loaded()

            assertEquals(CalendarPhase.CONTENT, vm.state.value.phase)
            assertEquals(listOf("Team"), vm.state.value.unavailableSpaces)
            assertEquals(setOf("same-id", "family-task"), vm.items().map { it.id }.toSet())

            serve(OWN_MEETING, FAMILY_TASK)
            vm.onAction(CalendarAction.Navigation.Refresh)
            runCurrent()
            assertTrue(vm.state.value.unavailableSpaces.isEmpty())
            vm.close()
        }

    @Test fun `a failed personal read fails the window as before`() = runTest(dispatcher) {
        repository.onWindow = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = loaded()

        assertEquals(CalendarPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        vm.close()
    }

    @Test fun `a lost space leaves the screen at once and the window is read again without it`() =
        runTest(dispatcher) {
            serve(OWN_MEETING, FAMILY_DINNER.copy(id = "dinner"), FAMILY_TASK, TEAM_REVIEW)
            val vm = loaded()
            assertEquals(4, vm.items().size)
            val reads = repository.calls.count { it == "window" }
            serve(OWN_MEETING, TEAM_REVIEW)

            lost.tryEmit(FAMILY_ID)
            runCurrent()

            assertEquals(setOf("same-id", "team-review"), vm.items().map { it.id }.toSet())
            assertEquals(reads + 1, repository.calls.count { it == "window" })
            vm.close()
        }

    @Test fun `a lost space takes the item the clipboard holds and the one just created in it`() =
        runTest(dispatcher) {
            serve(OWN_MEETING.copy(id = "mine"), FAMILY_TASK)
            val vm = loaded()
            vm.onAction(CalendarAction.Edit.Copy("family-task"))
            repository.changes.created(FAMILY_DINNER.copy(id = "dinner"))
            runCurrent()
            assertEquals(CalendarClipboardMode.COPIED, vm.state.value.clipboard?.mode)
            repository.onWindow = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

            lost.tryEmit(FAMILY_ID)
            runCurrent()
            vm.onAction(CalendarAction.Edit.Paste("2026-10-18", 13 * 60, false))
            repository.changes.created(OWN_MEETING.copy(id = "new"))
            runCurrent()

            assertNull(vm.state.value.clipboard)
            assertEquals(setOf("mine", "new"), vm.items().map { it.id }.toSet())
            assertTrue(repository.calls.none { it.startsWith("duplicate") })
            vm.close()
        }

    @Test fun `a tap on a space item opens it in its space and a tap on a personal one in none`() =
        runTest(dispatcher) {
            serve(OWN_MEETING.copy(id = "mine"), FAMILY_TASK)
            val vm = loaded()
            val effects = effectsOf(vm)

            vm.onAction(CalendarAction.Gesture.Tap("family-task"))
            vm.onAction(CalendarAction.Gesture.Tap("mine"))
            runCurrent()

            assertEquals(
                listOf(
                    CalendarEffect.OpenDetails("family-task", CalendarItemKind.TASK, "2026-10-16", FAMILY_ID),
                    CalendarEffect.OpenDetails("mine", CalendarItemKind.EVENT, "2026-10-16", null),
                ),
                effects,
            )
            vm.close()
        }

    @Test fun `an editor moves a space item in its space and a viewer cannot move one`() = runTest(dispatcher) {
        serve(FAMILY_DINNER.copy(id = "dinner"), TEAM_REVIEW)
        val vm = loaded()
        val items = vm.items().associateBy { it.id }
        assertTrue(items.getValue("dinner").editable)
        assertFalse(items.getValue("team-review").editable)

        vm.onAction(CalendarAction.Gesture.MoveToDay("team-review", "2026-10-17"))
        runCurrent()
        assertTrue(repository.calls.none { it.startsWith("reschedule") })

        vm.onAction(CalendarAction.Gesture.MoveToDay("dinner", "2026-10-17"))
        runCurrent()
        assertEquals("reschedule dinner", repository.calls.last { it.startsWith("reschedule") })
        assertEquals(IN_FAMILY, repository.lastRescheduled?.tenant)
        vm.close()
    }

    @Test fun `a move of a space item is not recorded for the personal undo`() = runTest(dispatcher) {
        serve(FAMILY_DINNER.copy(id = "dinner"), OWN_MEETING.copy(id = "mine"))
        val work = FakeWork()
        val vm = CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            items = work.itemRepository,
            undo = work.undo,
        ).calendarViewModel("2026-10-16").also { runCurrent() }
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { work.undo.recorded.collect { kinds += it } }

        vm.onAction(CalendarAction.Gesture.MoveToDay("dinner", "2026-10-17"))
        runCurrent()
        assertEquals(1, repository.calls.count { it.startsWith("reschedule") })
        assertTrue(kinds.isEmpty())

        vm.onAction(CalendarAction.Gesture.MoveToDay("mine", "2026-10-17"))
        runCurrent()
        assertEquals(listOf(UndoKind.MOVE_ITEM), kinds)
        vm.close()
    }

    // ---- the tasks listed in an event

    private fun hosting(tenant: Tenant, memberReadOnly: Boolean = false): Array<CalendarEntry> {
        val dinner = entry(
            "dinner",
            schedule = schedule("18:00", "19:00"),
            calendarId = null,
            tenant = tenant,
            memberReadOnly = memberReadOnly,
        )
        val tasks = listOf(
            EventTaskEntry("open", "Open", EventTaskState.OPEN, null),
            EventTaskEntry("done", "Done", EventTaskState.DONE, null),
        )
        val elsewhere = if (tenant == Tenant.Personal) IN_FAMILY else Tenant.Personal
        return arrayOf(
            dinner.copy(tasks = tasks),
            dinner.copy(id = "party"),
            dinner.copy(id = "elsewhere", tenant = elsewhere, memberReadOnly = false),
        )
    }

    private val hostedGestures = mapOf(
        "tick" to CalendarAction.Gesture.ToggleDone("open", inEventId = "dinner"),
        "skip" to CalendarAction.Gesture.SkipTask("open", "dinner"),
        "untick" to CalendarAction.Gesture.ToggleDone("done", inEventId = "dinner"),
        "drag out" to CalendarAction.Gesture.PullFromEvent("open", "2026-10-17", 0, overAllDayRow = true),
        "move" to CalendarAction.Gesture.MoveToEvent("open", "party"),
        "move to another tenant" to CalendarAction.Gesture.MoveToEvent("open", "elsewhere"),
    )

    /** What each gesture on a task row of an event writes, with the tenant of the task, on a screen of its own. */
    private fun TestScope.hostedWrites(vararg entries: CalendarEntry): Map<String, List<Pair<String, Tenant>>> {
        serve(*entries)
        return hostedGestures.mapValues { (name, gesture) ->
            repository.taskWrites.clear()
            val vm = loaded()
            act(vm, gesture)
            val writes = repository.taskWrites.map { (write, task) -> write to task.tenant }
            // A gesture that is refused says so; one that is written shows no problem.
            assertEquals(writes.isEmpty(), vm.state.value.problem, name)
            vm.close()
            writes
        }
    }

    @Test fun `the task rows of an event are written in the event's tenant and never in another`() =
        runTest(dispatcher) {
            listOf(Tenant.Personal, IN_FAMILY).forEach { tenant ->
                assertEquals(
                    mapOf(
                        "tick" to listOf("complete" to tenant),
                        "skip" to listOf("skip" to tenant),
                        "untick" to listOf("done false" to tenant),
                        "drag out" to listOf("pull" to tenant),
                        "move" to listOf("pull" to tenant, "host" to tenant),
                        "move to another tenant" to emptyList(),
                    ),
                    hostedWrites(*hosting(tenant)),
                    "$tenant",
                )
            }
        }

    @Test fun `a task row keeps its event's day in the space unless it is dropped on a day`() = runTest(dispatcher) {
        val dayBefore = CalendarDay(2026, 10, 15)
        val hosts = hosting(IN_FAMILY).map { it.copy(spaceSchedule = schedule("23:30", "23:45", dayBefore)) }
        val allDay = CalendarSchedule(dayBefore, null, null, null)
        mapOf(
            CalendarAction.Gesture.MoveToEvent("open", "party") to allDay,
            CalendarAction.Gesture.PullFromEvent("open", "2026-10-16", 0, overAllDayRow = true) to null,
        ).forEach { (gesture, kept) ->
            serve(*hosts.toTypedArray())
            repository.taskWrites.clear()
            val vm = loaded()
            act(vm, gesture)
            val pulled = repository.taskWrites.single { (write, _) -> write == "pull" }.second
            assertEquals(kept, pulled.spaceSchedule, "$gesture")
            vm.close()
        }
    }

    @Test fun `a viewer writes nothing on the task rows of a space's event`() = runTest(dispatcher) {
        serve(*hosting(IN_TEAM, memberReadOnly = true))
        val vm = loaded()

        hostedGestures.values.forEach { act(vm, it) }

        assertTrue(repository.taskWrites.isEmpty())
        vm.close()
    }

    @Test fun `a tap on a task row opens the task in its event's tenant`() = runTest(dispatcher) {
        listOf(Tenant.Personal to null, IN_FAMILY to FAMILY_ID).forEach { (tenant, spaceId) ->
            serve(*hosting(tenant))
            val vm = loaded()
            val effects = effectsOf(vm)

            act(vm, CalendarAction.Gesture.Tap("open"))

            assertEquals(
                listOf<CalendarEffect>(
                    CalendarEffect.OpenDetails("open", CalendarItemKind.TASK, "2026-10-16", spaceId),
                ),
                effects,
            )
            vm.close()
        }
    }

    private class NothingToFind : SearchRepository {
        override suspend fun search(
            query: String,
            scope: SearchGroupType?,
            perGroupLimit: Int,
        ): RepositoryResult<List<SearchGroup>> = RepositoryResult.Content(emptyList())
    }

    // ---- the agenda

    private class TenantAgenda : CalendarAgendaRepository {
        val reads = mutableListOf<String?>()
        var pages: (String?) -> RepositoryResult<CalendarAgendaPage> =
            { RepositoryResult.Content(CalendarAgendaPage(emptyList(), null)) }

        override suspend fun page(from: CalendarDay, cursor: String?): RepositoryResult<CalendarAgendaPage> {
            reads += cursor
            return pages(cursor)
        }
    }

    private val agenda = TenantAgenda()

    private fun agendaModel() =
        CalendarAgendaViewModelFactory(agenda, SearchEverything(NothingToFind()), lostSpaces = lost)
            .calendarAgendaViewModel("2026-10-16")

    @Test fun `the agenda keys the entries of two tenants apart and opens a space entry in its space`() =
        runTest(dispatcher) {
            agenda.pages = {
                RepositoryResult.Content(
                    CalendarAgendaPage(listOf(OWN_MEETING, FAMILY_DINNER), null, unavailableSpaces = listOf("Team")),
                )
            }
            val vm = agendaModel()
            runCurrent()
            val received = mutableListOf<CalendarAgendaEffect>()
            backgroundScope.launch { vm.effects.collect { received += it } }

            val entries = vm.state.value.days.single().entries
            assertEquals(listOf("same-id", "$FAMILY_ID:same-id"), entries.map { it.key })
            assertEquals(listOf("Team"), vm.state.value.unavailableSpaces)

            vm.onAction(CalendarAgendaAction.Open("$FAMILY_ID:same-id"))
            vm.onAction(CalendarAgendaAction.Open("same-id"))
            runCurrent()
            assertEquals(
                listOf<CalendarAgendaEffect>(
                    CalendarAgendaEffect.OpenDetails(CalendarAgendaKind.EVENT, "same-id", FAMILY_ID),
                    CalendarAgendaEffect.OpenDetails(CalendarAgendaKind.EVENT, "same-id", null),
                ),
                received,
            )
            vm.close()
        }

    @Test fun `a lost space leaves the agenda and the agenda is read again`() = runTest(dispatcher) {
        agenda.pages = { RepositoryResult.Content(CalendarAgendaPage(listOf(OWN_MEETING, FAMILY_TASK), null)) }
        val vm = agendaModel()
        runCurrent()
        assertEquals(2, vm.state.value.days.sumOf { it.entries.size })
        agenda.pages = { RepositoryResult.Content(CalendarAgendaPage(listOf(OWN_MEETING), null)) }

        lost.tryEmit(FAMILY_ID)
        runCurrent()

        assertEquals(listOf("same-id"), vm.state.value.days.flatMap { it.entries }.map { it.key })
        assertEquals(2, agenda.reads.size)
        vm.close()
    }

    // ---- the list

    private val catalog = FakeCatalogRepository().apply {
        calendars = listOf(
            calendarInfo("work", isDefault = true),
            calendarInfo("shared", "#34C759", tenant = IN_FAMILY, spaceName = "Family"),
            calendarInfo("shared-team", "#FF2D55", tenant = IN_TEAM, spaceName = "Team"),
        )
    }

    private fun TestScope.listModel(): CalendarListViewModel = CalendarViewModelFactory(
        FakeCalendarRepository(catalog.changes),
        catalog,
        FakeInvitationRepository(),
        catalog.changes,
        ScriptedInternetAccountRepository(),
        lostSpaces = lost,
    ).calendarListViewModel().also { runCurrent() }

    @Test fun `the list has a section per space with its calendar that cannot be renamed recoloured or deleted`() =
        runTest(dispatcher) {
            val vm = listModel()

            val state = vm.state.value
            assertEquals(
                listOf(CalendarSpaceSection(FAMILY_ID, "Family"), CalendarSpaceSection(TEAM_ID, "Team")),
                state.spaces,
            )
            val own = state.calendars.first { it.id == "work" }
            val shared = state.calendars.first { it.id == "shared" }
            assertEquals(CalendarGroup.OWN, own.group)
            assertEquals(CalendarGroup.SPACE, shared.group)
            assertEquals(FAMILY_ID, shared.spaceId)
            assertTrue(own.canRename && own.canRecolor)
            assertFalse(shared.canRename || shared.canRecolor || shared.canDelete)
            vm.close()
        }

    @Test fun `a space calendar is shown hidden and muted but never renamed recoloured added or deleted`() =
        runTest(dispatcher) {
            val vm = listModel()

            vm.onAction(CalendarListAction.Change.ToggleHidden("shared"))
            runCurrent()
            vm.onAction(CalendarListAction.Change.SetNotify("shared", false))
            runCurrent()
            vm.onAction(CalendarListAction.Change.Rename("shared", "Mine"))
            runCurrent()
            vm.onAction(CalendarListAction.Change.SetColor("shared", "#FF3B30"))
            runCurrent()
            vm.onAction(CalendarListAction.RequestDelete("shared"))
            runCurrent()

            assertEquals(
                listOf("edit shared null null null true", "edit shared null null false null"),
                catalog.calls.filter { it.startsWith("edit") },
            )
            assertTrue(catalog.calls.none { it.startsWith("impact") || it.startsWith("delete") })
            assertEquals(null, vm.state.value.impact)
            vm.close()
        }

    @Test fun `a lost space leaves the list even when a read that still holds it is under way`() =
        runTest(dispatcher) {
            val vm = listModel()
            val gate = CompletableDeferred<Unit>()
            catalog.readGate = gate
            vm.onAction(CalendarListAction.Refresh)
            runCurrent()
            catalog.calendars = catalog.calendars.filterNot { it.tenant == IN_FAMILY }

            lost.tryEmit(FAMILY_ID)
            runCurrent()
            gate.complete(Unit)
            runCurrent()

            assertEquals(listOf("work", "shared-team"), vm.state.value.calendars.map { it.id })
            vm.close()
        }

    @Test fun `a space lost while a change is written keeps the change and the ones that wait behind it`() =
        runTest(dispatcher) {
            val vm = listModel()
            val gate = CompletableDeferred<Unit>()
            catalog.writeGate = gate
            vm.onAction(CalendarListAction.Change.Rename("work", "Job"))
            vm.onAction(CalendarListAction.Change.SetNotify("work", false))
            runCurrent()
            catalog.calendars = catalog.calendars.filterNot { it.tenant == IN_FAMILY }

            lost.tryEmit(FAMILY_ID)
            runCurrent()
            assertEquals(listOf("work", "shared-team"), vm.state.value.calendars.map { it.id })
            assertTrue(vm.state.value.busy)
            gate.complete(Unit)
            runCurrent()

            assertEquals(
                listOf("edit work Job null null null", "edit work null null false null"),
                catalog.calls.filter { it != "list" },
            )
            assertFalse(vm.state.value.busy)
            vm.close()
        }

    @Test fun `asking for the list again while a calendar is added still opens the new one`() = runTest(dispatcher) {
        val vm = listModel()
        val gate = CompletableDeferred<Unit>()
        catalog.writeGate = gate
        vm.onAction(CalendarListAction.Add("Job"))
        runCurrent()

        vm.onAction(CalendarListAction.Retry)
        runCurrent()
        assertTrue(vm.state.value.busy)
        gate.complete(Unit)
        runCurrent()

        assertEquals("new-cal", vm.state.value.detailId)
        assertFalse(vm.state.value.busy)
        vm.close()
    }

    @Test fun `a space lost while the list is read after a change does not come back with that read`() =
        runTest(dispatcher) {
            val vm = listModel()
            val gate = CompletableDeferred<Unit>()
            catalog.readGate = gate
            vm.onAction(CalendarListAction.Change.Rename("work", "Job"))
            runCurrent()
            catalog.calendars = catalog.calendars.filterNot { it.tenant == IN_FAMILY }

            lost.tryEmit(FAMILY_ID)
            runCurrent()
            gate.complete(Unit)
            runCurrent()

            assertEquals(listOf("work", "shared-team"), vm.state.value.calendars.map { it.id })
            assertFalse(vm.state.value.busy)
            vm.close()
        }

    @Test fun `a lost space leaves the list`() = runTest(dispatcher) {
        val vm = listModel()
        catalog.calendars = catalog.calendars.filterNot { it.tenant == IN_FAMILY }

        lost.tryEmit(FAMILY_ID)
        runCurrent()

        assertEquals(listOf("work", "shared-team"), vm.state.value.calendars.map { it.id })
        assertEquals(listOf(CalendarSpaceSection(TEAM_ID, "Team")), vm.state.value.spaces)
        vm.close()
    }
}
