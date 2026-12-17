package cz.alldots.app.presentation

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** What the writes of the note editor leave in the undo center. */
@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorUndoTest : NoteEditorTest() {
    private val undo = UndoCenter()

    private fun noteViewModel() = NoteEditorViewModelFactory(pages, journal, undo = undo)
        .noteEditorViewModel(NoteEditorSource.Page("p1", titleEditable = true))

    @Test fun `a written pause of typing is taken back and repeated as a whole page`() = runTest(dispatcher) {
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { undo.recorded.collect { kinds += it } }
        val vm = noteViewModel().also { runCurrent() }

        typed(vm, 1, "First draft")
        typed(vm, 1, "Second draft")
        undo.undo()
        runCurrent()
        assertEquals(NOTE_PAGE.replace("First idea", "First draft"), pages.markdown["p1"])
        undo.undo()
        runCurrent()
        assertEquals(NOTE_PAGE, pages.markdown["p1"])
        undo.redo()
        runCurrent()

        assertEquals(listOf(UndoKind.EDIT_NOTE, UndoKind.EDIT_NOTE), kinds)
        assertEquals(NOTE_PAGE.replace("First idea", "First draft"), pages.markdown["p1"])
        vm.close()
    }

    @Test fun `an open editor shows the text an undo put back`() = runTest(dispatcher) {
        val vm = noteViewModel().also { runCurrent() }
        val original = vm.block(1).runs
        typed(vm, 1, "First draft")

        undo.undo()
        runCurrent()

        assertEquals(original, vm.block(1).runs)
        vm.close()
    }

    @Test fun `the undo still works once the editor is closed`() = runTest(dispatcher) {
        val vm = noteViewModel().also { runCurrent() }
        typed(vm, 1, "First draft")
        vm.close()
        runCurrent()

        undo.undo()
        runCurrent()

        assertEquals(NOTE_PAGE, pages.markdown["p1"])
    }
}
