package cz.alldots.app.presentation

import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.note.NotePathStep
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

    @Test fun `an undo keeps what the page got since the change such as a subpage`() = runTest(dispatcher) {
        val vm = noteViewModel().also { runCurrent() }
        typed(vm, 1, "First draft")
        pages.put("p1", "${pages.markdown["p1"]}\n\n[Trip](alldots://page/t1)")

        undo.undo()
        runCurrent()

        assertEquals("$NOTE_PAGE\n\n[Trip](alldots://page/t1)", pages.markdown["p1"])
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

    @Test fun `an edit whose write failed first is taken back once a later write succeeds`() = runTest(dispatcher) {
        val vm = noteViewModel().also { runCurrent() }
        pages.failing = "replace"
        typed(vm, 1, "First draft")
        assertEquals(NOTE_PAGE, pages.markdown["p1"])
        pages.failing = null
        vm.onAction(NoteEditorAction.Flush)
        runCurrent()
        assertEquals(NOTE_PAGE.replace("First idea", "First draft"), pages.markdown["p1"])

        undo.undo()
        runCurrent()

        assertEquals(NOTE_PAGE, pages.markdown["p1"])
        vm.close()
    }

    @Test fun `the undo of a subpage deleted offline keeps the page as it was without the server`() =
        runTest(dispatcher) {
            val page = "One\n\n[Trip](alldots://page/t1)"
            pages.put("p1", page)
            val vm = noteViewModel().also { runCurrent() }
            pages.offline = true
            vm.onAction(NoteEditorAction.Delete(listOf(vm.block(1).id)))
            vm.onAction(NoteEditorAction.Flush)
            runCurrent()
            assertEquals("One", pages.kept["p1"])

            undo.undo()
            runCurrent()

            assertEquals(page, pages.kept["p1"])
            assertEquals("t1", vm.block(1).pageId)
            assertEquals(emptyList(), pages.calls.filter { it.startsWith("restore") })
            vm.close()
        }

    @Test fun `a merged write is taken back as the page it left`() = runTest(dispatcher) {
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { undo.recorded.collect { kinds += it } }
        val vm = noteViewModel().also { runCurrent() }
        pages.writeAnswer = { _, markdown -> PageWrite.Merged("\"m1\"", "$markdown\n\nFrom the phone") }
        typed(vm, 1, "First draft")
        pages.writeAnswer = null

        undo.undo()
        runCurrent()

        assertEquals(listOf(UndoKind.EDIT_NOTE), kinds)
        assertEquals(NOTE_PAGE, pages.markdown["p1"])
        vm.close()
    }

    @Test fun `a renamed subpage is given the title of its own path back`() = runTest(dispatcher) {
        val period = JournalPeriod(JournalPeriodType.DAY, "2026-12-22")
        pages.paths["p1"] = listOf(NotePathStep("d1", "", "journal", period), NotePathStep("p1", "Trip", "pages"))
        val vm = noteViewModel().also { runCurrent() }
        assertEquals(
            NoteEditorPathStep("d1", "", "journal", JournalPageRef(JournalPeriodKind.DAY, "2026-12-22")),
            vm.state.value.path.first(),
        )
        vm.onAction(NoteEditorAction.SetTitle("Renamed"))
        runCurrent()
        assertEquals("Renamed", vm.state.value.path.last().title)

        undo.undo()
        runCurrent()

        assertEquals("rename p1 Trip", pages.calls.last { it.startsWith("rename") })
        vm.close()
    }

    @Test fun `the title the server gives every page of notes does not rename a subpage`() = runTest(dispatcher) {
        pages.paths["p1"] = listOf(NotePathStep("p1", "Trip", "pages"))
        val vm = noteViewModel().also { runCurrent() }

        vm.onAction(NoteEditorAction.SetTitle(vm.state.value.title))
        runCurrent()

        assertEquals(emptyList(), pages.calls.filter { it.startsWith("rename") })
        vm.close()
    }

    @Test fun `text typed while a page is being renamed is kept and the rename outlives the editor`() =
        runTest(dispatcher) {
            val vm = noteViewModel().also { runCurrent() }
            vm.onAction(NoteEditorAction.SetTitle("Renamed"))
            vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Typed"))))
            assertEquals("Typed", vm.texts()[1])
            vm.close()
            runCurrent()

            assertEquals("rename p1 Renamed", pages.calls.last { it.startsWith("rename") })
            assertEquals(NOTE_PAGE.replace("First idea", "Typed"), pages.markdown["p1"])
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

    @Test fun `a title given back before the rename to another was answered is written too`() = runTest(dispatcher) {
        val vm = noteViewModel().also { runCurrent() }
        val original = vm.state.value.title
        vm.onAction(NoteEditorAction.SetTitle("Renamed"))
        vm.onAction(NoteEditorAction.SetTitle(original))
        vm.onAction(NoteEditorAction.SetTitle(original))
        runCurrent()

        assertEquals(
            listOf("rename p1 Renamed", "rename p1 $original"),
            pages.calls.filter { it.startsWith("rename") },
        )
        assertEquals(original, vm.state.value.title)
        vm.close()
    }
}
