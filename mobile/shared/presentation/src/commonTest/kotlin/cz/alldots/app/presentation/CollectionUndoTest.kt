package cz.alldots.app.presentation

import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** What the edits and the delete of a collection's item leave in the undo center. */
@OptIn(ExperimentalCoroutinesApi::class)
class CollectionUndoTest : MainDispatcherTest() {
    private val fake = FakeCollections()
    private val work = FakeWork()
    private val project = projectItem("p1", "Alldots iOS", date = "2027-01-31", person = "Work")
    private val factory = CollectionViewModelFactory(fake, fake, items = work.itemRepository, undo = work.undo)

    private fun TestScope.open(): ItemViewModel {
        fake.itemAnswer = { RepositoryResult.Content(project) }
        fake.updateAnswer = { RepositoryResult.Content(project) }
        return factory.itemViewModel("p1", "projects").also { runCurrent() }
    }

    private fun TestScope.kinds(): List<UndoKind> {
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { work.undo.recorded.collect { kinds += it } }
        return kinds
    }

    @Test fun `an edited value is put back by undo and written again by redo`() = runTest(dispatcher) {
        val vm = open()
        val kinds = kinds()

        vm.onAction(ItemAction.Edit.SetFlag("pinned", true))
        runCurrent()
        work.undo.undo()
        runCurrent()
        work.undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.EDIT_ITEM), kinds)
        assertEquals(
            listOf<Map<String, FieldValue?>>(
                mapOf("pinned" to FieldValue.Flag(true)),
                mapOf("pinned" to null),
                mapOf("pinned" to FieldValue.Flag(true)),
            ),
            fake.updates.map { it.third },
        )
        assertEquals<List<Map<String, FieldValue?>?>>(
            listOf(mapOf("pinned" to FieldValue.Flag(true)), mapOf("pinned" to null)),
            fake.updatedOver.drop(1),
            "Undo and redo each name what the other step left",
        )
        vm.close()
    }

    @Test fun `a deleted item is restored by undo and deleted again by redo`() = runTest(dispatcher) {
        val vm = open()
        val kinds = kinds()
        fake.impactAnswer = {
            RepositoryResult.Content(cz.alldots.app.domain.DeleteImpact(emptyList(), 0, 0, 0, 0, 0, 0))
        }

        vm.onAction(ItemAction.Deletion.Request)
        runCurrent()
        vm.onAction(ItemAction.Deletion.Confirm)
        runCurrent()
        work.undo.undo()
        runCurrent()
        work.undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.DELETE_ITEM), kinds)
        assertEquals(listOf("p1"), work.restored)
        assertEquals(listOf("delete:p1", "delete:p1"), fake.calls.filter { it.startsWith("delete:") })
        vm.close()
    }
}
