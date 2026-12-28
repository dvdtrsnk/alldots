package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val OLD_TITLE = "Standup"
private const val NEW_TITLE = "Planning"

private fun standup(day: Int, series: String = "series", title: String = OLD_TITLE): CalendarEntry =
    entry(
        "$series@2026-10-$day",
        schedule = schedule("09:00", "09:30", DAY_ZERO.plusDays(day - DAY_ZERO.day)),
        readOnly = true,
        seriesId = series,
    ).copy(title = title)

/** The occurrence of the 16th as its Podrobnosti sheet reads it. */
private fun occurrence(series: String = "series", title: String = OLD_TITLE) = WorkItem(
    kind = ItemKind.EVENT,
    id = "$series@2026-10-16",
    version = "v1",
    title = title,
    schedule = Schedule("2026-10-16", "09:00", "09:30"),
    series = SeriesPlace(series, "2026-10-16"),
)

/**
 * The calendar while the Podrobnosti sheet of the same window writes a change of an item: the calendar shows the change
 * as the sheet does, from the moment it is made, under the keys its blocks had, and goes back when it is not written.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CalendarItemEditsShownTest : MainDispatcherTest() {
    private val repository = FakeCalendarRepository()
    private val dataChanges = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    private val work = FakeWork(repository.changes)

    private fun serve(vararg entries: CalendarEntry) {
        repository.onWindow = { _, _ -> RepositoryResult.Content(window(entries.toList())) }
    }

    private fun TestScope.calendar(): CalendarViewModel =
        CalendarViewModelFactory(
            repository,
            FakeCatalogRepository(),
            FakeInvitationRepository(),
            repository.changes,
            ScriptedInternetAccountRepository(),
            dataChanges,
        ).calendarViewModel("2026-10-16").also { runCurrent() }

    @Test fun `the next read drops a task given to somebody else and shows one given to the person`() =
        runTest(dispatcher) {
            val space = Tenant.Space("s1")
            val away = entry("away", CalendarEntryKind.TASK, tenant = space).copy(title = "Away")
            val here = entry("here", CalendarEntryKind.TASK, tenant = space).copy(title = "Here")
            serve(away)
            val vm = calendar()
            assertEquals(listOf("Away"), vm.titles().values.toList())

            serve(here)
            dataChanges.emit(Unit)
            runCurrent()

            assertEquals(listOf("Here"), vm.titles().values.toList())
            vm.close()
        }

    private fun TestScope.sheet(): ItemDetailsViewModel {
        work.onLoad = { _, _ -> RepositoryResult.Content(occurrence()) }
        return work.factory().itemDetailsViewModel(ItemKind.EVENT, "series@2026-10-16").also { runCurrent() }
    }

    private fun CalendarViewModel.titles(): Map<Int, String> =
        state.value.days.flatMap { it.items }.associate { it.date.takeLast(2).toInt() to it.title }

    private fun CalendarViewModel.keys(): Map<Int, String> =
        state.value.days.flatMap { it.items }.associate { it.date.takeLast(2).toInt() to it.key }

    private fun renamed(scope: CalendarChangeScope): Map<Int, String> = when (scope) {
        CalendarChangeScope.THIS_EVENT -> mapOf(15 to OLD_TITLE, 16 to NEW_TITLE, 17 to OLD_TITLE)
        CalendarChangeScope.FUTURE_EVENTS -> mapOf(15 to OLD_TITLE, 16 to NEW_TITLE, 17 to NEW_TITLE)
    }

    @Test fun `a rename saved in the sheet shows in the calendar at once and never shows the old name`() =
        runTest(dispatcher) {
            for (scope in CalendarChangeScope.entries) {
                serve(standup(15), standup(16), standup(17))
                val vm = calendar()
                val keys = vm.keys()
                val details = sheet()
                val gate = CompletableDeferred<Unit>()
                val split = scope == CalendarChangeScope.FUTURE_EVENTS
                // The split moves the 16th on into a series of its own; the occurrence alone is stored under an id.
                val written = if (split) occurrence("series2", NEW_TITLE) else occurrence().copy(id = "stored16")
                val answer: suspend (WorkItem, ItemChange) -> RepositoryResult<WorkItem> = { _, _ ->
                    gate.await()
                    RepositoryResult.Content(written)
                }
                work.onUpdate = answer
                work.onUpdateFollowing = answer
                details.onAction(ItemDetailsAction.SetTitle(NEW_TITLE))
                runCurrent()
                // Every state the calendar passes through, as a collector that sees each one would show it.
                val shown = mutableListOf<CalendarState>()
                val watching = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                    vm.state.collect { shown += it }
                }

                details.onAction(ItemDetailsAction.ApplyScope(scope))
                runCurrent()
                assertEquals(renamed(scope), vm.titles(), "$scope: shown before the server answers")

                // The server reports the first half of the split while the sheet still writes the rest.
                serve(standup(15), standup(16, "series2"), standup(17, "series2"))
                dataChanges.emit(Unit)
                runCurrent()
                assertEquals(renamed(scope), vm.titles(), "$scope: no read in the middle of the write")

                val after = if (split) {
                    arrayOf(standup(15), standup(16, "series2", NEW_TITLE), standup(17, "series2", NEW_TITLE))
                } else {
                    arrayOf(
                        standup(15),
                        standup(16).copy(id = "stored16", title = NEW_TITLE, readOnly = false),
                        standup(17),
                    )
                }
                serve(*after)
                gate.complete(Unit)
                runCurrent()

                assertEquals(renamed(scope), vm.titles(), "$scope: the read after the write")
                assertEquals(keys, vm.keys(), "$scope: every block keeps its key")
                val sixteenth = shown.drop(1).map { state -> state.days.single { it.date == "2026-10-16" }.items }
                assertTrue(sixteenth.all { it.size == 1 }, "$scope: never a second block on the 16th")
                assertEquals(
                    listOf(NEW_TITLE),
                    sixteenth.map { it.single().title }.distinct(),
                    "$scope: never the old name once saved",
                )
                watching.cancel()
                details.close()
                vm.close()
            }
        }

    @Test fun `a change the server refuses shows the calendar as it was`() = runTest(dispatcher) {
        serve(standup(15), standup(16), standup(17))
        val vm = calendar()
        val details = sheet()
        work.onUpdateFollowing = { _, _ -> RepositoryResult.Failure(FailureKind.REJECTED) }
        details.onAction(ItemDetailsAction.SetTitle(NEW_TITLE))
        details.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.FUTURE_EVENTS))
        runCurrent()
        assertEquals(mapOf(15 to OLD_TITLE, 16 to OLD_TITLE, 17 to OLD_TITLE), vm.titles())
        details.close()
        vm.close()
    }

    @Test fun `a sheet closed while it writes leaves the calendar to read what the server holds`() =
        runTest(dispatcher) {
            serve(standup(15), standup(16), standup(17))
            val vm = calendar()
            val details = sheet()
            work.onUpdate = { _, _ -> awaitCancellation() }
            details.onAction(ItemDetailsAction.SetTitle(NEW_TITLE))
            details.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT))
            runCurrent()
            assertEquals(NEW_TITLE, vm.titles()[16])

            serve(standup(15), standup(16, title = "Elsewhere"), standup(17))
            details.close()
            runCurrent()
            assertEquals("Elsewhere", vm.titles()[16])
            vm.close()
        }

    @Test fun `a change of the place or the time of an event shows in the calendar at once`() = runTest(dispatcher) {
        serve(standup(15), standup(16), standup(17))
        val vm = calendar()
        val details = sheet()
        work.onUpdate = { _, _ -> awaitCancellation() }

        details.onAction(ItemDetailsAction.SetPlace("Office"))
        details.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT))
        details.onAction(ItemDetailsAction.SetTimeFrom("10:00"))
        details.onAction(ItemDetailsAction.ApplyScope(CalendarChangeScope.THIS_EVENT))
        runCurrent()

        val drawn = vm.state.value.days.single { it.date == "2026-10-16" }.items.single()
        assertEquals("Office" to 600, drawn.place to drawn.startMinutes)
        details.close()
        vm.close()
    }
}
