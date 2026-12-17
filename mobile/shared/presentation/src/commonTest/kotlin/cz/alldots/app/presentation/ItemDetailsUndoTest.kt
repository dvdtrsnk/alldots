package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.WorkItem
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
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

    @Test fun `the later occurrences and a change without one inverse are not recorded`() = runTest(dispatcher) {
        val vm = open(stored.copy(series = SeriesPlace("s1", WORK_TODAY)))
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { fake.undo.recorded.collect { kinds += it } }
        runCurrent()
        vm.onAction(ItemDetailsAction.SetTitle("New"))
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
}
