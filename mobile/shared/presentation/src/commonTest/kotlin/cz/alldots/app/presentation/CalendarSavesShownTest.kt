package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun standup(day: Int, from: String = "09:00", to: String = "09:30") =
    entry(
        "series@2026-10-$day",
        schedule = schedule(from, to, DAY_ZERO.plusDays(day - DAY_ZERO.day)),
        readOnly = true,
        seriesId = "series",
    )

private val OTHER_SERIES = entry(
    "other@2026-10-17",
    schedule = schedule("09:00", "09:30", DAY_ZERO.plusDays(1)),
    readOnly = true,
    seriesId = "other",
)

/**
 * What the calendar shows between a save and the read of the window after it: a move is shown at its new place at
 * once, a read of the window is never started over by the changes reported while it runs, and the place of a new item
 * stays held until the read after its creation shows it.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CalendarSavesShownTest : MainDispatcherTest() {
    private val repository = FakeCalendarRepository()
    private val dataChanges = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    private fun serve(vararg entries: CalendarEntry) {
        repository.onWindow = { _, _ -> RepositoryResult.Content(window(entries.toList())) }
    }

    private fun TestScope.loaded(): CalendarViewModel =
        CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            dataChanges,
        ).calendarViewModel("2026-10-16").also { runCurrent() }

    private fun CalendarViewModel.start(id: String): Int? = item(id).startMinutes

    private fun CalendarViewModel.titles(): Set<String> = state.value.days.flatMap { it.items }.map { it.id }.toSet()

    /** Drags the occurrence of the 16th to 08:00 and answers the question for [scope]; the write waits. */
    private fun TestScope.moveStandup(vm: CalendarViewModel, scope: CalendarChangeScope) {
        act(vm, CalendarAction.Gesture.DragMove("series@2026-10-16", "2026-10-16", 8 * 60, false, null))
        act(vm, CalendarAction.Gesture.EndDrag(true))
        act(vm, CalendarAction.Gesture.ApplyScope(scope))
    }

    @Test fun `a move of a repeating event is shown at once for the occurrences it is for`() = runTest(dispatcher) {
        val cases = mapOf(
            CalendarChangeScope.THIS_EVENT to mapOf(15 to 540, 16 to 480, 17 to 540, 18 to 540),
            CalendarChangeScope.FUTURE_EVENTS to mapOf(15 to 540, 16 to 480, 17 to 480, 18 to 480),
        )
        for ((scope, starts) in cases) {
            serve(standup(15), standup(16), standup(17), standup(18), OTHER_SERIES)
            val vm = loaded()
            repository.writeGate = CompletableDeferred()
            moveStandup(vm, scope)

            assertNull(vm.state.value.drag, "$scope: no preview and no trace of the old place")
            assertNull(vm.state.value.askingScope, "$scope")
            assertEquals(starts, (15..18).associateWith { vm.start("series@2026-10-$it") }, "$scope")
            assertEquals(510, vm.item("series@2026-10-16").endMinutes, "$scope: the length is kept")
            assertEquals(540, vm.start(OTHER_SERIES.id), "$scope: another series stays")
            assertEquals(1, vm.day("2026-10-16").items.count { it.id == "series@2026-10-16" }, "$scope")
            repository.writeGate?.complete(Unit)
            runCurrent()
            vm.close()
        }
    }

    @Test fun `a move stays shown over a read made before its write answered and the read after it shows the server`() =
        runTest(dispatcher) {
            serve(standup(16), standup(17))
            val vm = loaded()
            val gate = CompletableDeferred<Unit>()
            repository.writeGate = gate
            moveStandup(vm, CalendarChangeScope.FUTURE_EVENTS)

            // A change reported elsewhere is read while the write waits; the server does not hold the move yet.
            repository.changes.changed()
            runCurrent()
            assertEquals(480 to 480, vm.start("series@2026-10-16") to vm.start("series@2026-10-17"))

            serve(standup(16, "08:15", "08:45"), standup(17, "08:15", "08:45"))
            gate.complete(Unit)
            runCurrent()
            assertEquals(495 to 495, vm.start("series@2026-10-16") to vm.start("series@2026-10-17"))
            assertFalse(vm.state.value.busy)
            vm.close()
        }

    @Test fun `a move the server refuses goes back to its old place and says why`() = runTest(dispatcher) {
        serve(standup(16), standup(17))
        val vm = loaded()
        repository.writeResult = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        moveStandup(vm, CalendarChangeScope.FUTURE_EVENTS)
        assertEquals(540 to 540, vm.start("series@2026-10-16") to vm.start("series@2026-10-17"))
        assertTrue(vm.state.value.problem)
        assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure)
        assertNull(vm.state.value.drag)
        vm.close()
    }

    @Test fun `a delete from the menu takes its occurrences away at once and the read after it shows the server`() =
        runTest(dispatcher) {
            data class Case(val action: CalendarAction.Edit, val left: Set<Int>)
            val cases = listOf(
                Case(CalendarAction.Edit.Delete("series@2026-10-16"), left = setOf(15, 17, 18)),
                Case(CalendarAction.Edit.DeleteFollowing("series@2026-10-16"), left = setOf(15)),
                // The very first occurrence takes the whole series away.
                Case(CalendarAction.Edit.DeleteFollowing("series@2026-10-15"), left = emptySet()),
            )
            for (case in cases) {
                val all = (15..18).map { standup(it) }
                serve(*all.toTypedArray(), OTHER_SERIES)
                val vm = loaded()
                act(vm, CalendarAction.Gesture.Select(all[1].id))
                val gate = CompletableDeferred<Unit>()
                repository.writeGate = gate

                act(vm, case.action)

                val expected = case.left.map { "series@2026-10-$it" }.toSet() + OTHER_SERIES.id
                assertEquals(expected, vm.titles(), "${case.action}: gone before the server answers")
                assertNull(vm.state.value.selectedItemId, "${case.action}")
                assertFalse(vm.state.value.problem, "${case.action}")

                // A change reported elsewhere is read while the delete waits; the server still holds the occurrences.
                repository.changes.changed()
                runCurrent()
                assertEquals(expected, vm.titles(), "${case.action}: a read made before the write answered")

                serve(*all.filter { it.date.day in case.left }.toTypedArray(), OTHER_SERIES)
                gate.complete(Unit)
                runCurrent()
                assertEquals(expected, vm.titles(), "${case.action}: the read after the delete")
                assertFalse(vm.state.value.busy, "${case.action}")
                repository.writeGate = null
                vm.close()
            }
        }

    @Test fun `a delete the server refuses puts the occurrences back and says why`() = runTest(dispatcher) {
        for (action in listOf(
            CalendarAction.Edit.Delete("series@2026-10-16"),
            CalendarAction.Edit.DeleteFollowing("series@2026-10-16"),
        )) {
            serve(standup(15), standup(16), standup(17))
            val vm = loaded()
            repository.writeResult = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            act(vm, action)
            assertEquals(
                setOf("series@2026-10-15", "series@2026-10-16", "series@2026-10-17"),
                vm.titles(),
                "$action",
            )
            assertTrue(vm.state.value.problem, "$action")
            assertEquals(FailureKind.UNAVAILABLE, vm.state.value.problemFailure, "$action")
            repository.writeResult = RepositoryResult.Content(Unit)
            vm.close()
        }
    }

    @Test fun `changes reported while the window is read show that read instead of starting it over`() =
        runTest(dispatcher) {
            serve(entry("meeting"))
            val vm = loaded()
            repository.onWindow = { _, _ ->
                delay(1_000)
                RepositoryResult.Content(window(listOf(entry("meeting"), entry("synced"))))
            }
            // A save elsewhere that takes several requests reports a change every 400 ms for four seconds.
            launch {
                repeat(10) {
                    dataChanges.emit(Unit)
                    delay(400)
                }
            }
            advanceTimeBy(1_100)
            assertEquals(setOf("meeting", "synced"), vm.titles())
            advanceUntilIdle()
            assertEquals(setOf("meeting", "synced"), vm.titles())
            assertTrue(repository.calls.count { it == "window" } <= 6, "Every change is read, a read at a time")
            vm.close()
        }

    @Test fun `a new event saved in its sheet is drawn with its title at once and stays one item once read`() =
        runTest(dispatcher) {
            serve(entry("meeting"))
            val factory = CalendarViewModelFactory(
                repository,
                FakeCatalogRepository(),
                FakeInvitationRepository(),
                repository.changes,
                ScriptedInternetAccountRepository(),
                dataChanges,
            )
            val vm = factory.calendarViewModel("2026-10-16").also { runCurrent() }
            val read = CompletableDeferred<Unit>()
            repository.onWindow = { _, _ ->
                read.await()
                RepositoryResult.Content(window(listOf(entry("meeting"), entry("new1", schedule = lunch))))
            }
            val sheet = factory.newCalendarItemViewModel("2026-10-16")
            runCurrent()

            sheet.onAction(
                NewItemAction.Create(NewItemKind.EVENT, "Lunch", "2026-10-16", true, 12 * 60, true, 13 * 60, "", ""),
            )
            runCurrent()

            val drawn = vm.item("new1")
            assertEquals("Lunch" to (720 to 780), drawn.title to (drawn.startMinutes to drawn.endMinutes))
            read.complete(Unit)
            runCurrent()
            assertEquals(1, vm.day("2026-10-16").items.count { it.id == "new1" })
            assertEquals(drawn.key, vm.item("new1").key)
            sheet.close()
            vm.close()
        }

    @Test fun `a dropped repeating event is shown where it was dropped while the question is asked`() =
        runTest(dispatcher) {
            serve(standup(16), entry("review", schedule = schedule("09:00", "09:30")))
            val vm = loaded()
            act(vm, CalendarAction.Gesture.DragMove("series@2026-10-16", "2026-10-16", 8 * 60, false, null))
            act(vm, CalendarAction.Gesture.EndDrag(true))

            assertEquals("series@2026-10-16", vm.state.value.askingScope)
            assertNull(vm.state.value.drag, "No preview and no trace of the old place under the question")
            assertEquals(480, vm.start("series@2026-10-16"))
            assertEquals(1, vm.item("series@2026-10-16").columns, "Laid out at the drop, beside nothing")

            act(vm, CalendarAction.Gesture.CancelScope)
            assertNull(vm.state.value.askingScope)
            assertEquals(540, vm.start("series@2026-10-16"), "Cancel puts it back")
            assertTrue(repository.calls.none { it.startsWith("reschedule") })
            vm.close()
        }

    @Test fun `the answer keeps the dropped event where it is drawn and writes it`() = runTest(dispatcher) {
        for (scope in CalendarChangeScope.entries) {
            serve(standup(16))
            repository.calls.clear()
            val vm = loaded()
            repository.writeGate = CompletableDeferred()
            act(vm, CalendarAction.Gesture.DragMove("series@2026-10-16", "2026-10-16", 8 * 60, false, null))
            act(vm, CalendarAction.Gesture.EndDrag(true))
            val asked = vm.state.value.days

            act(vm, CalendarAction.Gesture.ApplyScope(scope))

            assertEquals(asked, vm.state.value.days, "$scope")
            assertEquals(1, repository.calls.count { it.startsWith("reschedule") }, "$scope")
            repository.writeGate?.complete(Unit)
            runCurrent()
            vm.close()
        }
    }

    @Test fun `an occurrence its move stores or moves into a new series keeps the key it was drawn under`() =
        runTest(dispatcher) {
            data class Case(val scope: CalendarChangeScope, val stored: CalendarEntry, val split: String?)
            val cases = listOf(
                Case(
                    CalendarChangeScope.THIS_EVENT,
                    entry("stored1", schedule = schedule("08:00", "08:30"), seriesId = "series"),
                    split = null,
                ),
                Case(
                    CalendarChangeScope.FUTURE_EVENTS,
                    entry(
                        "series2@2026-10-16",
                        schedule = schedule("08:00", "08:30"),
                        readOnly = true,
                        seriesId = "series2",
                    ),
                    split = "series2",
                ),
            )
            for (case in cases) {
                serve(standup(16))
                val vm = loaded()
                val before = vm.item("series@2026-10-16").key
                repository.splitSeriesId = case.split
                serve(case.stored)
                moveStandup(vm, case.scope)
                runCurrent()

                assertEquals(setOf(case.stored.id), vm.titles(), "${case.scope}")
                assertEquals(before, vm.item(case.stored.id).key, "${case.scope}")
                vm.close()
            }
        }
}

private val lunch = schedule("12:00", "13:00")
