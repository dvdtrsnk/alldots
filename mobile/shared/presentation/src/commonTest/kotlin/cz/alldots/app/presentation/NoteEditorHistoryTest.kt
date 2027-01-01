package cz.alldots.app.presentation

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Undo and redo of the edits of an open editor, and the edits made as one. */
@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorHistoryTest : NoteEditorTest() {
    private val center = UndoCenter { TestDevice.signedIn }
    private var clock = 0L

    private fun TestScope.editor() = NoteEditorViewModel(
        NoteEditorSource.Page("p1", titleEditable = true),
        pages,
        journal,
        NoteEditorSettings(saveDelayMillis = 700, now = { "NOW" }, undoPauseMillis = 1_000, elapsedMillis = { clock }),
        undo = NoteUndo(pages, center),
    ).also { runCurrent() }

    private fun NoteEditorViewModel.type(index: Int, text: String, prefix: Boolean = true) =
        onAction(NoteEditorAction.SetRuns(block(index).id, listOf(NoteEditorRun(text)), prefix))

    @Test fun `typing without a pause is one step and a pause starts another`() = runTest(dispatcher) {
        val vm = editor()
        assertFalse(vm.state.value.canUndo)
        vm.type(1, "First idea a")
        clock += 500
        vm.type(1, "First idea ab")
        clock += 1_000
        vm.type(1, "First idea abc")

        vm.onAction(NoteEditorAction.Undo)
        assertEquals("First idea ab", vm.texts()[1])
        assertEquals(NoteEditorCaret(vm.block(1).id, 13), vm.state.value.caret)
        vm.onAction(NoteEditorAction.Undo)
        assertEquals("First idea", vm.texts()[1])
        assertFalse(vm.state.value.canUndo)
        vm.onAction(NoteEditorAction.Redo)
        vm.onAction(NoteEditorAction.Redo)

        assertEquals("First idea abc", vm.texts()[1])
        assertFalse(vm.state.value.canRedo)
        vm.close()
    }

    @Test fun `undo gives a typed Markdown prefix back and typing on keeps it as text`() = runTest(dispatcher) {
        val vm = editor()
        vm.type(1, "# First idea")
        assertEquals(NoteEditorBlockType.H1, vm.block(1).type)

        vm.onAction(NoteEditorAction.Undo)
        assertEquals("# First idea", vm.texts()[1])
        vm.type(1, "# First idea!", prefix = false)

        assertEquals(NoteEditorBlockType.TEXT, vm.block(1).type)
        assertEquals("# First idea!", vm.texts()[1])
        vm.close()
    }

    @Test fun `several edits in one are shown at once and taken back by one undo`() = runTest(dispatcher) {
        val vm = editor()
        val before = vm.state.value.blocks
        val id = vm.block(1).id
        vm.onAction(
            NoteEditorAction.Batch(
                listOf(
                    NoteEditorAction.ReplaceRange(NoteEditorCaret(id, 5), NoteEditorCaret(vm.block(2).id, 1)),
                    NoteEditorAction.Enter(id, 5),
                    NoteEditorAction.SetType(listOf(id), NoteEditorBlockType.QUOTE),
                ),
            ),
        )
        assertEquals(listOf("Plan", "First", "ne", "two"), vm.texts())
        assertEquals(NoteEditorBlockType.QUOTE, vm.block(1).type)
        assertEquals(NoteEditorCaret(vm.block(2).id, 0), vm.state.value.caret)

        vm.onAction(NoteEditorAction.Undo)

        assertEquals(before, vm.state.value.blocks)
        vm.close()
    }

    @Test fun `undo keeps what came from elsewhere since the edit`() = runTest(dispatcher) {
        val vm = editor()
        typed(vm, 1, "First draft")
        pages.put("p1", NOTE_PAGE.replace("First idea", "First draft") + "\n\nFrom the phone")
        vm.onAction(NoteEditorAction.Refresh)
        runCurrent()
        assertEquals("From the phone", vm.texts().last())

        vm.onAction(NoteEditorAction.Undo)

        assertEquals(listOf("Plan", "First idea", "one", "two", "From the phone"), vm.texts())
        vm.onAction(NoteEditorAction.Redo)
        assertEquals("First draft", vm.texts()[1])
        vm.close()
    }

    @Test fun `undo of a deleted subpage takes it out of the trash once the deletion was written`() =
        runTest(dispatcher) {
            pages.put("p1", "One\n\n[Trip](alldots://page/t1)")
            val vm = editor()
            vm.onAction(NoteEditorAction.Delete(listOf(vm.block(1).id)))
            vm.onAction(NoteEditorAction.Undo)
            assertEquals(NoteEditorBlockType.PAGE, vm.block(1).type)
            vm.onAction(NoteEditorAction.Delete(listOf(vm.block(1).id)))
            settle()
            assertEquals("One", pages.markdown["p1"])
            val first = vm.block(0).id

            vm.onAction(NoteEditorAction.Undo)
            runCurrent()

            assertEquals(first, vm.block(0).id)

            assertEquals(listOf("restore t1"), pages.calls.filter { it.startsWith("restore") })
            assertEquals("t1", vm.block(1).pageId)
            assertEquals(false, vm.state.value.working)
            vm.close()
        }

    @Test fun `a subpage pasted after its cut was written comes out of the trash where it is pasted`() =
        runTest(dispatcher) {
            pages.put("p1", "One\n\n[Trip](alldots://page/t1)\n\nTwo")
            val vm = editor()
            val cut = vm.block(1)
            vm.onAction(NoteEditorAction.Delete(listOf(cut.id)))
            settle()
            assertEquals("One\n\nTwo", pages.markdown["p1"])

            val start = NoteEditorCaret(vm.block(0).id, 0)
            vm.onAction(NoteEditorAction.ReplaceRange(start, start, listOf(cut)))
            settle()

            assertEquals(listOf("restore t1"), pages.calls.filter { it.startsWith("restore") })
            assertEquals("t1", vm.block(0).pageId)
            assertEquals("[Restored](alldots://page/t1)\n\nOne\n\nTwo", pages.markdown["p1"])
            vm.close()
        }

    @Test fun `a subpage deleted offline goes back as it was without the server`() = runTest(dispatcher) {
        val page = "One\n\n[Trip](alldots://page/t1)\n\nTwo"
        pages.put("p1", page)
        val vm = editor()
        pages.offline = true
        vm.onAction(NoteEditorAction.Delete(listOf(vm.block(1).id)))
        settle()
        assertEquals("One\n\nTwo", pages.kept["p1"])

        vm.onAction(NoteEditorAction.Undo)
        settle()

        assertEquals("t1", vm.block(1).pageId)
        assertEquals(page, pages.kept["p1"])
        assertEquals(emptyList(), pages.calls.filter { it.startsWith("restore") })
        assertEquals(null, vm.state.value.problem)
        vm.close()
    }

    @Test fun `undo while the deletion of a subpage is being written waits for it and restores the subpage`() =
        runTest(dispatcher) {
            pages.put("p1", "One\n\n[Trip](alldots://page/t1)\n\nTwo")
            val vm = editor()
            vm.onAction(NoteEditorAction.Delete(listOf(vm.block(1).id)))
            pages.replaceGate = CompletableDeferred()
            settle()

            vm.onAction(NoteEditorAction.Undo)
            runCurrent()
            assertEquals("One\n\nTwo", pages.markdown["p1"])
            pages.replaceGate?.complete(Unit)
            pages.replaceGate = null
            settle()

            assertEquals(listOf("restore t1"), pages.calls.filter { it.startsWith("restore") })
            assertEquals("t1", vm.block(1).pageId)
            assertEquals("One\n\n[Restored](alldots://page/t1)\n\nTwo", pages.markdown["p1"])
            vm.close()
        }

    @Test fun `a new edit ends the redo`() = runTest(dispatcher) {
        val vm = editor()
        vm.type(1, "Other")
        vm.onAction(NoteEditorAction.Undo)
        assertTrue(vm.state.value.canRedo)
        vm.type(2, "uno")
        assertFalse(vm.state.value.canRedo)
        vm.close()
    }

    @Test fun `the write of an undo is saved and leaves no change of its own in the undo center`() =
        runTest(dispatcher) {
            val kinds = mutableListOf<UndoKind>()
            backgroundScope.launch { center.recorded.collect { kinds += it } }
            val vm = editor()
            typed(vm, 1, "First draft")
            vm.onAction(NoteEditorAction.Undo)
            settle()

            assertEquals(NOTE_PAGE, pages.markdown["p1"])
            assertEquals(listOf(UndoKind.EDIT_NOTE), kinds)
            vm.close()
        }

    @Test fun `a subpage that cannot be restored takes the undo back so it can be tried again`() =
        runTest(dispatcher) {
            pages.put("p1", "One\n\n[Trip](alldots://page/t1)\n\nTwo")
            val vm = editor()
            vm.onAction(NoteEditorAction.SetRuns(vm.block(0).id, listOf(NoteEditorRun("First"))))
            vm.onAction(NoteEditorAction.Delete(listOf(vm.block(1).id)))
            settle()
            pages.failing = "restore"

            vm.onAction(NoteEditorAction.Undo)
            settle()

            assertEquals(NoteEditorProblem.FAILED, vm.state.value.problem)
            assertEquals(listOf("First", "Two"), vm.texts())
            assertEquals("First\n\nTwo", pages.markdown["p1"])
            assertEquals(false, vm.state.value.working)
            assertTrue(vm.state.value.canUndo && !vm.state.value.canRedo)

            pages.failing = null
            vm.onAction(NoteEditorAction.Undo)
            settle()
            assertEquals("t1", vm.block(1).pageId)
            vm.close()
        }
}
