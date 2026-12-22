package cz.alldots.app.presentation

import cz.alldots.app.domain.PageWrite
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

    @Test fun `a written pause of typing is taken back and repeated`() = runTest(dispatcher) {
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

    @Test fun `undo and redo of a write move only that change and keep what another member wrote since`() =
        runTest(dispatcher) {
            val vm = noteViewModel().also { runCurrent() }
            typed(vm, 1, "First draft")
            val mine = pages.markdown.getValue("p1")
            val theirs = "\n\nFrom B\n\n[Trip](alldots://page/t1)"
            pages.put("p1", "Above by B\n\n$mine$theirs")

            undo.undo()
            runCurrent()
            assertEquals("Above by B\n\n$NOTE_PAGE$theirs", pages.markdown["p1"])
            pages.put("p1", "${pages.markdown["p1"]}\n\nLater by B")
            undo.redo()
            runCurrent()

            assertEquals("Above by B\n\n$mine$theirs\n\nLater by B", pages.markdown["p1"])
            vm.close()
        }

    @Test fun `undo of a merged write keeps what the merge brought in`() = runTest(dispatcher) {
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { undo.recorded.collect { kinds += it } }
        val vm = noteViewModel().also { runCurrent() }
        val theirs = "\n\nFrom B\n\n[Trip](alldots://page/t1)"
        pages.writeAnswer = { _, markdown -> PageWrite.Merged("\"v2\"", "$markdown$theirs") }
        typed(vm, 1, "First draft")
        pages.writeAnswer = null
        val merged = pages.markdown.getValue("p1")

        undo.undo()
        runCurrent()
        assertEquals(listOf(UndoKind.EDIT_NOTE), kinds)
        assertEquals(NOTE_PAGE + theirs, pages.markdown["p1"])
        undo.redo()
        runCurrent()

        assertEquals(merged, pages.markdown["p1"])
        vm.close()
    }

    @Test fun `undo of text the page no longer holds sends nothing`() = runTest(dispatcher) {
        val vm = noteViewModel().also { runCurrent() }
        typed(vm, 1, "First draft")
        val written = pages.bases.size
        pages.put("p1", NOTE_PAGE)

        undo.undo()
        runCurrent()

        assertEquals(written, pages.bases.size)
        assertEquals(NOTE_PAGE, pages.markdown["p1"])
        vm.close()
    }

    @Test fun `a renamed page is given its title back by undo`() = runTest(dispatcher) {
        val vm = noteViewModel().also { runCurrent() }
        val original = vm.state.value.title
        vm.onAction(NoteEditorAction.SetTitle("Renamed"))
        runCurrent()

        undo.undo()
        runCurrent()
        assertEquals("rename p1 $original", pages.calls.last { it.startsWith("rename") })
        undo.redo()
        runCurrent()

        assertEquals("rename p1 Renamed", pages.calls.last { it.startsWith("rename") })
        vm.close()
    }
}
