package cz.alldots.app.presentation

import androidx.lifecycle.ViewModelStore
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val MEETING = entry("meeting", schedule = schedule("10:00", "11:30"))
private val LUNCH = entry("lunch", schedule = schedule("10:30", "12:00"))
private val INVOICE = entry("invoice", CalendarEntryKind.TASK, schedule("14:00", null), calendarId = "tasks")
private val HOLIDAY = entry("holiday", CalendarEntryKind.HOLIDAY, schedule(null, null), readOnly = true)
private val TRIP = entry("trip", schedule = schedule(null, null, endDay = DAY_ZERO.plusDays(2)))
private val BLINK = entry("blink", schedule = schedule("08:00", "08:05"))
private val AFTER_BLINK = entry("after", schedule = schedule("08:10", "08:40"))
private val CASCADED = entry("cascaded", schedule = schedule("10:45", "11:45"))

@OptIn(ExperimentalCoroutinesApi::class)
class CalendarViewModelTest : MainDispatcherTest() {
    private val repository = FakeCalendarRepository()

    private fun viewModel(day: String = "2026-10-16") =
        CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
        ).calendarViewModel(day)

    private fun serve(vararg entries: cz.alldots.app.domain.CalendarEntry, pending: Int = 0) {
        repository.onWindow = { _, _ ->
            RepositoryResult.Content(
                window(entries.toList(), listOf(calendarInfo("work"), calendarInfo("tasks", "#FF9500")), pending),
            )
        }
    }

    private fun TestScope.loaded(day: String = "2026-10-16"): CalendarViewModel =
        viewModel(day).also { runCurrent() }

    @Test fun `starts loading on the given day in the day view`() = runTest(dispatcher) {
        val vm = viewModel("2026-10-14")
        val state = vm.state.value
        assertEquals(CalendarPhase.LOADING, state.phase)
        assertEquals(CalendarZoom.DAY, state.zoom)
        assertEquals("2026-10-14", state.selectedDay)
        assertEquals(42, state.monthGrid.size)
        assertEquals("2026-09-28", state.monthGrid.first())
        assertEquals("2026-11-08", state.monthGrid.last())
        vm.close()
    }

    @Test fun `a bad initial day falls back and the server names today`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded("nonsense")
        assertEquals("2026-10-16", vm.state.value.today)
        assertEquals(13 * 60 + 24, vm.state.value.nowMinutes)
        vm.close()
    }

    @Test fun `the window covers the month grid and a week on each side`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        val gridStart = DAY_ZERO.startOfMonth().startOfWeek()
        assertEquals(gridStart.plusDays(-7) to gridStart.plusDays(49), repository.ranges.single())
        assertEquals(57, vm.state.value.days.size)
        assertEquals("2026-09-21", vm.state.value.days.first().date)
        assertEquals("2026-11-16", vm.state.value.days.last().date)
        vm.close()
    }

    @Test fun `a task is coloured by its project and grey without one`() = runTest(dispatcher) {
        val inProject = entry(
            "project-task",
            CalendarEntryKind.TASK,
            schedule("15:00", null),
            calendarId = "tasks",
            projectColor = "#34C759",
        )
        serve(INVOICE, inProject)
        val vm = loaded()
        assertEquals("#8E8E93", vm.item("invoice").color)
        assertEquals("#34C759", vm.item("project-task").color)
        vm.close()
    }

    @Test fun `an event of a shared project has its colour and a personal one that of its calendar`() =
        runTest(dispatcher) {
            val space = Tenant.Space("s1")
            serve(
                entry("shared", projectColor = "#34C759", tenant = space),
                entry("plain", tenant = space),
                entry("mine", projectColor = "#34C759"),
                entry("task", CalendarEntryKind.TASK, schedule("15:00", null), tenant = space),
            )
            val vm = loaded()

            assertEquals(
                listOf("#34C759", "#FF9500", "#007AFF", "#8E8E93"),
                listOf("shared", "plain", "mine", "task").map { vm.item(it).color },
            )
            vm.close()
        }

    @Test fun `a task of a shared project somebody else is assigned to is shown like the person's own`() =
        runTest(dispatcher) {
            val space = Tenant.Space("s1")
            // What the server answers for a task the person is not assigned to: no reminder and no alarm.
            serve(entry("theirs", CalendarEntryKind.TASK, schedule("15:00", null), tenant = space), INVOICE)
            val vm = loaded()

            assertEquals(vm.item("invoice").color, vm.item("theirs").color)
            vm.close()
        }

    @Test fun `items are laid out beside the ones they overlap and coloured by their calendar`() = runTest(dispatcher) {
        serve(MEETING, LUNCH, INVOICE)
        val vm = loaded()
        val meeting = vm.item("meeting")
        val lunch = vm.item("lunch")
        assertEquals(CalendarPhase.CONTENT, vm.state.value.phase)
        assertEquals(0 to 2, meeting.column to meeting.columns)
        assertEquals(1 to 2, lunch.column to lunch.columns)
        assertEquals("#007AFF", meeting.color)
        assertEquals("#8E8E93", vm.item("invoice").color)
        assertEquals(600, meeting.startMinutes)
        assertEquals(690, meeting.endMinutes)
        assertTrue(meeting.hasEnd)
        val invoice = vm.item("invoice")
        assertEquals(14 * 60, invoice.startMinutes)
        assertEquals(14 * 60 + 30, invoice.endMinutes)
        assertFalse(invoice.hasEnd)
        vm.close()
    }

    @Test fun `an item that starts well after one it overlaps is stepped in over it`() = runTest(dispatcher) {
        serve(MEETING, CASCADED)
        val vm = loaded()
        val cascaded = vm.item("cascaded")
        assertEquals(listOf(0, 1), listOf(vm.item("meeting").depth, cascaded.depth))
        assertEquals(0 to 1, cascaded.column to cascaded.columns)
        vm.close()
    }

    @Test fun `a short item keeps its real end and the next one is laid out beside it`() = runTest(dispatcher) {
        serve(BLINK, AFTER_BLINK)
        val vm = loaded()
        val blink = vm.item("blink")
        assertEquals(8 * 60 to 8 * 60 + 5, blink.startMinutes to blink.endMinutes)
        assertEquals(listOf(0, 1), listOf(blink.column, vm.item("after").column))
        vm.close()
    }

    @Test fun `all day items and a holiday have no times and a span shows on each of its days`() = runTest(dispatcher) {
        serve(HOLIDAY, TRIP)
        val vm = loaded()
        assertTrue(vm.item("holiday").allDay)
        assertNull(vm.item("holiday").startMinutes)
        assertFalse(vm.item("holiday").editable)
        listOf("2026-10-16", "2026-10-17", "2026-10-18").forEach { date ->
            assertTrue(vm.day(date).items.any { it.id == "trip" && it.allDay })
        }
        assertTrue(vm.day("2026-10-19").items.none { it.id == "trip" })
        vm.close()
    }

    @Test fun `a sleep night draws an evening band and a morning band on the next day`() = runTest(dispatcher) {
        serve(sleepEntry(DAY_ZERO))
        val vm = loaded()
        assertEquals(23 * 60, vm.day("2026-10-16").sleepEvening?.bedMinutes)
        assertEquals(22 * 60 + 30, vm.day("2026-10-16").sleepEvening?.prepMinutes)
        assertEquals(6 * 60 + 45, vm.day("2026-10-17").sleepMorning?.wakeMinutes)
        assertEquals(23 * 60 to 24 * 60, vm.day("2026-10-16").sleepEvening?.let { it.fromMinutes to it.toMinutes })
        assertEquals(0 to 6 * 60 + 45, vm.day("2026-10-17").sleepMorning?.let { it.fromMinutes to it.toMinutes })
        assertNull(vm.day("2026-10-17").sleepMorning?.prepMinutes)
        assertNull(vm.day("2026-10-16").sleepMorning)
        assertTrue(vm.day("2026-10-16").items.isEmpty())
        vm.close()
    }

    @Test fun `the invitation count and the months of the year are in the state`() = runTest(dispatcher) {
        serve(MEETING, pending = 3)
        val vm = loaded()
        assertEquals(3, vm.state.value.pendingInvitations)
        val october = vm.state.value.months[9]
        assertEquals(CalendarMonthState(2026, 10, 3, 31), october)
        assertEquals(12, vm.state.value.months.size)
        vm.close()
    }

    @Test fun `a failing first load is an error that a retry recovers`() = runTest(dispatcher) {
        repository.onWindow = { _, _ -> unavailable }
        val vm = loaded()
        assertEquals(CalendarPhase.ERROR, vm.state.value.phase)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.failure)
        serve(MEETING)
        act(vm, CalendarAction.Navigation.Retry)
        assertEquals(CalendarPhase.CONTENT, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `an unexpected exception is an error without a reason`() = runTest(dispatcher) {
        repository.onWindow = { _, _ -> error("boom") }
        val vm = loaded()
        assertEquals(CalendarPhase.ERROR, vm.state.value.phase)
        assertNull(vm.state.value.failure)
        vm.close()
    }

    @Test fun `a failing reload keeps the content and reports a problem`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        repository.onWindow = { _, _ -> unavailable }
        act(vm, CalendarAction.Navigation.Refresh)
        assertEquals(CalendarPhase.CONTENT, vm.state.value.phase)
        assertEquals(1, vm.state.value.days.flatMap { it.items }.size)
        assertTrue(vm.state.value.problem)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure)
        act(vm, CalendarAction.Edit.DismissProblem)
        assertFalse(vm.state.value.problem)
        vm.close()
    }

    @Test fun `a load that answers late after a newer one does not publish`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        var calls = 0
        repository.onWindow = { _, _ ->
            calls += 1
            val mine = calls
            // The first load ignores its cancellation and answers last, as a data layer may.
            if (mine == 1) withContext(NonCancellable) { gate.await() }
            RepositoryResult.Content(window(listOf(if (mine == 1) MEETING else LUNCH)))
        }
        val vm = viewModel()
        runCurrent()
        act(vm, CalendarAction.Navigation.Refresh)
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("lunch"), vm.state.value.days.flatMap { it.items }.map { it.id })
        vm.close()
    }

    @Test fun `closing during a load publishes nothing and ignores later actions`() = runTest(dispatcher) {
        val vm = viewModel()
        vm.close()
        runCurrent()
        assertEquals(CalendarPhase.LOADING, vm.state.value.phase)
        vm.onAction(CalendarAction.Navigation.Show(CalendarZoom.MONTH, "2026-11-02"))
        assertEquals(CalendarZoom.DAY, vm.state.value.zoom)
        assertEquals(0, repository.calls.count { it == "window" })
    }

    @Test fun `clearing the store without close ends the ViewModel too`() = runTest(dispatcher) {
        val store = ViewModelStore()
        val vm = store.provide { viewModel() }
        runCurrent()
        store.clear()
        assertTrue(vm.isClosed)
        vm.onAction(CalendarAction.Navigation.Refresh)
        runCurrent()
        assertEquals(1, repository.calls.count { it == "window" })
    }

    @Test fun `paging a day stays inside the window and loads nothing`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Navigation.Page(1))
        act(vm, CalendarAction.Navigation.Page(1))
        assertEquals("2026-10-18", vm.state.value.selectedDay)
        assertEquals(1, repository.calls.count { it == "window" })
        act(vm, CalendarAction.Navigation.Page(-3))
        assertEquals("2026-10-15", vm.state.value.selectedDay)
        vm.close()
    }

    @Test fun `a day in another month loads that month and keeps the content meanwhile`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded("2026-10-30")
        act(vm, CalendarAction.Navigation.Page(2))
        assertEquals("2026-11-01", vm.state.value.selectedDay)
        assertEquals(2, repository.calls.count { it == "window" })
        assertEquals(CalendarPhase.CONTENT, vm.state.value.phase)
        assertEquals("2026-10-26", vm.state.value.monthGrid.first())
        vm.close()
    }

    @Test fun `zooming changes the shown zoom and the month grid follows the selected day`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Navigation.Show(CalendarZoom.MONTH, "2026-10-20"))
        assertEquals(CalendarZoom.MONTH, vm.state.value.zoom)
        assertEquals("2026-10-20", vm.state.value.selectedDay)
        act(vm, CalendarAction.Navigation.Page(1))
        assertEquals("2026-11-20", vm.state.value.selectedDay)
        act(vm, CalendarAction.Navigation.Show(CalendarZoom.YEAR, "2026-11-20"))
        act(vm, CalendarAction.Navigation.Page(-1))
        assertEquals("2025-11-20", vm.state.value.selectedDay)
        assertEquals(2025, vm.state.value.months.first().year)
        vm.close()
    }

    @Test fun `an unreadable day is ignored and today brings the view back`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Navigation.Show(CalendarZoom.MONTH, "never"))
        assertEquals(CalendarZoom.DAY, vm.state.value.zoom)
        act(vm, CalendarAction.Navigation.Page(5))
        act(vm, CalendarAction.Navigation.GoToday)
        assertEquals("2026-10-16", vm.state.value.selectedDay)
        vm.close()
    }

    @Test fun `a change another screen made reloads the calendar`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        serve(MEETING, LUNCH)
        repository.changes.changed()
        runCurrent()
        assertEquals(2, vm.state.value.days.flatMap { it.items }.size)
        assertEquals(2, repository.calls.count { it == "window" })
        vm.close()
    }

    @Test fun `refresh reloads unless a drag is in progress`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Navigation.Refresh)
        assertEquals(2, repository.calls.count { it == "window" })
        act(vm, CalendarAction.Gesture.DragMove("meeting", "2026-10-16", 15 * 60, false, null))
        act(vm, CalendarAction.Navigation.Refresh)
        assertEquals(2, repository.calls.count { it == "window" })
        vm.close()
    }

    @Test fun `the screens the calendar does not show itself are requested as effects`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        val effects = effectsOf(vm)
        act(vm, CalendarAction.Open.Calendars)
        act(vm, CalendarAction.Open.Invitations)
        act(vm, CalendarAction.Open.NewItem("2026-10-17"))
        act(vm, CalendarAction.Open.Sleep("2026-10-16"))
        act(vm, CalendarAction.Open.Agenda("2026-10-16"))
        assertEquals(
            listOf(
                CalendarEffect.OpenCalendars,
                CalendarEffect.OpenInvitations,
                CalendarEffect.OpenNewItem("2026-10-17"),
                CalendarEffect.OpenSleep("2026-10-16"),
                CalendarEffect.OpenAgenda("2026-10-16"),
            ),
            effects,
        )
        vm.close()
    }

    @Test fun `hidden calendars leave their items out and a vanished item is deselected`() = runTest(dispatcher) {
        repository.onWindow = { _, _ ->
            val calendars = listOf(calendarInfo("work"), calendarInfo("tasks", hidden = true))
            RepositoryResult.Content(window(listOf(MEETING, INVOICE), calendars))
        }
        val vm = loaded()
        assertEquals(listOf("meeting"), vm.state.value.days.flatMap { it.items }.map { it.id })
        act(vm, CalendarAction.Gesture.Select("meeting"))
        repository.onWindow = { _, _ ->
            RepositoryResult.Content(window(emptyList(), listOf(calendarInfo("work", kind = CalendarKind.OWN))))
        }
        act(vm, CalendarAction.Navigation.Refresh)
        assertNull(vm.state.value.selectedItemId)
        vm.close()
    }

    private fun viewModel(changes: MutableSharedFlow<Unit>) =
        CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            changes,
        ).calendarViewModel("2026-10-16")

    @Test fun `a write elsewhere in the window reloads the calendar`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        serve(MEETING)
        val vm = viewModel(changes).also { runCurrent() }
        val windowReads = repository.calls.count { it == "window" }
        serve(MEETING, LUNCH)
        changes.emit(Unit)
        runCurrent()
        assertEquals(windowReads + 1, repository.calls.count { it == "window" })
        assertEquals("lunch", vm.item("lunch").id)
        vm.close()
    }

    @Test fun `a write elsewhere does not reload the calendar while an item is dragged`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        serve(MEETING)
        val vm = viewModel(changes).also { runCurrent() }
        act(vm, CalendarAction.Gesture.DragMove("meeting", "2026-10-16", 14 * 60, false, null))
        val windowReads = repository.calls.count { it == "window" }
        changes.emit(Unit)
        runCurrent()
        assertEquals(windowReads, repository.calls.count { it == "window" })
        vm.close()
    }
}
