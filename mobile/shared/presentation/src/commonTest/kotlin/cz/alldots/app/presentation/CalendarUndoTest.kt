package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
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

    private fun TestScope.loaded(vararg entries: cz.alldots.app.domain.CalendarEntry): CalendarViewModel {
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
}
