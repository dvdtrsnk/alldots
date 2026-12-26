package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private val PLAN = entry("plan", schedule = schedule("10:00", "11:30"))
private val STANDUP =
    entry("series@2026-10-16", schedule = schedule("09:00", "09:30"), readOnly = true, seriesId = "series")

/** Where a move of the calendar says its person moved the item from, when the window reads it elsewhere by its turn. */
@OptIn(ExperimentalCoroutinesApi::class)
class CalendarMovedFromTest : MainDispatcherTest() {
    private val repository = FakeCalendarRepository()

    private fun serve(entry: CalendarEntry) {
        repository.onWindow = { _, _ -> RepositoryResult.Content(window(listOf(entry))) }
    }

    private fun TestScope.loaded(): CalendarViewModel = CalendarViewModelFactory(
        repository,
        FakeCatalogRepository(),
        FakeInvitationRepository(),
        repository.changes,
        ScriptedInternetAccountRepository(),
    ).calendarViewModel("2026-10-16").also { runCurrent() }

    private fun drag(id: String, start: Int) = listOf(
        CalendarAction.Gesture.DragMove(id, "2026-10-16", start, false, null),
        CalendarAction.Gesture.EndDrag(true),
    )

    /** Every way an item is moved in the calendar, by its name. */
    private val moves = listOf(
        "drag" to (PLAN to drag(PLAN.id, 15 * 60)),
        "to a day" to (PLAN to listOf(CalendarAction.Gesture.MoveToDay(PLAN.id, "2026-10-17"))),
        "cut and paste" to (
            PLAN to listOf(
                CalendarAction.Edit.Cut(PLAN.id),
                CalendarAction.Edit.Paste("2026-10-17", 9 * 60, false),
            )
            ),
        "one occurrence" to (
            STANDUP to drag(STANDUP.id, 8 * 60) + CalendarAction.Gesture.ApplyScope(CalendarChangeScope.THIS_EVENT)
            ),
        "the later occurrences" to (
            STANDUP to drag(STANDUP.id, 8 * 60) + CalendarAction.Gesture.ApplyScope(CalendarChangeScope.FUTURE_EVENTS)
            ),
    )

    @Test fun `a move of an item that is still where it was names nothing`() = runTest(dispatcher) {
        for ((name, move) in moves) {
            val (item, actions) = move
            serve(item)
            val vm = loaded()
            repository.calls.clear()
            actions.forEach { act(vm, it) }
            assertEquals(1, repository.calls.count { it.startsWith("reschedule") }, name)
            assertEquals(null, repository.lastOver, name)
            vm.close()
        }
    }

    @Test fun `a move made again after another member's names where the person moved the item from`() =
        runTest(dispatcher) {
            for ((name, move) in moves) {
                val (item, actions) = move
                serve(item)
                val vm = loaded()
                repository.calls.clear()
                repository.writeResults += RepositoryResult.Failure(FailureKind.REJECTED)
                val gate = CompletableDeferred<Unit>()
                repository.writeGate = gate
                actions.forEach { act(vm, it) }
                serve(item.copy(timeFrom = schedule("18:00", null).timeFrom, timeTo = null, version = "v-eva"))
                gate.complete(Unit)
                runCurrent()

                assertEquals(2, repository.calls.count { it.startsWith("reschedule") }, name)
                assertEquals("v-eva", repository.lastRescheduled?.version, name)
                assertEquals(item.schedule, repository.lastOver, name)
                vm.close()
            }
        }

    @Test fun `a second move behind the first names the place the first one drew`() = runTest(dispatcher) {
        val first = schedule("15:00", "16:30")
        for ((read, over) in listOf(first to null, schedule("18:00", "19:30") to first)) {
            serve(PLAN)
            val vm = loaded()
            val gate = CompletableDeferred<Unit>()
            repository.writeGate = gate
            drag(PLAN.id, 15 * 60).forEach { act(vm, it) }
            drag(PLAN.id, 17 * 60).forEach { act(vm, it) }
            serve(entry(PLAN.id, schedule = read))
            gate.complete(Unit)
            runCurrent()

            assertEquals(schedule("17:00", "18:30"), repository.lastSchedule)
            assertEquals(over, repository.lastOver, "$read")
            vm.close()
        }
    }

    @Test fun `a move behind one that was not made names the place before both`() = runTest(dispatcher) {
        for ((item, scope) in listOf(PLAN to null, STANDUP to CalendarChangeScope.FUTURE_EVENTS)) {
            for (elsewhere in listOf(false, true)) {
                serve(item)
                val vm = loaded()
                // The first move is refused, and once more after the window was read again.
                repeat(2) { repository.writeResults += RepositoryResult.Failure(FailureKind.REJECTED) }
                val gate = CompletableDeferred<Unit>()
                repository.writeGate = gate
                for (hour in listOf(15, 17)) {
                    drag(item.id, hour * 60).forEach { act(vm, it) }
                    scope?.let { act(vm, CalendarAction.Gesture.ApplyScope(it)) }
                }
                if (elsewhere) {
                    val eva = schedule("20:00", null)
                    serve(item.copy(timeFrom = eva.timeFrom, timeTo = null, version = "v-eva"))
                }
                gate.complete(Unit)
                runCurrent()

                assertEquals(17 * 60, repository.lastSchedule?.timeFrom?.minutes)
                assertEquals(item.schedule.takeIf { elsewhere }, repository.lastOver, "${item.id} $elsewhere")
                vm.close()
            }
        }
    }
}
