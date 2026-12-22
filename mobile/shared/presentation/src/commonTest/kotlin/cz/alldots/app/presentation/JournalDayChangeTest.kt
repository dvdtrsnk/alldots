package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarDay
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

private val NEXT_DAY = TODAY.plusDays(1)

@OptIn(ExperimentalCoroutinesApi::class)
class JournalDayChangeTest : MainDispatcherTest() {
    private var serverToday: CalendarDay = TODAY
    private val repository = FakeJournalRepository().apply {
        onPeriod = { content(periodPage(it, markdown = "PAGE ${it.key}").copy(today = serverToday)) }
    }

    private fun TestScope.loaded(
        day: String = "2026-10-16",
        changes: Flow<Unit> = emptyFlow(),
    ): JournalViewModel =
        JournalViewModelFactory(repository, UnusedInboxCaptures, UnusedInboxItems, FakeAttachmentFiles(), changes)
            .journalViewModel(day)
            .also { runCurrent() }

    private fun TestScope.act(vm: JournalViewModel, action: JournalAction) {
        vm.onAction(action)
        runCurrent()
    }

    private fun reads(key: String) = repository.periodCalls.count { it.key == key }

    @Test fun `a later answer naming a new today selects it whatever period was selected`() = runTest(dispatcher) {
        val vm = loaded()
        act(vm, JournalAction.Select(JournalPeriodKind.MONTH, "2026-09-01"))
        val readsBefore = reads("2026-10-17")
        serverToday = NEXT_DAY
        act(vm, JournalAction.Retry)
        val state = vm.state.value
        assertEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-17"), state.selection)
        assertEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-17"), state.shown)
        assertEquals("2026-10-17", state.today)
        assertEquals(JournalPhase.CONTENT, state.phase)
        // The new today is read for itself, whatever was read of it the day before.
        assertEquals(readsBefore + 1, reads("2026-10-17"))
        vm.close()
    }

    @Test fun `a read behind a kept answer naming a new today selects it too`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val vm = loaded(changes = changes)
        act(vm, JournalAction.Select(JournalPeriodKind.MONTH, "2026-09-01"))
        serverToday = NEXT_DAY
        changes.emit(Unit)
        runCurrent()
        assertEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-17"), vm.state.value.selection)
        assertEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-17"), vm.state.value.shown)
        assertEquals("2026-10-17", vm.state.value.today)
        vm.close()
    }

    @Test fun `a read behind a kept answer names today when the new day is selected already`() = runTest(dispatcher) {
        val changes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val vm = loaded(changes = changes)
        act(vm, JournalAction.Select(JournalPeriodKind.DAY, "2026-10-17"))
        serverToday = NEXT_DAY
        changes.emit(Unit)
        runCurrent()
        assertEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-17"), vm.state.value.selection)
        assertEquals("2026-10-17", vm.state.value.today)
        vm.close()
    }

    @Test fun `a new today drops the periods kept for the day before`() = runTest(dispatcher) {
        val vm = loaded()
        // 2026-10-15 is kept beside the selected day; it is no neighbour of the new today.
        assertEquals(1, reads("2026-10-15"))
        serverToday = NEXT_DAY
        act(vm, JournalAction.Retry)
        vm.onAction(JournalAction.Select(JournalPeriodKind.DAY, "2026-10-15"))
        // A kept period would show at once; a dropped one is read first.
        assertNotEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-15"), vm.state.value.shown)
        runCurrent()
        assertEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-15"), vm.state.value.shown)
        assertEquals(2, reads("2026-10-15"))
        vm.close()
    }

    @Test fun `an answer kept from the day before shows its period and leaves today`() = runTest(dispatcher) {
        serverToday = NEXT_DAY
        val vm = loaded("2026-10-17")
        serverToday = TODAY
        act(vm, JournalAction.Select(JournalPeriodKind.DAY, "2026-10-10"))
        val state = vm.state.value
        assertEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-10"), state.selection)
        assertEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-10"), state.shown)
        assertEquals("2026-10-17", state.today)
        vm.close()
    }

    @Test fun `a later answer naming the same today keeps the selection`() = runTest(dispatcher) {
        val vm = loaded()
        act(vm, JournalAction.Select(JournalPeriodKind.DAY, "2026-10-14"))
        act(vm, JournalAction.Retry)
        assertEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-14"), vm.state.value.selection)
        vm.close()
    }

    @Test fun `the first answer naming another today than the host's day keeps the host's day selected`() =
        runTest(dispatcher) {
            val vm = loaded("2026-10-10")
            assertEquals(JournalSelection(JournalPeriodKind.DAY, "2026-10-10"), vm.state.value.selection)
            assertEquals("2026-10-16", vm.state.value.today)
            vm.close()
        }
}
