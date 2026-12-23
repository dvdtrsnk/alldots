package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The Podrobnosti sheet of an event in a series: whom a change is for, and the series' rule and end. */
@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsSeriesTest : MainDispatcherTest() {
    private val fake = FakeWork()

    private val invoice = aTask("t1").copy(title = "Odeslat fakturu", schedule = Schedule(WORK_TODAY, "14:00", "15:30"))
    private val meeting = invoice.copy(
        kind = ItemKind.EVENT,
        id = "e1",
        place = "Kancelář",
        company = EntityRef("c1", "Novák Web"),
    )

    private fun task(item: WorkItem) {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
    }

    private fun sheet(kind: ItemKind, id: String) = fake.factory().itemDetailsViewModel(kind, id)

    @Test fun `a change of an occurrence of a repeating event waits for the answer whom it is for`() =
        runTest(dispatcher) {
            val occurrence = meeting.copy(id = "s1@$WORK_TODAY", series = SeriesPlace("s1", WORK_TODAY))
            val moved = Schedule(WORK_TODAY, "15:00", "16:30")
            data class Case(val action: ItemDetailsAction, val change: ItemChange)
            val cases = listOf(
                Case(ItemDetailsAction.SetTitle("Porada"), ItemChange.Title("Porada")),
                Case(ItemDetailsAction.SetPlace("Praha"), ItemChange.Place("Praha")),
                Case(ItemDetailsAction.SetTimeFrom("15:00"), ItemChange.Reschedule(moved)),
            )
            for (case in cases) {
                for (scope in CalendarChangeScope.entries) {
                    fake.updates.clear()
                    fake.updatesFollowing.clear()
                    task(occurrence)
                    val vm = sheet(ItemKind.EVENT, occurrence.id)
                    runCurrent()

                    vm.onAction(case.action)
                    runCurrent()
                    assertTrue(vm.state.value.askingScope, "${case.change}")
                    assertTrue(fake.updates.isEmpty() && fake.updatesFollowing.isEmpty(), "Nothing is written yet")

                    vm.onAction(ItemDetailsAction.ApplyScope(scope))
                    runCurrent()
                    assertFalse(vm.state.value.askingScope)
                    val expected = listOf(occurrence.id to case.change)
                    when (scope) {
                        CalendarChangeScope.THIS_EVENT -> {
                            assertEquals(expected, fake.updates.map { it.first.id to it.second }, "$scope")
                            assertTrue(fake.updatesFollowing.isEmpty())
                        }
                        CalendarChangeScope.FUTURE_EVENTS -> {
                            // A split is measured from the occurrence as it was before the change.
                            assertEquals(occurrence to case.change, fake.updatesFollowing.single())
                            assertTrue(fake.updates.isEmpty())
                        }
                    }
                    vm.close()
                }
            }
        }

    @Test fun `closing the sheet while the question is open writes nothing on a later answer`() = runTest(dispatcher) {
        val occurrence = meeting.copy(id = "s1@$WORK_TODAY", series = SeriesPlace("s1", WORK_TODAY))
        task(occurrence)
        val vm = sheet(ItemKind.EVENT, occurrence.id)
        runCurrent()
        vm.onAction(ItemDetailsAction.SetTitle("Porada"))
        runCurrent()
        assertTrue(vm.state.value.askingScope)

        vm.close()
        vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT))
        runCurrent()

        assertTrue(fake.updates.isEmpty() && fake.updatesFollowing.isEmpty())
    }

    @Test fun `a cancelled question writes nothing and shows the occurrence as it was`() = runTest(dispatcher) {
        task(meeting.copy(series = SeriesPlace("s1", WORK_TODAY)))
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        vm.onAction(ItemDetailsAction.SetTitle("Porada"))
        runCurrent()
        vm.onAction(ItemDetailsAction.CancelScope)
        runCurrent()
        vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT))
        runCurrent()
        assertFalse(vm.state.value.askingScope)
        assertEquals("Odeslat fakturu", vm.state.value.title)
        assertTrue(fake.updates.isEmpty() && fake.updatesFollowing.isEmpty())
        vm.close()
    }

    @Test fun `the later occurrences take the change and the sheet shows the occurrence the split answers`() =
        runTest(dispatcher) {
            val occurrence = meeting.copy(id = "s1@$WORK_TODAY", series = SeriesPlace("s1", WORK_TODAY))
            task(occurrence)
            val split = occurrence.copy(id = "s2@$WORK_TODAY", title = "Porada", series = SeriesPlace("s2", WORK_TODAY))
            fake.onUpdateFollowing = { _, _ -> RepositoryResult.Content(split) }
            val vm = sheet(ItemKind.EVENT, occurrence.id)
            runCurrent()

            vm.onAction(ItemDetailsAction.SetTitle("Porada"))
            vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
            runCurrent()
            assertEquals("Porada", vm.state.value.title)

            // The next change is made to the occurrence of the new series.
            vm.onAction(ItemDetailsAction.SetPlace("Praha"))
            vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT))
            runCurrent()
            assertEquals("s2@$WORK_TODAY", fake.updates.single().first.id)
            vm.close()
        }

    @Test fun `a refused split is a notice and the occurrence is read again`() = runTest(dispatcher) {
        task(meeting.copy(series = SeriesPlace("s1", WORK_TODAY)))
        fake.onUpdateFollowing = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        vm.onAction(ItemDetailsAction.SetTitle("Porada"))
        vm.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
        runCurrent()
        assertEquals(Failed(FailureKind.REJECTED), vm.state.value.notice)
        assertEquals("Odeslat fakturu", vm.state.value.title)
        assertEquals(1, fake.updatesFollowing.size, "A refused split is not tried again")
        vm.close()
    }

    @Test fun `an event that is not an occurrence of a series and a task write a change at once`() =
        runTest(dispatcher) {
            val series = meeting.copy(repeatRule = RepeatRule(RepeatFrequency.DAILY))
            for (item in listOf(meeting, series, invoice.copy(series = SeriesPlace("s1", WORK_TODAY)))) {
                fake.updates.clear()
                task(item)
                val vm = sheet(item.kind, item.id)
                runCurrent()
                vm.onAction(ItemDetailsAction.SetTitle("Porada"))
                runCurrent()
                assertFalse(vm.state.value.askingScope, item.id)
                assertEquals(listOf<ItemChange>(ItemChange.Title("Porada")), fake.updates.map { it.second }, item.id)
                vm.close()
            }
        }

    @Test fun `the end of a series is shown and set on the series without asking`() = runTest(dispatcher) {
        val rule = RepeatRule(RepeatFrequency.DAILY)
        val occurrence = meeting.copy(series = SeriesPlace("s1", WORK_TODAY), repeatRule = rule)
        task(occurrence)
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        assertEquals(rule, vm.state.value.repeatRule)
        assertNull(vm.state.value.seriesEnd)

        vm.onAction(ItemDetailsAction.SetSeriesEnd("2026-10-01"))
        runCurrent()
        assertTrue(fake.updates.isEmpty(), "A series does not end before the occurrence shown")

        vm.onAction(ItemDetailsAction.SetSeriesEnd("2026-10-20"))
        assertEquals("2026-10-20", vm.state.value.seriesEnd)
        assertEquals("2026-10-20", vm.state.value.repeatRule?.until)
        assertFalse(vm.state.value.askingScope)
        runCurrent()
        vm.onAction(ItemDetailsAction.SetSeriesEnd(null))
        runCurrent()
        assertEquals(
            listOf<ItemChange>(ItemChange.SeriesEnd("2026-10-20"), ItemChange.SeriesEnd(null)),
            fake.updates.map { it.second },
        )
        vm.close()
    }

    @Test fun `an event without a series rule has no series end to set`() = runTest(dispatcher) {
        task(meeting)
        val vm = sheet(ItemKind.EVENT, "e1")
        runCurrent()
        vm.onAction(ItemDetailsAction.SetSeriesEnd("2026-10-20"))
        runCurrent()
        assertTrue(fake.updates.isEmpty())
        vm.close()
    }

    @Test fun `the answer to whom a change is for never shows the occurrence without the change`() =
        runTest(dispatcher) {
            val occurrence = meeting.copy(id = "s1@$WORK_TODAY", series = SeriesPlace("s1", WORK_TODAY))
            // The split answers the occurrence of the new series, which has the change.
            fake.onUpdateFollowing = { item, _ -> RepositoryResult.Content(item.copy(title = "Porada")) }
            for (scope in CalendarChangeScope.entries) {
                task(occurrence)
                val vm = sheet(ItemKind.EVENT, occurrence.id)
                runCurrent()
                vm.onAction(ItemDetailsAction.SetTitle("Porada"))
                runCurrent()
                // Every state the sheet passes through, as a collector that sees each one would show it.
                val shown = mutableListOf<ItemDetailsState>()
                val watching = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                    vm.state.collect { shown += it }
                }

                vm.onAction(ItemDetailsAction.ApplyScope(scope))
                runCurrent()

                val answered = shown.filterNot { it.askingScope }
                assertTrue(answered.isNotEmpty(), "$scope")
                assertEquals(listOf("Porada"), answered.map { it.title }.distinct(), "$scope")
                watching.cancel()
                vm.close()
            }
        }
}
