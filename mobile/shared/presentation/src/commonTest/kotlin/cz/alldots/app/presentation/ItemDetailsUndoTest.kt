package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ItemDetailsUndoTest : MainDispatcherTest() {
    private val fake = FakeWork()
    private val stored = aTask("t1").copy(title = "Old", description = "Notes", flagged = false)

    private fun open(item: WorkItem = stored): ItemDetailsViewModel {
        fake.onLoad = { _, _ -> RepositoryResult.Content(item) }
        return fake.factory().itemDetailsViewModel(item.kind, item.id)
    }

    private val changes get() = fake.updates.map { (item, change) -> item.id to change }

    @Test fun `an edit of the sheet is taken back and repeated through the center`() = runTest(dispatcher) {
        val vm = open()
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { fake.undo.recorded.collect { kinds += it } }
        runCurrent()

        vm.onAction(ItemDetailsAction.SetTitle("New"))
        runCurrent()
        fake.undo.undo()
        runCurrent()
        fake.undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.EDIT_ITEM), kinds)
        assertEquals(
            listOf("t1" to ItemChange.Title("New"), "t1" to ItemChange.Title("Old"), "t1" to ItemChange.Title("New")),
            changes,
        )
        vm.close()
    }

    @Test fun `the sheet says that a change is on its way until every one is answered`() = runTest(dispatcher) {
        val answers = List(2) { CompletableDeferred<RepositoryResult<WorkItem>>() }
        val vm = open()
        runCurrent()
        fake.onUpdate = { _, _ -> answers[fake.updates.size - 1].await() }

        vm.onAction(ItemDetailsAction.SetTitle("New"))
        assertTrue(vm.state.value.saving)
        vm.onAction(ItemDetailsAction.SetDescription("More"))
        runCurrent()
        answers[0].complete(RepositoryResult.Content(stored.copy(title = "New")))
        runCurrent()
        assertTrue(vm.state.value.saving)
        answers[1].complete(RepositoryResult.Failure(FailureKind.UNAVAILABLE))
        runCurrent()
        assertFalse(vm.state.value.saving)
        vm.close()
    }

    @Test fun `a deleted item is restored by undo and deleted again by redo`() = runTest(dispatcher) {
        val vm = open()
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { fake.undo.recorded.collect { kinds += it } }
        runCurrent()

        vm.onAction(ItemDetailsAction.Delete)
        runCurrent()
        fake.undo.undo()
        runCurrent()
        fake.undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.DELETE_ITEM), kinds)
        assertEquals(listOf("t1", "t1"), fake.deleted)
        assertEquals(listOf("t1"), fake.restored)
        vm.close()
    }

    @Test fun `an occurrence delete and a change without an inverse are not recorded`() = runTest(dispatcher) {
        val vm = open(stored.copy(series = SeriesPlace("s1", WORK_TODAY)))
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { fake.undo.recorded.collect { kinds += it } }
        runCurrent()
        vm.onAction(ItemDetailsAction.Delete)
        vm.onAction(ItemDetailsAction.DeleteFollowing)
        runCurrent()
        vm.close()

        val wontDo = open(stored.copy(status = TaskStatus.WONT_DO))
        runCurrent()
        wontDo.onAction(ItemDetailsAction.ToggleDone)
        runCurrent()

        assertTrue(kinds.isEmpty())
        wontDo.close()
    }

    @Test fun `an item kind is kept when an event is taken back`() = runTest(dispatcher) {
        val event = stored.copy(kind = ItemKind.EVENT, id = "e1", place = "Office")
        val vm = open(event)
        runCurrent()

        vm.onAction(ItemDetailsAction.SetPlace("Home"))
        runCurrent()
        fake.undo.undo()
        runCurrent()

        assertEquals("e1" to ItemChange.Place("Office"), changes.last())
        vm.close()
    }

    @Test fun `what only an event has is written once and taken back`() = runTest(dispatcher) {
        val event = stored.copy(
            kind = ItemKind.EVENT,
            schedule = Schedule("2026-10-16", "19:00", "20:00"),
            calendar = EntityRef("work", "Work"),
            alertMinutes = 15,
        )
        val vm = open(event)
        runCurrent()
        listOf(
            ItemDetailsAction.SetAlert(5),
            ItemDetailsAction.SetTravel(30),
            ItemDetailsAction.SetUrl(" https://a.test "),
            ItemDetailsAction.SelectCalendar("home"),
            ItemDetailsAction.SetStart("2026-10-17", null),
            ItemDetailsAction.SetEnd("2026-10-18", "01:00"),
            ItemDetailsAction.SetEnd(null, "23:00"),
        ).forEach {
            vm.onAction(it)
            runCurrent()
        }
        val written = changes.map { it.second }
        assertEquals(
            listOf(
                ItemChange.Alert(5),
                ItemChange.Travel(30),
                ItemChange.Url("https://a.test"),
                ItemChange.Calendar("home"),
                ItemChange.Reschedule(Schedule("2026-10-17", "19:00", "20:00")),
                ItemChange.Reschedule(Schedule("2026-10-17", "19:00", "01:00", "2026-10-18")),
                ItemChange.Reschedule(Schedule("2026-10-17", "19:00", "23:00")),
            ),
            written,
        )
        repeat(5) {
            fake.undo.undo()
            runCurrent()
        }
        assertEquals(ItemChange.Calendar("work"), changes[10].second)
        vm.onAction(ItemDetailsAction.SetAlert(5))
        vm.onAction(ItemDetailsAction.SelectCalendar("work"))
        runCurrent()
        assertEquals(12, changes.size)
        vm.close()
    }

    @Test fun `a task takes nothing that only an event has`() = runTest(dispatcher) {
        val vm = open()
        runCurrent()
        vm.onAction(ItemDetailsAction.SetAlert(5))
        vm.onAction(ItemDetailsAction.SetStart("2026-10-17", "10:00"))
        vm.onAction(ItemDetailsAction.SelectCalendar("home"))
        runCurrent()
        assertTrue(changes.isEmpty())
        vm.close()
    }
}
