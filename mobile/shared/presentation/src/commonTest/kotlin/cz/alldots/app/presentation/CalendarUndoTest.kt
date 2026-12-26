package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.TenantItemRepository
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private val MEETING = entry("meeting", schedule = schedule("10:00", "11:30"))
private val INVOICE = entry("invoice", CalendarEntryKind.TASK, schedule("14:00", null), calendarId = "tasks")

/** What the calendar's gestures leave in the undo center. */
@OptIn(ExperimentalCoroutinesApi::class)
class CalendarUndoTest : MainDispatcherTest() {
    private val repository = FakeCalendarRepository()
    private val work = FakeWork()
    private lateinit var factory: CalendarViewModelFactory

    private fun TestScope.loaded(vararg entries: CalendarEntry): CalendarViewModel {
        repository.onWindow = { _, _ -> RepositoryResult.Content(window(entries.toList())) }
        work.onLoad = { kind, id ->
            RepositoryResult.Content(aTask(id).copy(kind = kind, schedule = Schedule("2026-10-15", "10:00", "11:30")))
        }
        return CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            items = work.itemRepository,
            undo = work.undo,
        ).calendarViewModel("2026-10-16").also { runCurrent() }
    }

    private fun TestScope.kinds(): List<UndoKind> {
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { work.undo.recorded.collect { kinds += it } }
        return kinds
    }

    private fun TestScope.act(vm: CalendarViewModel, action: CalendarAction) {
        vm.onAction(action)
        runCurrent()
    }

    @Test fun `a delete is restored by undo and deleted again by redo`() = runTest(dispatcher) {
        val vm = loaded(MEETING)
        val kinds = kinds()

        act(vm, CalendarAction.Edit.Delete("meeting"))
        work.undo.undo()
        runCurrent()
        work.undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.DELETE_ITEM), kinds)
        assertEquals(listOf("meeting"), work.restored)
        assertEquals(listOf("meeting"), work.deleted)
        vm.close()
    }

    @Test fun `a move to another day is put back to the old schedule by undo`() = runTest(dispatcher) {
        val vm = loaded(MEETING)
        val kinds = kinds()

        act(vm, CalendarAction.Gesture.MoveToDay("meeting", "2026-10-17"))
        work.undo.undo()
        runCurrent()

        assertEquals(listOf(UndoKind.MOVE_ITEM), kinds)
        val (item, change) = work.updates.single()
        assertEquals("meeting", item.id)
        assertEquals(ItemChange.Reschedule(Schedule(MEETING.schedule.date.toString(), "10:00", "11:30")), change)
        vm.close()
    }

    @Test fun `a task ticked off is opened again by undo`() = runTest(dispatcher) {
        val vm = loaded(INVOICE)
        val kinds = kinds()

        act(vm, CalendarAction.Gesture.ToggleDone("invoice"))
        work.undo.undo()
        runCurrent()

        assertEquals(listOf(UndoKind.EDIT_ITEM), kinds)
        assertEquals(ItemKind.TASK, work.updates.single().first.kind)
        assertEquals(ItemChange.Done(false), work.updates.single().second)
        vm.close()
    }

    @Test fun `undo and redo each name what the other step left`() = runTest(dispatcher) {
        fun on(day: String) = ItemChange.Reschedule(Schedule(day, "10:00", "11:30"))
        val cases = listOf(
            Triple(
                MEETING,
                CalendarAction.Gesture.MoveToDay("meeting", "2026-10-17"),
                listOf<ItemChange>(on("2026-10-17"), on(MEETING.schedule.date.toString())),
            ),
            Triple(
                INVOICE,
                CalendarAction.Gesture.ToggleDone("invoice"),
                listOf<ItemChange>(ItemChange.Done(true), ItemChange.Done(false)),
            ),
        )
        for ((item, action, left) in cases) {
            work.updatedOver.clear()
            val vm = loaded(item)
            act(vm, action)
            work.undo.undo()
            runCurrent()
            work.undo.redo()
            runCurrent()

            assertEquals<List<ItemChange?>>(left, work.updatedOver, item.id)
            vm.close()
        }
    }

    @Test fun `a duplicate is deleted by undo and an occurrence of a series is not stored`() = runTest(dispatcher) {
        val vm = loaded(MEETING, entry("standup", seriesId = "s1"))
        val kinds = kinds()

        act(vm, CalendarAction.Edit.Duplicate("meeting"))
        act(vm, CalendarAction.Edit.Delete("standup"))

        assertEquals(listOf(UndoKind.ADD_ITEM), kinds)
        work.undo.undo()
        runCurrent()
        assertEquals(1, work.deleted.size)
        assertTrue(work.restored.isEmpty())
        vm.close()
    }

    @Test fun `a created event is deleted by undo and a repeating one is not stored`() = runTest(dispatcher) {
        val sheet = CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            items = work.itemRepository,
            undo = work.undo,
        ).newCalendarItemViewModel("2026-10-17").also { runCurrent() }
        val kinds = kinds()
        val create = NewItemAction.Create(NewItemKind.EVENT, "Lunch", "2026-10-17", true, 725, true, 780, "", "work")

        sheet.onAction(create)
        runCurrent()
        work.undo.undo()
        runCurrent()

        assertEquals(listOf(UndoKind.ADD_ITEM), kinds)
        assertEquals(1, work.deleted.size)
        sheet.close()

        val repeating = CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            items = work.itemRepository,
            undo = work.undo,
        ).newCalendarItemViewModel("2026-10-17").also { runCurrent() }
        repeating.onAction(create.copy(repeat = NewItemRepeat.WEEKLY))
        runCurrent()

        assertEquals(listOf(UndoKind.ADD_ITEM), kinds)
        repeating.close()
    }

    /**
     * The calendar of a window whose items are held by the person's tenant and by the space `s1`: a step goes to the
     * one [tenants] says, and what a tenant stores is [stored] of what the person sees.
     */
    private fun TestScope.shared(
        theirs: FakeWork,
        tenants: ItemTenants,
        vararg entries: CalendarEntry,
        stored: (CalendarSchedule) -> CalendarSchedule = { it },
    ): CalendarViewModel {
        repository.onWindow = { _, _ -> RepositoryResult.Content(window(entries.toList())) }
        listOf(work, theirs).forEach { side ->
            side.onLoad = { kind, id -> RepositoryResult.Content(aTask(id).copy(kind = kind)) }
        }
        val calendar = object : CalendarRepository by repository {
            override suspend fun storedSchedule(entry: CalendarEntry, schedule: CalendarSchedule) =
                if (entry.tenant == Tenant.Personal) schedule else stored(schedule)
        }
        val items = TenantItemRepository(
            { if (it == Tenant.Personal) work.itemRepository else theirs.itemRepository },
            tenants,
            Tenant.Personal,
        )
        return CalendarViewModelFactory(
            calendar,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            items = items,
            undo = work.undo,
            projects = { RepositoryResult.Content(listOf(ProjectRef("house", "House", spaceId = "s1"))) },
        ).also { factory = it }.calendarViewModel("2026-10-16").also { runCurrent() }
    }

    private fun TestScope.undoOne() {
        work.undo.undo()
        runCurrent()
    }

    @Test fun `what is done in a shared project is taken back in its tenant and where the item went since`() =
        runTest(dispatcher) {
            val space = Tenant.Space("s1")
            val meeting = MEETING.copy(tenant = space)
            val invoice = INVOICE.copy(tenant = space)
            data class Case(val action: CalendarAction, val written: (FakeWork) -> List<String>)
            val cases = listOf(
                Case(CalendarAction.Gesture.MoveToDay("meeting", "2026-10-17")) { it.updates.map { u -> u.first.id } },
                Case(CalendarAction.Gesture.ToggleDone("invoice")) { it.updates.map { u -> u.first.id } },
                Case(CalendarAction.Edit.Delete("meeting")) { it.restored.toList() },
                Case(CalendarAction.Edit.Duplicate("meeting")) { it.deleted.toList() },
            )
            for ((case, back) in cases.flatMap { listOf(it to false, it to true) }) {
                val theirs = FakeWork()
                val tenants = ItemTenants()
                tenants.learn(listOf("meeting", "invoice", "copy"), space)
                work.updates.clear()
                work.deleted.clear()
                work.restored.clear()
                val vm = shared(theirs, tenants, meeting, invoice)
                act(vm, case.action)
                if (back) tenants.learn(listOf("meeting", "invoice", "copy"), Tenant.Personal)

                undoOne()

                val (holding, other) = if (back) work to theirs else theirs to work
                assertEquals(1, case.written(holding).size, "${case.action} back=$back")
                assertTrue(case.written(other).isEmpty(), "${case.action} back=$back")
                vm.close()
            }
        }

    @Test fun `two quick ticks of a shared project's task are taken back one after the other`() =
        runTest(dispatcher) {
            val space = Tenant.Space("s1")
            val theirs = FakeWork()
            val tenants = ItemTenants()
            tenants.learn(listOf("invoice"), space)
            val vm = shared(theirs, tenants, INVOICE.copy(tenant = space))
            repository.onWindow = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
            repeat(2) { act(vm, CalendarAction.Gesture.ToggleDone("invoice")) }

            repeat(2) { undoOne() }

            assertEquals(
                listOf(ItemChange.Done(true), ItemChange.Done(false)),
                theirs.updates.map { it.second },
            )
            vm.close()
        }

    @Test fun `the creation of an item in a shared project is taken back where the item is`() = runTest(dispatcher) {
        for (back in listOf(false, true)) {
            val theirs = FakeWork()
            val tenants = ItemTenants()
            work.deleted.clear()
            val vm = shared(theirs, tenants)
            // The merged repository learns a new item's tenant before it answers.
            tenants.learn(listOf("new1"), Tenant.Space("s1"))
            val form = factory.newCalendarItemViewModel("2026-10-17").also { runCurrent() }

            form.onAction(
                NewItemAction.Create(
                    NewItemKind.EVENT, "Lunch", "2026-10-17", false, 0, false, 0, "", "", projectId = "house",
                ),
            )
            runCurrent()
            if (back) tenants.learn(listOf("new1"), Tenant.Personal)
            undoOne()

            val (holding, other) = if (back) work to theirs else theirs to work
            assertEquals(listOf("new1"), holding.deleted.toList(), "back=$back")
            assertTrue(other.deleted.isEmpty(), "back=$back")
            form.close()
            vm.close()
        }
    }

    @Test fun `a move in a space of another zone is taken back and redone to the same moment`() = runTest(dispatcher) {
        fun hourEarlier(schedule: CalendarSchedule) = schedule.copy(
            timeFrom = schedule.timeFrom?.let { ClockTime(it.minutes - 60) },
            timeTo = schedule.timeTo?.let { ClockTime(it.minutes - 60) },
        )
        val theirs = FakeWork()
        val tenants = ItemTenants().apply { learn(listOf("meeting"), Tenant.Space("s1")) }
        val vm = shared(theirs, tenants, MEETING.copy(tenant = Tenant.Space("s1")), stored = ::hourEarlier)

        act(vm, CalendarAction.Gesture.MoveToDay("meeting", "2026-10-17"))
        undoOne()
        work.undo.redo()
        runCurrent()

        fun on(day: String) = ItemChange.Reschedule(Schedule(day, "09:00", "10:30"))
        assertEquals<List<ItemChange?>>(
            listOf(on("2026-10-17"), on(MEETING.schedule.date.toString())),
            theirs.updatedOver,
        )
        vm.close()
    }
}
