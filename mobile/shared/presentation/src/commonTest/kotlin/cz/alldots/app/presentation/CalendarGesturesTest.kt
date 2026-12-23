package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val MEETING = entry("meeting", schedule = schedule("10:00", "11:30"))
private val INVOICE = entry("invoice", CalendarEntryKind.TASK, schedule("14:00", null), calendarId = "tasks")
private val STANDUP =
    entry("series@2026-10-16", schedule = schedule("09:00", "09:30"), readOnly = true, seriesId = "series")
private val HOLIDAY = entry("holiday", CalendarEntryKind.HOLIDAY, schedule(null, null), readOnly = true)
private val LATE = entry("late", schedule = schedule("22:00", "02:00", endDay = DAY_ZERO.plusDays(1)))
private val TRIP = entry("trip", schedule = schedule(null, null, endDay = DAY_ZERO.plusDays(2)))

/** Taps, drags and drops, the checkboxes of tasks, and cutting, copying, pasting and deleting items. */
@OptIn(ExperimentalCoroutinesApi::class)
class CalendarGesturesTest : MainDispatcherTest() {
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

    @Test fun `a tap opens the details of the item`() = runTest(dispatcher) {
        serve(MEETING, INVOICE)
        val vm = loaded()
        val effects = effectsOf(vm)
        act(vm, CalendarAction.Gesture.Tap("invoice"))
        assertEquals(CalendarEffect.OpenDetails("invoice", CalendarItemKind.TASK, "2026-10-16"), effects.single())
        vm.close()
    }

    @Test fun `a tap while another item is selected only deselects`() = runTest(dispatcher) {
        serve(MEETING, INVOICE)
        val vm = loaded()
        val effects = effectsOf(vm)
        act(vm, CalendarAction.Gesture.Select("meeting"))
        assertEquals("meeting", vm.state.value.selectedItemId)
        act(vm, CalendarAction.Gesture.Tap("invoice"))
        assertNull(vm.state.value.selectedItemId)
        assertTrue(effects.isEmpty())
        vm.close()
    }

    @Test fun `a tap on the selected item only lets go of it`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        val effects = effectsOf(vm)
        act(vm, CalendarAction.Gesture.Select("meeting"))
        act(vm, CalendarAction.Gesture.Tap("meeting"))
        assertNull(vm.state.value.selectedItemId)
        assertTrue(effects.isEmpty())
        vm.close()
    }

    @Test fun `only an editable item can be selected and a tap beside deselects`() = runTest(dispatcher) {
        serve(MEETING, HOLIDAY)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.Select("holiday"))
        assertNull(vm.state.value.selectedItemId)
        act(vm, CalendarAction.Gesture.Select("missing"))
        assertNull(vm.state.value.selectedItemId)
        act(vm, CalendarAction.Gesture.Select("meeting"))
        act(vm, CalendarAction.Gesture.TapBackground)
        assertNull(vm.state.value.selectedItemId)
        vm.close()
    }

    @Test fun `dragging previews a snapped move that keeps the duration`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragMove("meeting", "2026-10-16", 14 * 60 + 8, false, null))
        val drag = vm.state.value.drag
        assertEquals(CalendarDrag("meeting", "2026-10-16", false, 14 * 60 + 15, 15 * 60 + 45, null, false), drag)
        assertEquals("meeting", vm.state.value.selectedItemId)
        vm.close()
    }

    @Test fun `dragging or pasting an event over midnight keeps its schedule`() = runTest(dispatcher) {
        serve(LATE)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragMove("late", "2026-10-16", 10 * 60, false, null))
        assertEquals(22 * 60, vm.state.value.drag?.startMinutes)
        act(vm, CalendarAction.Gesture.DragResize("late", CalendarEdge.END, 3 * 60))
        assertEquals(22 * 60, vm.state.value.drag?.startMinutes)
        act(vm, CalendarAction.Edit.Copy("late"))
        act(vm, CalendarAction.Edit.Paste("2026-10-18", 10 * 60, false))
        assertEquals(LATE.schedule, repository.lastSchedule)
        vm.close()
    }

    @Test fun `a pointer carries an event over midnight to another day and time`() = runTest(dispatcher) {
        serve(LATE, TRIP, HOLIDAY)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragToDay("late", "2026-10-18", 23 * 60 + 4))
        assertEquals(
            CalendarDrag("late", "2026-10-18", false, 23 * 60, 3 * 60, null, false, "2026-10-19"),
            vm.state.value.drag,
        )
        act(vm, CalendarAction.Gesture.DragEdge("late", CalendarEdge.END, "2026-10-17", 60))
        assertEquals("2026-10-17" to 60, vm.state.value.drag?.let { it.endDate to it.endMinutes })
        act(vm, CalendarAction.Gesture.DragEdge("trip", CalendarEdge.START, "2026-10-17", null))
        assertEquals("2026-10-17" to "2026-10-18", vm.state.value.drag?.let { it.date to it.endDate })
        act(vm, CalendarAction.Gesture.DragToDay("trip", "2026-10-20", null))
        act(vm, CalendarAction.Gesture.EndDrag(commit = true))
        assertEquals("2026-10-20" to "2026-10-22", repository.lastSchedule?.let { "${it.date}" to "${it.endDate}" })
        act(vm, CalendarAction.Gesture.DragToDay("holiday", "2026-10-20", null))
        act(vm, CalendarAction.Gesture.DragEdge("late", CalendarEdge.END, "never", 60))
        assertNull(vm.state.value.drag)
        vm.close()
    }

    @Test fun `a copy or a paste of an event over midnight lands where the pointer put it`() = runTest(dispatcher) {
        serve(LATE, TRIP)
        val vm = loaded()
        act(vm, CalendarAction.Edit.Cut("trip"))
        act(vm, CalendarAction.Edit.CopyTo("late", "2026-10-18", 23 * 60, false))
        assertEquals("2026-10-18" to "2026-10-19", repository.lastSchedule?.let { "${it.date}" to "${it.endDate}" })
        assertEquals(CalendarClipboard(CalendarClipboardMode.CUT, TRIP.title), vm.state.value.clipboard)
        act(vm, CalendarAction.Edit.Copy("late"))
        act(vm, CalendarAction.Edit.PasteAt("2026-10-20", null))
        assertEquals("2026-10-20 22:00", repository.lastSchedule?.let { "${it.date} ${it.timeFrom}" })
        vm.close()
    }

    @Test fun `a repeating event dropped on another day asks which occurrences move`() = runTest(dispatcher) {
        serve(STANDUP)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragToDay("series@2026-10-16", "2026-10-17", null))
        act(vm, CalendarAction.Gesture.EndDrag(commit = true))
        assertEquals("series@2026-10-16", vm.state.value.askingScope)
        vm.close()
    }

    @Test fun `dragging over the all day row previews an all day item`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragMove("meeting", "2026-10-17", 0, true, null))
        val drag = vm.state.value.drag
        assertEquals(true, drag?.allDay)
        assertNull(drag?.startMinutes)
        assertEquals("2026-10-17", drag?.date)
        vm.close()
    }

    @Test fun `a task over an event is previewed as going into it and over itself is not`() = runTest(dispatcher) {
        serve(MEETING, INVOICE)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragMove("invoice", "2026-10-16", 10 * 60, false, "meeting"))
        assertEquals("meeting", vm.state.value.drag?.intoEventId)
        act(vm, CalendarAction.Gesture.DragMove("invoice", "2026-10-16", 10 * 60, false, "invoice"))
        assertNull(vm.state.value.drag?.intoEventId)
        act(vm, CalendarAction.Gesture.DragMove("meeting", "2026-10-16", 10 * 60, false, "lunch"))
        assertNull(vm.state.value.drag?.intoEventId)
        vm.close()
    }

    @Test fun `a read only item or an unknown day cannot be dragged`() = runTest(dispatcher) {
        serve(MEETING, HOLIDAY)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragMove("holiday", "2026-10-16", 600, false, null))
        act(vm, CalendarAction.Gesture.DragMove("meeting", "never", 600, false, null))
        act(vm, CalendarAction.Gesture.DragResize("holiday", CalendarEdge.END, 600))
        assertNull(vm.state.value.drag)
        vm.close()
    }

    @Test fun `handles resize in steps and never invert the item`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragResize("meeting", CalendarEdge.END, 12 * 60 + 5))
        assertEquals(10 * 60 to 12 * 60, vm.state.value.drag?.startMinutes to vm.state.value.drag?.endMinutes)
        act(vm, CalendarAction.Gesture.DragResize("meeting", CalendarEdge.END, 9 * 60))
        assertEquals(10 * 60 + 15, vm.state.value.drag?.endMinutes)
        act(vm, CalendarAction.Gesture.DragResize("meeting", CalendarEdge.START, 11 * 60 + 30))
        assertEquals(11 * 60 + 15, vm.state.value.drag?.startMinutes)
        assertEquals(11 * 60 + 30, vm.state.value.drag?.endMinutes)
        vm.close()
    }

    @Test fun `dropping a drag writes the previewed schedule and shows the new data`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.Select("meeting"))
        act(vm, CalendarAction.Gesture.DragMove("meeting", "2026-10-17", 15 * 60, false, null))
        serve(MEETING.copy(date = DAY_ZERO.plusDays(1)))
        act(vm, CalendarAction.Gesture.EndDrag(true))
        assertEquals(listOf("window", "reschedule meeting", "window"), repository.calls)
        assertEquals(schedule("15:00", "16:30", DAY_ZERO.plusDays(1)), repository.lastSchedule)
        assertNull(vm.state.value.drag)
        assertEquals("meeting", vm.state.value.selectedItemId, "Still held where it landed, as in the system Calendar")
        assertFalse(vm.state.value.busy)
        assertTrue(vm.day("2026-10-17").items.any { it.id == "meeting" })
        vm.close()
    }

    @Test fun `a drop shows the item at its new place at once and a second drop meanwhile is written after it`() =
        runTest(dispatcher) {
            serve(MEETING, INVOICE)
            val vm = loaded()
            act(vm, CalendarAction.Gesture.DragMove("meeting", "2026-10-16", 15 * 60, false, null))
            vm.onAction(CalendarAction.Gesture.EndDrag(true))
            assertNull(vm.state.value.drag, "No preview, and so no trace of the old place, while the write runs")
            assertEquals(15 * 60 to 16 * 60 + 30, vm.item("meeting").let { it.startMinutes to it.endMinutes })
            act(vm, CalendarAction.Gesture.DragMove("invoice", "2026-10-16", 8 * 60, false, null))
            vm.onAction(CalendarAction.Gesture.EndDrag(true))
            runCurrent()
            assertEquals(
                listOf("reschedule meeting", "reschedule invoice"),
                repository.calls.filter { it.startsWith("reschedule") },
            )
            assertNull(vm.state.value.drag)
            assertFalse(vm.state.value.busy)
            vm.close()
        }

    @Test fun `quick checks of several tasks are all written one after another`() = runTest(dispatcher) {
        serve(INVOICE, INVOICE.copy(id = "second"), INVOICE.copy(id = "third"))
        val vm = loaded()
        listOf("invoice", "second", "third").forEach { vm.onAction(CalendarAction.Gesture.ToggleDone(it)) }
        runCurrent()
        assertEquals(
            listOf("done invoice true", "done second true", "done third true"),
            repository.calls.filter { it.startsWith("done") },
        )
        vm.close()
    }

    @Test fun `a drop that the server refuses removes the preview and reports it`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        repository.writeResult = RepositoryResult.Failure(FailureKind.REJECTED)
        act(vm, CalendarAction.Gesture.DragMove("meeting", "2026-10-16", 15 * 60, false, null))
        act(vm, CalendarAction.Gesture.EndDrag(true))
        assertNull(vm.state.value.drag)
        assertFalse(vm.state.value.busy)
        assertTrue(vm.state.value.problem)
        assertEquals(FailureKind.REJECTED, vm.state.value.problemFailure)
        assertEquals("meeting", vm.state.value.selectedItemId, "Still held, so the drag can be tried again")
        vm.close()
    }

    @Test fun `a refused drop puts the item back at the place it was dragged from`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        val before = vm.item("meeting").let { it.startMinutes to it.endMinutes }
        val gate = CompletableDeferred<Unit>()
        repository.writeGate = gate
        repository.writeResult = RepositoryResult.Failure(FailureKind.REJECTED)
        act(vm, CalendarAction.Gesture.DragMove("meeting", "2026-10-16", 15 * 60, false, null))
        vm.onAction(CalendarAction.Gesture.EndDrag(true))
        runCurrent()
        assertEquals(15 * 60, vm.item("meeting").startMinutes, "The item is drawn at the drop while the write runs")

        gate.complete(Unit)
        runCurrent()
        assertEquals(before, vm.item("meeting").let { it.startMinutes to it.endMinutes })
        assertEquals(FailureKind.REJECTED, vm.state.value.problemFailure)
        assertEquals("meeting", vm.state.value.selectedItemId, "Held back at the place it was dragged from")
        vm.close()
    }

    @Test fun `a drag that is cancelled writes nothing`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragMove("meeting", "2026-10-16", 15 * 60, false, null))
        act(vm, CalendarAction.Gesture.EndDrag(false))
        act(vm, CalendarAction.Gesture.EndDrag(true))
        assertNull(vm.state.value.drag)
        assertEquals(listOf("window"), repository.calls)
        vm.close()
    }

    @Test fun `dropping a task on an event puts it into the event`() = runTest(dispatcher) {
        serve(MEETING, INVOICE)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.Select("invoice"))
        act(vm, CalendarAction.Gesture.DragMove("invoice", "2026-10-16", 10 * 60, false, "meeting"))
        act(vm, CalendarAction.Gesture.EndDrag(true))
        assertTrue("host invoice meeting" in repository.calls)
        assertTrue(repository.calls.none { it.startsWith("reschedule") })
        assertNull(vm.state.value.selectedItemId, "A task put into an event is no longer held on its own")
        vm.close()
    }

    @Test fun `a task of a space is put into an event of its space and not into another tenant's`() =
        runTest(dispatcher) {
            val space = Tenant.Space("s1")
            serve(MEETING.copy(tenant = space), INVOICE.copy(tenant = space), MEETING.copy(id = "own-meeting"))
            val vm = loaded()
            act(vm, CalendarAction.Gesture.Select("invoice"))
            act(vm, CalendarAction.Gesture.DragMove("invoice", "2026-10-16", 10 * 60, false, "own-meeting"))
            act(vm, CalendarAction.Gesture.EndDrag(true))
            assertTrue(repository.calls.none { it.startsWith("host") }, "${repository.calls}")

            act(vm, CalendarAction.Gesture.Select("invoice"))
            act(vm, CalendarAction.Gesture.DragMove("invoice", "2026-10-16", 10 * 60, false, "meeting"))
            act(vm, CalendarAction.Gesture.EndDrag(true))
            assertTrue("host invoice meeting" in repository.calls, "${repository.calls}")
            vm.close()
        }

    @Test fun `dropping a repeating event somewhere else asks which occurrences it is for and writes nothing`() =
        runTest(dispatcher) {
            serve(STANDUP)
            val vm = loaded()
            assertTrue(vm.item(STANDUP.id).editable)
            assertTrue(vm.item(STANDUP.id).repeating)
            act(vm, CalendarAction.Gesture.DragMove(STANDUP.id, "2026-10-16", 8 * 60, false, null))
            act(vm, CalendarAction.Gesture.EndDrag(true))
            assertEquals(STANDUP.id, vm.state.value.askingScope)
            assertNull(vm.state.value.selectedItemId)
            assertNull(vm.state.value.drag)
            assertEquals(8 * 60 to 8 * 60 + 30, vm.item(STANDUP.id).let { it.startMinutes to it.endMinutes })
            assertEquals(listOf("window"), repository.calls)
            vm.close()
        }

    @Test fun `the answer writes the dragged move to the one occurrence or to it and the later ones`() =
        runTest(dispatcher) {
            val cases = mapOf(
                CalendarChangeScope.THIS_EVENT to "reschedule ${STANDUP.id}",
                CalendarChangeScope.FUTURE_EVENTS to "reschedule following ${STANDUP.id}",
            )
            for ((scope, write) in cases) {
                repository.calls.clear()
                serve(STANDUP)
                val vm = loaded()
                act(vm, CalendarAction.Gesture.DragMove(STANDUP.id, "2026-10-17", 8 * 60, false, null))
                act(vm, CalendarAction.Gesture.EndDrag(true))
                act(vm, CalendarAction.Gesture.ApplyScope(scope))
                assertEquals(listOf("window", write, "window"), repository.calls, "$scope")
                assertEquals(schedule("08:00", "08:30", DAY_ZERO.plusDays(1)), repository.lastSchedule, "$scope")
                assertEquals(STANDUP.id, repository.lastRescheduled?.id, "$scope")
                assertNull(vm.state.value.askingScope, "$scope")
                assertNull(vm.state.value.drag, "$scope")
                // The question is answered once: a second answer finds no move to write.
                act(vm, CalendarAction.Gesture.ApplyScope(scope))
                assertEquals(1, repository.calls.count { it == write }, "$scope")
                vm.close()
            }
        }

    @Test fun `answering for the later events shows them moved with the dragged one while the write runs`() =
        runTest(dispatcher) {
            val later = entry(
                "series@2026-10-17",
                schedule = schedule("09:00", "09:30", DAY_ZERO.plusDays(1)),
                readOnly = true,
                seriesId = "series",
            )
            serve(STANDUP, later)
            val vm = loaded()
            val gate = CompletableDeferred<Unit>()
            repository.writeGate = gate
            act(vm, CalendarAction.Gesture.DragMove(STANDUP.id, "2026-10-16", 8 * 60, false, null))
            act(vm, CalendarAction.Gesture.EndDrag(true))
            vm.onAction(CalendarAction.Gesture.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
            runCurrent()
            assertEquals(8 * 60, vm.item(STANDUP.id).startMinutes, "The dragged occurrence is drawn at the drop")
            assertEquals(8 * 60, vm.item(later.id).startMinutes, "A later occurrence of the series moves with it")

            gate.complete(Unit)
            runCurrent()
            vm.close()
        }

    @Test fun `answering for this event only leaves the later events where they are while the write runs`() =
        runTest(dispatcher) {
            val later = entry(
                "series@2026-10-17",
                schedule = schedule("09:00", "09:30", DAY_ZERO.plusDays(1)),
                readOnly = true,
                seriesId = "series",
            )
            serve(STANDUP, later)
            val vm = loaded()
            val gate = CompletableDeferred<Unit>()
            repository.writeGate = gate
            act(vm, CalendarAction.Gesture.DragMove(STANDUP.id, "2026-10-16", 8 * 60, false, null))
            act(vm, CalendarAction.Gesture.EndDrag(true))
            vm.onAction(CalendarAction.Gesture.ApplyScope(CalendarChangeScope.THIS_EVENT))
            runCurrent()
            assertEquals(8 * 60, vm.item(STANDUP.id).startMinutes)
            assertEquals(9 * 60, vm.item(later.id).startMinutes)
            assertNull(vm.state.value.selectedItemId, "Answering the question lets go of the event")

            gate.complete(Unit)
            runCurrent()
            vm.close()
        }

    @Test fun `a refused write for the later events puts them back with the dragged one`() = runTest(dispatcher) {
        val later = entry(
            "series@2026-10-17",
            schedule = schedule("09:00", "09:30", DAY_ZERO.plusDays(1)),
            readOnly = true,
            seriesId = "series",
        )
        serve(STANDUP, later)
        val vm = loaded()
        val gate = CompletableDeferred<Unit>()
        repository.writeGate = gate
        repository.writeResult = RepositoryResult.Failure(FailureKind.REJECTED)
        act(vm, CalendarAction.Gesture.DragMove(STANDUP.id, "2026-10-16", 8 * 60, false, null))
        act(vm, CalendarAction.Gesture.EndDrag(true))
        vm.onAction(CalendarAction.Gesture.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
        runCurrent()
        assertEquals(8 * 60, vm.item(later.id).startMinutes, "The later occurrence is drawn moved while the write runs")

        gate.complete(Unit)
        runCurrent()
        assertEquals(9 * 60, vm.item(STANDUP.id).startMinutes)
        assertEquals(9 * 60, vm.item(later.id).startMinutes)
        assertEquals(FailureKind.REJECTED, vm.state.value.problemFailure)
        vm.close()
    }

    @Test fun `a read while the question is open ends it and shows the event where it was`() = runTest(dispatcher) {
        serve(STANDUP)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragMove(STANDUP.id, "2026-10-16", 8 * 60, false, null))
        act(vm, CalendarAction.Gesture.EndDrag(true))
        assertEquals(STANDUP.id, vm.state.value.askingScope)
        assertEquals(8 * 60, vm.item(STANDUP.id).startMinutes, "The question shows the move")

        repository.changes.changed()
        runCurrent()
        assertNull(vm.state.value.askingScope, "A read ends the question")
        assertEquals(9 * 60, vm.item(STANDUP.id).startMinutes, "and the move it showed goes with it")
        assertTrue(repository.calls.none { it.startsWith("reschedule") })
        vm.close()
    }

    @Test fun `cancelling the question puts the event back and writes nothing`() = runTest(dispatcher) {
        serve(STANDUP)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.DragMove(STANDUP.id, "2026-10-16", 8 * 60, false, null))
        act(vm, CalendarAction.Gesture.EndDrag(true))
        act(vm, CalendarAction.Gesture.CancelScope)
        assertNull(vm.state.value.askingScope)
        assertNull(vm.state.value.drag)
        act(vm, CalendarAction.Gesture.ApplyScope(CalendarChangeScope.THIS_EVENT))
        act(vm, CalendarAction.Gesture.EndDrag(true))
        assertEquals(listOf("window"), repository.calls)
        vm.close()
    }

    @Test fun `a drop that needs no answer is written without a question`() = runTest(dispatcher) {
        data class Case(val name: String, val itemId: String, val rawStart: Int, val written: List<String>)
        val cases = listOf(
            Case("an event that does not repeat", "meeting", 15 * 60, listOf("reschedule meeting")),
            // A repeating event dropped where it already is changes nothing, so there is nothing to ask about.
            Case("a repeating event dropped in place", STANDUP.id, 9 * 60, emptyList()),
        )
        for (case in cases) {
            repository.calls.clear()
            serve(MEETING, STANDUP)
            val vm = loaded()
            act(vm, CalendarAction.Gesture.DragMove(case.itemId, "2026-10-16", case.rawStart, false, null))
            vm.onAction(CalendarAction.Gesture.EndDrag(true))
            assertNull(vm.state.value.askingScope, case.name)
            runCurrent()
            assertEquals(case.written, repository.calls.filter { it.startsWith("reschedule") }, case.name)
            assertNull(vm.state.value.drag, case.name)
            vm.close()
        }
    }

    @Test fun `deleting the later occurrences ends the series of a repeating event and of nothing else`() =
        runTest(dispatcher) {
            serve(MEETING, STANDUP)
            val vm = loaded()
            act(vm, CalendarAction.Gesture.Select(STANDUP.id))
            act(vm, CalendarAction.Edit.DeleteFollowing(STANDUP.id))
            assertNull(vm.state.value.selectedItemId)
            act(vm, CalendarAction.Gesture.Select("meeting"))
            act(vm, CalendarAction.Edit.DeleteFollowing("meeting"))
            assertNull(vm.state.value.selectedItemId)
            assertEquals(listOf("delete following ${STANDUP.id}"), repository.calls.filter { it.startsWith("delete") })
            vm.close()
        }

    @Test fun `a task is done and open again`() = runTest(dispatcher) {
        serve(INVOICE, INVOICE.copy(id = "paid", status = "done"))
        val vm = loaded()
        act(vm, CalendarAction.Gesture.ToggleDone("invoice"))
        act(vm, CalendarAction.Gesture.ToggleDone("paid"))
        act(vm, CalendarAction.Gesture.ToggleDone("meeting"))
        assertEquals(listOf("done invoice true", "done paid false"), repository.calls.filter { it.startsWith("done") })
        assertTrue(vm.item("paid").done)
        vm.close()
    }

    @Test fun `a task is skipped after the done tap and a skipped task is open again`() = runTest(dispatcher) {
        serve(INVOICE, INVOICE.copy(id = "dropped", status = "wontDo"))
        val vm = loaded()
        act(vm, CalendarAction.Gesture.ToggleDone("invoice"))
        act(vm, CalendarAction.Gesture.SkipTask("invoice"))
        act(vm, CalendarAction.Gesture.ToggleDone("dropped"))
        act(vm, CalendarAction.Gesture.SkipTask("meeting"))
        assertEquals(
            listOf("done invoice true", "skip invoice", "done dropped false"),
            repository.calls.filter { it.startsWith("done") || it.startsWith("skip") },
        )
        assertTrue(vm.item("dropped").skipped)
        assertFalse(vm.item("dropped").done)
        vm.close()
    }

    @Test fun `an item dropped on a day of the month view moves there and keeps its time`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.MoveToDay("meeting", "2026-10-21"))
        assertEquals(schedule("10:00", "11:30", DAY_ZERO.plusDays(5)), repository.lastSchedule)
        act(vm, CalendarAction.Gesture.MoveToDay("meeting", "2026-10-16"))
        act(vm, CalendarAction.Gesture.MoveToDay("holiday", "2026-10-21"))
        act(vm, CalendarAction.Gesture.MoveToDay("meeting", "never"))
        assertEquals(1, repository.calls.count { it.startsWith("reschedule") })
        vm.close()
    }

    @Test fun `cut and paste move an item to the place that is held`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Edit.Cut("meeting"))
        assertEquals(CalendarClipboard(CalendarClipboardMode.CUT, "Title meeting"), vm.state.value.clipboard)
        act(vm, CalendarAction.Edit.Paste("2026-10-17", 9 * 60, false))
        assertEquals(schedule("09:00", "10:30", DAY_ZERO.plusDays(1)), repository.lastSchedule)
        assertTrue("reschedule meeting" in repository.calls)
        assertNull(vm.state.value.clipboard)
        act(vm, CalendarAction.Edit.Paste("2026-10-17", 9 * 60, false))
        assertEquals(1, repository.calls.count { it.startsWith("reschedule") })
        vm.close()
    }

    @Test fun `a cut item changed elsewhere is pasted as the window shows it now`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Edit.Cut("meeting"))
        serve(MEETING.copy(version = "v-changed", place = "Jinde"))
        act(vm, CalendarAction.Navigation.Refresh)
        act(vm, CalendarAction.Edit.Paste("2026-10-17", 9 * 60, false))
        assertEquals("v-changed", repository.lastRescheduled?.version)
        vm.close()
    }

    @Test fun `a move refused for a stale version is made again on the item as the window reads it now`() =
        runTest(dispatcher) {
            serve(MEETING)
            val vm = loaded()
            act(vm, CalendarAction.Edit.Cut("meeting"))
            serve(MEETING.copy(version = "v-changed"))
            repository.writeResults += RepositoryResult.Failure(FailureKind.REJECTED)
            act(vm, CalendarAction.Edit.Paste("2026-10-17", 9 * 60, false))
            assertEquals(2, repository.calls.count { it == "reschedule meeting" })
            assertEquals("v-changed", repository.lastRescheduled?.version)
            assertNull(vm.state.value.problemFailure)
            vm.close()
        }

    @Test fun `a move refused for an item that is gone when the window is read again is not made again`() =
        runTest(dispatcher) {
            serve(MEETING)
            val vm = loaded()
            act(vm, CalendarAction.Edit.Cut("meeting"))
            serve()
            repository.writeResults += RepositoryResult.Failure(FailureKind.REJECTED)
            act(vm, CalendarAction.Edit.Paste("2026-10-17", 9 * 60, false))
            assertEquals(1, repository.calls.count { it == "reschedule meeting" })
            assertTrue(vm.state.value.problem)
            assertEquals(FailureKind.REJECTED, vm.state.value.problemFailure)
            vm.close()
        }

    @Test fun `copy and paste duplicate an item and the clipboard stays`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Edit.Copy("meeting"))
        act(vm, CalendarAction.Edit.Paste("2026-10-18", 13 * 60, false))
        act(vm, CalendarAction.Edit.Paste("2026-10-19", 0, true))
        assertEquals(2, repository.calls.count { it == "duplicate meeting" })
        assertEquals(schedule(null, null, DAY_ZERO.plusDays(3)), repository.lastSchedule)
        assertEquals(CalendarClipboardMode.COPIED, vm.state.value.clipboard?.mode)
        vm.close()
    }

    @Test fun `pasting an all day item at a time gives it a default length`() = runTest(dispatcher) {
        serve(TRIP)
        val vm = loaded()
        act(vm, CalendarAction.Edit.Copy("trip"))
        act(vm, CalendarAction.Edit.Paste("2026-10-20", 8 * 60, false))
        assertEquals(schedule("08:00", "09:00", DAY_ZERO.plusDays(4)), repository.lastSchedule)
        act(vm, CalendarAction.Edit.Paste("2026-10-21", 0, true))
        assertEquals(DAY_ZERO.plusDays(5), repository.lastSchedule?.date)
        vm.close()
    }

    @Test fun `pasting with an empty clipboard or a bad day does nothing`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Edit.Paste("2026-10-17", 9 * 60, false))
        act(vm, CalendarAction.Edit.Copy("meeting"))
        act(vm, CalendarAction.Edit.Paste("never", 9 * 60, false))
        act(vm, CalendarAction.Edit.Copy("holiday"))
        assertEquals(listOf("window"), repository.calls)
        vm.close()
    }

    @Test fun `duplicate copies the item onto the same slot`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Edit.Duplicate("meeting"))
        assertTrue("duplicate meeting" in repository.calls)
        assertEquals(MEETING.schedule, repository.lastSchedule)
        vm.close()
    }

    @Test fun `delete closes the menu and removes the item at once`() = runTest(dispatcher) {
        serve(MEETING)
        val vm = loaded()
        act(vm, CalendarAction.Gesture.Select("meeting"))
        act(vm, CalendarAction.Edit.Delete("meeting"))
        assertNull(vm.state.value.selectedItemId)
        assertTrue("delete meeting" in repository.calls)
        vm.close()
    }

    @Test fun `a holiday cannot be deleted and an unknown item changes nothing`() = runTest(dispatcher) {
        serve(HOLIDAY)
        val vm = loaded()
        act(vm, CalendarAction.Edit.Delete("holiday"))
        act(vm, CalendarAction.Edit.Delete("nothing"))
        assertEquals(listOf("window"), repository.calls)
        vm.close()
    }
}
