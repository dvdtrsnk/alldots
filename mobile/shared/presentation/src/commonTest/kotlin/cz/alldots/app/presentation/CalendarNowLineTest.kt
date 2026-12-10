package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarWindow
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Instant
import kotlin.test.Test
import kotlin.test.assertEquals

/** 13:30 in Prague on the server's today (summer time, two hours ahead of UTC). */
private val HALF_PAST_ONE = Instant.parse("2026-10-16T11:30:00Z")

/** Five minutes after midnight in Prague on the day after the server's today. */
private val NEXT_MIDNIGHT = Instant.parse("2026-10-16T22:05:00Z")

/** 23:00 in Prague on the day before the server's today. */
private val DAY_BEFORE = Instant.parse("2026-10-15T21:00:00Z")

private val MEETING = entry("meeting", schedule = schedule("10:00", "11:30"))

/** The line of the present time follows the device's clock while the calendar stays open. */
@OptIn(ExperimentalCoroutinesApi::class)
class CalendarNowLineTest : MainDispatcherTest() {
    private val clock = MutableSharedFlow<Instant>()
    private var serverToday: CalendarDay = DAY_ZERO
    private var zone = "Europe/Prague"
    private val repository = FakeCalendarRepository().apply {
        onWindow = { _, _ -> RepositoryResult.Content(served()) }
    }

    private fun served(): CalendarWindow {
        val window = window(listOf(MEETING))
        return window.copy(timeline = window.timeline.copy(today = serverToday, timezone = zone))
    }

    private fun TestScope.loaded(): CalendarViewModel =
        CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            clock = clock,
        ).calendarViewModel("2026-10-16").also { runCurrent() }

    private fun TestScope.tick(at: Instant) {
        launch { clock.emit(at) }
        runCurrent()
    }

    private fun reads() = repository.calls.count { it == "window" }

    @Test fun `a minute of the device's clock on today moves the time to it in the server's zone`() =
        runTest(dispatcher) {
            val vm = loaded()
            assertEquals(13 * 60 + 24, vm.state.value.nowMinutes)
            tick(HALF_PAST_ONE)
            assertEquals(13 * 60 + 30, vm.state.value.nowMinutes)
            tick(Instant.parse("2026-10-16T11:31:59Z"))
            assertEquals(13 * 60 + 31, vm.state.value.nowMinutes)
            assertEquals("2026-10-16", vm.state.value.today)
            assertEquals(1, reads())
            vm.close()
        }

    @Test fun `the clock passing midnight reads the window again and shows the new today`() = runTest(dispatcher) {
        val vm = loaded()
        serverToday = DAY_ZERO.plusDays(1)
        tick(NEXT_MIDNIGHT)
        assertEquals(2, reads())
        assertEquals("2026-10-17", vm.state.value.today)
        assertEquals("2026-10-17", vm.state.value.selectedDay)
        tick(Instant.parse("2026-10-16T22:06:00Z"))
        assertEquals(6, vm.state.value.nowMinutes)
        assertEquals(2, reads())
        vm.close()
    }

    @Test fun `a new day while an item is dragged waits for the drag to end`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(CalendarAction.Gesture.DragMove("meeting", "2026-10-16", 14 * 60, false, null))
        runCurrent()
        tick(NEXT_MIDNIGHT)
        assertEquals(1, reads())
        assertEquals(13 * 60 + 24, vm.state.value.nowMinutes)
        vm.onAction(CalendarAction.Gesture.EndDrag(false))
        runCurrent()
        val before = reads()
        tick(Instant.parse("2026-10-16T22:06:00Z"))
        assertEquals(before + 1, reads())
        vm.close()
    }

    @Test fun `a new day while the window is being read reads it once more after that read`() = runTest(dispatcher) {
        val vm = loaded()
        val gate = CompletableDeferred<Unit>()
        repository.onWindow = { _, _ ->
            gate.await()
            RepositoryResult.Content(served())
        }
        tick(NEXT_MIDNIGHT)
        tick(Instant.parse("2026-10-16T22:06:00Z"))
        tick(Instant.parse("2026-10-16T22:07:00Z"))
        assertEquals(2, reads())
        serverToday = DAY_ZERO.plusDays(1)
        gate.complete(Unit)
        runCurrent()
        assertEquals(3, reads())
        assertEquals("2026-10-17", vm.state.value.today)
        vm.close()
    }

    @Test fun `a device clock still on the day before keeps the server's time`() = runTest(dispatcher) {
        val vm = loaded()
        tick(DAY_BEFORE)
        assertEquals(13 * 60 + 24, vm.state.value.nowMinutes)
        assertEquals(1, reads())
        vm.close()
    }

    @Test fun `the clock moves nothing before the server first answered`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        repository.onWindow = { _, _ ->
            gate.await()
            RepositoryResult.Content(served())
        }
        val vm = loaded()
        tick(HALF_PAST_ONE)
        tick(NEXT_MIDNIGHT)
        assertEquals(0, vm.state.value.nowMinutes)
        assertEquals(1, reads())
        gate.complete(Unit)
        runCurrent()
        assertEquals(13 * 60 + 24, vm.state.value.nowMinutes)
        vm.close()
    }

    @Test fun `a zone this device does not know keeps the server's time`() = runTest(dispatcher) {
        zone = "Nowhere/Never"
        val vm = loaded()
        tick(HALF_PAST_ONE)
        tick(NEXT_MIDNIGHT)
        assertEquals(13 * 60 + 24, vm.state.value.nowMinutes)
        assertEquals(1, reads())
        vm.close()
    }

    @Test fun `the device's clock answers at once and then each time the minute turns`() = runTest {
        val start = Instant.parse("2026-10-16T11:30:40Z")
        val moments = mutableListOf<Instant>()
        backgroundScope.launch {
            deviceMinutes { Instant.fromEpochMilliseconds(start.toEpochMilliseconds() + testScheduler.currentTime) }
                .collect { moments += it }
        }
        runCurrent()
        assertEquals(listOf(start), moments)
        advanceTimeBy(19_999)
        runCurrent()
        assertEquals(1, moments.size)
        advanceTimeBy(1)
        runCurrent()
        assertEquals(Instant.parse("2026-10-16T11:31:00Z"), moments.last())
        advanceTimeBy(60_000)
        runCurrent()
        assertEquals(
            listOf(start, Instant.parse("2026-10-16T11:31:00Z"), Instant.parse("2026-10-16T11:32:00Z")),
            moments,
        )
    }
}
