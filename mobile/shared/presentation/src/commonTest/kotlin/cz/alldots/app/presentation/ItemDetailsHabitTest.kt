package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The habit switch of the Podrobnosti sheet of a task. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsHabitTest : MainDispatcherTest() {
    private val fake = FakeWork()

    private val invoice = aTask("t1", from = "14:00", project = WORK_PROJECT).copy(
        title = "Odeslat fakturu",
        schedule = Schedule(WORK_TODAY, "14:00", "15:30"),
        repeat = TaskRepeat.DAILY,
    )
    private val meeting = invoice.copy(kind = ItemKind.EVENT, id = "e1", status = TaskStatus.NOT_DONE)

    private fun task(item: WorkItem = invoice) {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
    }

    private fun sheet(kind: ItemKind = ItemKind.TASK, id: String = "t1") = fake.factory().itemDetailsViewModel(kind, id)

    private val series = SeriesPlace("series-1", WORK_TODAY)

    @Test fun `a repeating task shows whether its series is a habit`() = runTest(dispatcher) {
        fake.trackedSeries += "series-1"
        task(invoice.copy(series = series))
        val vm = sheet()
        runCurrent()
        assertTrue(vm.state.value.canTrackHabit)
        assertTrue(vm.state.value.habit)
        vm.close()
    }

    @Test fun `an event cannot be a habit and a task that never repeated is none`() = runTest(dispatcher) {
        task(meeting)
        val event = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        assertFalse(event.state.value.canTrackHabit)
        assertFalse(event.state.value.habit)
        event.close()

        task(invoice.copy(series = null, repeat = TaskRepeat.NONE))
        val plain = sheet()
        runCurrent()
        assertTrue(plain.state.value.canTrackHabit)
        assertFalse(plain.state.value.habit)
        plain.close()
    }

    @Test fun `while Habits is off the sheet offers no habit switch and reads no habit`() = runTest(dispatcher) {
        fake.enabledAppModules.value = emptySet()
        fake.trackedSeries += "series-1"
        task(invoice.copy(series = series))
        val vm = sheet()
        runCurrent()
        assertFalse(vm.state.value.canTrackHabit)
        assertFalse(vm.state.value.habit)
        vm.onAction(ItemDetailsAction.SetHabit(true))
        runCurrent()
        assertEquals(emptyList(), fake.habitChanges)

        fake.enabledAppModules.value = setOf(AppModuleKey.HABITS)
        runCurrent()
        assertTrue(vm.state.value.canTrackHabit)
        assertTrue(vm.state.value.habit)
        vm.close()
    }

    @Test fun `a viewer's switch tracks a repeating task and leaves one that does not repeat`() = runTest(dispatcher) {
        listOf(series to listOf("series-1" to true), null to emptyList()).forEach { (of, tracked) ->
            fake.habitChanges.clear()
            fake.updates.clear()
            val repeat = if (of == null) TaskRepeat.NONE else TaskRepeat.DAILY
            task(invoice.copy(series = of, repeat = repeat).inSpace())
            val vm = fake.factory(accessAs(SpaceRole.VIEWER), directoryOf()).itemDetailsViewModel(ItemKind.TASK, "t1")
            runCurrent()

            vm.onAction(ItemDetailsAction.SetHabit(true))
            runCurrent()

            assertEquals(tracked, fake.habitChanges.toList(), "$of")
            assertEquals(of != null, vm.state.value.habit, "$of")
            vm.onAction(ItemDetailsAction.SetHabit(false))
            runCurrent()
            assertEquals(tracked + tracked.map { it.first to false }, fake.habitChanges.toList(), "$of")
            assertTrue(fake.updates.isEmpty(), "$of")
            vm.close()
        }
    }

    @Test fun `the switch tracks and untracks the series of a repeating task`() = runTest(dispatcher) {
        task(invoice.copy(series = series))
        val vm = sheet()
        runCurrent()
        vm.onAction(ItemDetailsAction.SetHabit(true))
        assertTrue(vm.state.value.habit)
        assertTrue(vm.state.value.habitSaving)
        runCurrent()
        assertFalse(vm.state.value.habitSaving)
        vm.onAction(ItemDetailsAction.SetHabit(false))
        runCurrent()
        assertFalse(vm.state.value.habit)
        assertEquals(listOf("series-1" to true, "series-1" to false), fake.habitChanges)
        vm.close()
    }

    @Test fun `a refused switch goes back and tells why`() = runTest(dispatcher) {
        task(invoice.copy(series = series))
        fake.onSetTracked = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        val vm = sheet()
        runCurrent()
        vm.onAction(ItemDetailsAction.SetHabit(true))
        runCurrent()
        assertFalse(vm.state.value.habit)
        assertFalse(vm.state.value.habitSaving)
        assertEquals(Failed(FailureKind.UNAVAILABLE), vm.state.value.notice)
        vm.close()
    }

    @Test fun `turning the switch on for a task that does not repeat makes it repeat daily and then tracks it`() =
        runTest(dispatcher) {
            val plain = invoice.copy(series = null, repeat = TaskRepeat.NONE)
            task(plain)
            fake.onUpdate = { item, change ->
                assertEquals(ItemChange.Repeat(TaskRepeat.DAILY), change)
                RepositoryResult.Content(item.copy(repeat = TaskRepeat.DAILY, series = series, version = "v2"))
            }
            val vm = sheet()
            runCurrent()
            vm.onAction(ItemDetailsAction.SetHabit(true))
            runCurrent()
            assertEquals(listOf("series-1" to true), fake.habitChanges)
            assertTrue(vm.state.value.habit)
            assertEquals(TaskRepeat.DAILY, vm.state.value.repeat)
            vm.close()
        }

    @Test fun `a repeat that is refused leaves the task without a habit`() = runTest(dispatcher) {
        task(invoice.copy(series = null, repeat = TaskRepeat.NONE))
        fake.onUpdate = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }
        val vm = sheet()
        runCurrent()
        vm.onAction(ItemDetailsAction.SetHabit(true))
        runCurrent()
        assertFalse(vm.state.value.habit)
        assertFalse(vm.state.value.habitSaving)
        assertEquals(emptyList(), fake.habitChanges)
        vm.close()
    }

    @Test fun `the sheet is saving until the habit is`() = runTest(dispatcher) {
        task(invoice.copy(series = series))
        val vm = sheet()
        runCurrent()
        vm.onAction(ItemDetailsAction.SetHabit(true))
        assertTrue(vm.state.value.saving)
        runCurrent()
        assertFalse(vm.state.value.saving)
        vm.close()
    }
}
