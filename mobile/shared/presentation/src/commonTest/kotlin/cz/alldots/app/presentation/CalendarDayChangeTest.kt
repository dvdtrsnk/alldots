package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private val NEXT_DAY = DAY_ZERO.plusDays(1)

@OptIn(ExperimentalCoroutinesApi::class)
class CalendarDayChangeTest : MainDispatcherTest() {
    private var serverToday: CalendarDay = DAY_ZERO
    private val repository = FakeCalendarRepository().apply {
        onWindow = { _, _ ->
            val window = window(emptyList())
            RepositoryResult.Content(window.copy(timeline = window.timeline.copy(today = serverToday)))
        }
    }

    private fun TestScope.loaded(day: String = "2026-10-16"): CalendarViewModel =
        CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
        ).calendarViewModel(day).also { runCurrent() }

    private fun TestScope.act(vm: CalendarViewModel, action: CalendarAction) {
        vm.onAction(action)
        runCurrent()
    }

    @Test fun `a later answer naming a new today shows it in the day view whatever day was shown`() =
        runTest(dispatcher) {
            val vm = loaded()
            act(vm, CalendarAction.Navigation.Show(CalendarZoom.DAY, "2026-10-14"))
            serverToday = NEXT_DAY
            act(vm, CalendarAction.Navigation.Refresh)
            assertEquals(CalendarZoom.DAY, vm.state.value.zoom)
            assertEquals("2026-10-17", vm.state.value.selectedDay)
            assertEquals("2026-10-17", vm.state.value.today)
            vm.close()
        }

    @Test fun `a new today leaves a month or a year where it is`() = runTest(dispatcher) {
        for (zoom in listOf(CalendarZoom.MONTH, CalendarZoom.YEAR)) {
            serverToday = DAY_ZERO
            val vm = loaded()
            act(vm, CalendarAction.Navigation.Show(zoom, "2026-09-14"))
            serverToday = NEXT_DAY
            act(vm, CalendarAction.Navigation.Refresh)
            assertEquals(zoom, vm.state.value.zoom, "$zoom")
            assertEquals("2026-09-14", vm.state.value.selectedDay, "$zoom")
            assertEquals("2026-10-17", vm.state.value.today, "$zoom")
            vm.close()
        }
    }

    @Test fun `a later answer naming the same today keeps the day shown`() = runTest(dispatcher) {
        val vm = loaded()
        act(vm, CalendarAction.Navigation.Show(CalendarZoom.DAY, "2026-10-14"))
        act(vm, CalendarAction.Navigation.Refresh)
        assertEquals("2026-10-14", vm.state.value.selectedDay)
        vm.close()
    }

    @Test fun `the first answer naming another today than the host's day keeps the host's day shown`() =
        runTest(dispatcher) {
            val vm = loaded("2026-10-10")
            assertEquals("2026-10-10", vm.state.value.selectedDay)
            assertEquals("2026-10-16", vm.state.value.today)
            vm.close()
        }
}
