package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.note.NotePathStep
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

/** Two notes of this many lines that differ at both ends are past the size a comparison may have. */
private const val LONG_NOTE_LINES = 2001
private const val TRIP = "[Trip](alldots://page/t1)"

/**
 * A step from [before] to [sent] on a page another member wrote in since: [page], which its undo turns into [undone]
 * and its redo back.
 */
private class BesideCase(
    val name: String,
    val before: String,
    val sent: String,
    val page: String,
    val undone: String,
)

private val BESIDE = listOf(
    BesideCase(
        "a subpage above a changed block",
        before = "Intro\n\nPlan",
        sent = "Intro\n\n# Plan",
        page = "Intro\n\n$TRIP\n\n# Plan",
        undone = "Intro\n\n$TRIP\n\nPlan",
    ),
    BesideCase(
        "a subpage above a longer text",
        before = "Intro\n\nPlan",
        sent = "Intro\n\nPlan the trip",
        page = "Intro\n\n$TRIP\n\nPlan the trip",
        undone = "Intro\n\n$TRIP\n\nPlan",
    ),
    BesideCase(
        "a text above another one",
        before = "Intro\n\nPlan",
        sent = "Intro\n\nBuy milk",
        page = "Intro\n\nFrom B\n\nBuy milk",
        undone = "Intro\n\nFrom B\n\nPlan",
    ),
    BesideCase(
        "blocks around an added one",
        before = "Intro\n\nEnd",
        sent = "Intro\n\nMine\n\nEnd",
        page = "Intro\n\nAbove by B\n\nMine\n\n$TRIP\n\nEnd",
        undone = "Intro\n\nAbove by B\n\n$TRIP\n\nEnd",
    ),
    BesideCase(
        "a block where one was deleted",
        before = "Intro\n\nMine\n\nEnd",
        sent = "Intro\n\nEnd",
        page = "Intro\n\nFrom B\n\nEnd",
        undone = "Intro\n\nMine\n\nFrom B\n\nEnd",
    ),
    BesideCase(
        "one of two changed blocks moved apart",
        before = "One\n\nTwo",
        sent = "First\n\nSecond",
        page = "First\n\nFrom B\n\nSecond",
        undone = "One\n\nFrom B\n\nTwo",
    ),
    BesideCase(
        "a line continued after a word completed",
        before = "Mi",
        sent = "Milk",
        page = "Milk and eggs",
        undone = "Mi and eggs",
    ),
    BesideCase(
        "a line continued after a word replaced",
        before = "First idea",
        sent = "First draft",
        page = "First draft and more by B",
        undone = "First idea and more by B",
    ),
    BesideCase(
        "an added line continued",
        before = "Intro",
        sent = "Intro\n\nMilk",
        page = "Intro\n\nMilk and eggs",
        undone = "Intro\n\nand eggs",
    ),
    BesideCase(
        "a line with a changed emoji and format continued",
        before = "Trip 😀 with Eva",
        sent = "Trip 😁 with **Eva**",
        page = "Trip 😁 with **Eva** and Jan",
        undone = "Trip 😀 with Eva and Jan",
    ),
    BesideCase(
        "a changed block made a heading",
        before = "Plan",
        sent = "Plan the trip",
        page = "# Plan the trip",
        undone = "# Plan",
    ),
    BesideCase(
        "a changed list item ticked",
        before = "- [ ] Milk\n- [ ] Eggs",
        sent = "- [ ] Oat milk\n- [ ] Eggs",
        page = "- [x] Oat milk\n- [ ] Eggs",
        undone = "- [x] Milk\n- [ ] Eggs",
    ),
    BesideCase(
        "a changed line rewritten",
        before = "First idea",
        sent = "First draft",
        page = "Something else by B",
        undone = "Something else by B",
    ),
    BesideCase(
        "a changed word rewritten",
        before = "The first idea",
        sent = "The first draft",
        page = "The first version",
        undone = "The first version",
    ),
    BesideCase(
        "an added line made a subpage",
        before = "Intro",
        sent = "Intro\n\nIdea",
        page = "Intro\n\n[Idea](alldots://page/t2)",
        undone = "Intro\n\n[Idea](alldots://page/t2)",
    ),
    BesideCase(
        "a split line whose first half was rewritten",
        before = "Call Eva about the contract",
        sent = "Call Eva\n\nabout the contract",
        page = "Ring Petr\n\nabout the contract",
        undone = "Ring Petr\n\nabout the contract",
    ),
    BesideCase(
        "a split line whose first half was deleted",
        before = "Top\n\nHello world\n\nEnd",
        sent = "Top\n\nHello\n\nworld\n\nEnd",
        page = "Top\n\nworld\n\nEnd",
        undone = "Top\n\nworld\n\nEnd",
    ),
    BesideCase(
        "a split line continued",
        before = "Milk and eggs",
        sent = "Milk\n\nand eggs",
        page = "Milk\n\nand eggs and ham",
        undone = "Milk and eggs\n\nand ham",
    ),
    BesideCase(
        "joined lines with a word replaced",
        before = "Buy milk\n\nand eggs too",
        sent = "Buy milk and eggs too",
        page = "Buy milk and ham too",
        undone = "Buy milk and ham too",
    ),
    BesideCase(
        "words put between added ones",
        before = "Buy",
        sent = "Buy milk",
        page = "Buy bread and milk",
        undone = "Buy bread and",
    ),
    BesideCase(
        "a word put between replaced ones",
        before = "Get idea",
        sent = "Get first draft",
        page = "Get first big draft",
        undone = "Get idea big",
    ),
    BesideCase(
        "a subpage turned into text and continued",
        before = "$TRIP",
        sent = "Trip notes here",
        page = "Trip notes here too",
        undone = "[Trip too](alldots://page/t1)",
    ),
    BesideCase(
        "a moved subpage renamed",
        before = "$TRIP\n\nEggs\n\nTea",
        sent = "Eggs\n\nTea\n\n$TRIP",
        page = "Eggs\n\nTea\n\n[Journey](alldots://page/t1)",
        undone = "[Journey](alldots://page/t1)\n\nEggs\n\nTea",
    ),
    BesideCase(
        "a moved list item ticked",
        before = "- [ ] Milk\n- [ ] Eggs\n- [ ] Tea",
        sent = "- [ ] Eggs\n- [ ] Tea\n- [ ] Milk",
        page = "- [ ] Eggs\n- [ ] Tea\n- [x] Milk",
        undone = "- [x] Milk\n- [ ] Eggs\n- [ ] Tea",
    ),
    BesideCase(
        "a deleted line written again",
        before = "Intro\n\nMine\n\nEnd",
        sent = "Intro\n\nEnd",
        page = "Intro\n\nMine\n\nEnd",
        undone = "Intro\n\nMine\n\nEnd",
    ),
    BesideCase(
        "a deleted subpage put back elsewhere",
        before = "Intro\n\n$TRIP\n\nEnd",
        sent = "Intro\n\nEnd",
        page = "Intro\n\nEnd\n\n[Journey](alldots://page/t1)",
        undone = "Intro\n\nEnd\n\n[Journey](alldots://page/t1)",
    ),
    BesideCase(
        "a changed line moved",
        before = "Plan\n\nMilk\n\nEggs",
        sent = "Plan the trip\n\nMilk\n\nEggs",
        page = "Milk\n\nEggs\n\nPlan the trip",
        undone = "Milk\n\nEggs\n\nPlan",
    ),
    BesideCase(
        "an added subpage renamed above a changed line",
        before = "Intro\n\nPack bags\n\nEnd",
        sent = "Intro\n\n$TRIP\n\nPack two bags\n\nEnd",
        page = "Intro\n\n[Journey](alldots://page/t1)\n\nPack two bags\n\nEnd",
        undone = "Intro\n\n[Journey](alldots://page/t1)\n\nPack bags\n\nEnd",
    ),
    BesideCase(
        "a line turned into a subpage that was renamed",
        before = "Intro\n\nPlan",
        sent = "Intro\n\n$TRIP",
        page = "Intro\n\n[Journey](alldots://page/t1)",
        undone = "Intro\n\n[Journey](alldots://page/t1)\n\nPlan",
    ),
    BesideCase(
        "a changed list item ticked under an added line",
        before = "- [ ] Milk",
        sent = "Shopping\n\n- [ ] Milk and eggs",
        page = "Shopping\n\n- [x] Milk and eggs",
        undone = "- [x] Milk",
    ),
    BesideCase(
        "a word put before a replaced one",
        before = "Buy milk today",
        sent = "Buy bread today",
        page = "Buy fresh bread today",
        undone = "Buy fresh milk today",
    ),
    BesideCase(
        "a replaced subpage put back elsewhere",
        before = "Intro\n\n$TRIP",
        sent = "Intro\n\nNotes",
        page = "Intro\n\nNotes\n\n[Journey](alldots://page/t1)",
        undone = "Intro\n\n[Journey](alldots://page/t1)",
    ),
    BesideCase(
        "a subpage moved and renamed and renamed again",
        before = "Eggs\n\n$TRIP",
        sent = "[Trip plan](alldots://page/t1)\n\nEggs",
        page = "[Journey](alldots://page/t1)\n\nEggs",
        undone = "Eggs\n\n[Journey](alldots://page/t1)",
    ),
)

/** What the writes of the note editor leave in the undo center. */
@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorUndoTest : NoteEditorTest() {
    private val undo = UndoCenter { TestDevice.signedIn }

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

    @Test fun `what one account wrote is not taken back for the next`() = runTest(dispatcher) {
        val vm = noteViewModel().also { runCurrent() }
        typed(vm, 1, "Second")
        vm.onAction(NoteEditorAction.SetTitle("Named"))
        settle()
        vm.close()
        val written = pages.markdown["p1"]
        val calls = pages.calls.toList()
        pages.signedIn = "other"
        repeat(2) {
            undo.undo()
            runCurrent()
        }
        assertEquals(written, pages.markdown["p1"])
        assertEquals(calls, pages.calls)
    }

    @Test fun `a write answered after another account signed in leaves no step`() = runTest(dispatcher) {
        val kinds = mutableListOf<UndoKind>()
        backgroundScope.launch { undo.recorded.collect { kinds += it } }
        val vm = noteViewModel().also { runCurrent() }
        val answers = List(2) { CompletableDeferred<Unit>() }
        pages.renameGate = answers[0]
        vm.onAction(NoteEditorAction.SetTitle("Named"))
        pages.replaceGate = answers[1]
        typed(vm, 1, "First draft")
        pages.signedIn = "other"
        answers.forEach { it.complete(Unit) }
        settle()
        assertEquals("rename p1 Named", pages.calls.single { it.startsWith("rename") })
        assertEquals(NOTE_PAGE.replace("First idea", "First draft"), pages.markdown["p1"])
        assertEquals(emptyList(), kinds)
        vm.close()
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

    @Test fun `undo and redo change only this person's blocks beside another member's`() = runTest(dispatcher) {
        BESIDE.forEach { case ->
            pages.put("p1", case.page)
            val step = UndoCenter { TestDevice.signedIn }
            NoteUndo(pages, step).written("p1", case.before, case.sent, pages.author())

            step.undo()
            runCurrent()
            assertEquals(case.undone, pages.markdown["p1"], "undo: ${case.name}")
            step.redo()
            runCurrent()

            assertEquals(case.page, pages.markdown["p1"], "redo: ${case.name}")
        }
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

    @Test fun `undo of a note too long to compare changes nothing and says so`() = runTest(dispatcher) {
        val failures = mutableListOf<FailureKind>()
        backgroundScope.launch { undo.failed.collect { failures += it } }
        val lines = List(LONG_NOTE_LINES) { "Line $it" }
        val sent = lines.joinToString("\n\n")
        val page = (listOf("Above by B") + lines + "Below by B").joinToString("\n\n")
        pages.put("p1", page)
        NoteUndo(pages, undo)
            .written("p1", before = sent.replace("Line 7\n", "Seven\n"), after = sent, author = pages.author())
        runCurrent()

        undo.undo()
        runCurrent()

        assertEquals(listOf(FailureKind.REJECTED), failures)
        assertEquals(emptyList(), pages.bases)
        assertEquals(page, pages.markdown["p1"])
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
        undo.redo()
        runCurrent()
        assertEquals("rename p1 Renamed", pages.calls.last { it.startsWith("rename") })
        assertEquals<List<String?>>(listOf("Trip", "Renamed", "Trip"), pages.renamedOver)
        vm.close()
    }

    @Test fun `a subpage is renamed to any title but its own`() = runTest(dispatcher) {
        pages.paths["p1"] = listOf(NotePathStep("p1", "Trip", "pages"))
        val vm = noteViewModel().also { runCurrent() }
        val shared = vm.state.value.title

        vm.onAction(NoteEditorAction.SetTitle("Trip"))
        runCurrent()
        assertEquals(emptyList(), pages.calls.filter { it.startsWith("rename") })

        vm.onAction(NoteEditorAction.SetTitle(shared))
        runCurrent()
        assertEquals(listOf("rename p1 $shared"), pages.calls.filter { it.startsWith("rename") })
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
