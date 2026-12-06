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

    @Test fun `a new item saved in its sheet keeps its place held until the read after it shows it`() =
        runTest(dispatcher) {
            serve(entry("meeting"))
            val vm = loaded()
            act(vm, CalendarAction.Open.NewItemClosed)
            assertFalse(vm.state.value.awaitsWrite, "A sheet closed without a write holds nothing")

            repository.onWindow = { _, _ ->
                delay(500)
                RepositoryResult.Content(window(listOf(entry("meeting"), entry("new1"))))
            }
            repository.changes.changed()
            runCurrent()
            act(vm, CalendarAction.Open.NewItemClosed)
            assertTrue(vm.state.value.awaitsWrite)
            assertFalse("new1" in vm.titles())

            advanceTimeBy(600)
            assertFalse(vm.state.value.awaitsWrite)
            assertTrue("new1" in vm.titles())
            vm.close()
        }
}
