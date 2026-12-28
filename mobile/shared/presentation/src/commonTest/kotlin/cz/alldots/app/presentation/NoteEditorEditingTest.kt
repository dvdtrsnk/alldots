package cz.alldots.app.presentation

import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.note.NoteDocument
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class NoteEditorEditingTest : NoteEditorTest() {

    @Test fun `enter splits the block and puts the cursor at the start of the new one`() = runTest(dispatcher) {
        val vm = loaded()
        val request = vm.state.value.caretRequest
        vm.onAction(NoteEditorAction.Enter(vm.block(3).id, 2))
        assertEquals(listOf("Plan", "First idea", "one", "tw", "o"), vm.texts())
        assertEquals(NoteEditorBlockType.BULLET, vm.block(4).type)
        assertEquals(NoteEditorCaret(vm.block(4).id, 0), vm.state.value.caret)
        assertEquals(request + 1, vm.state.value.caretRequest)
        vm.close()
    }

    @Test fun `a typed Markdown prefix turns a text block into its type`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("[x] First idea"))))
        assertEquals(NoteEditorBlockType.TODO, vm.block(1).type)
        assertTrue(vm.block(1).done)
        assertEquals("First idea", vm.texts()[1])
        assertEquals(NoteEditorCaret(vm.block(1).id, 0), vm.state.value.caret)
        vm.close()
    }

    @Test fun `a typed closing mark formats its stretch and undo gives the marks back first`() = runTest(dispatcher) {
        val vm = loaded()
        val id = vm.block(1).id
        val typed = listOf(NoteEditorRun("a **b**"))
        vm.onAction(NoteEditorAction.SetRuns(id, typed, appliesPrefix = false))
        assertEquals(typed, vm.block(1).runs)
        vm.onAction(NoteEditorAction.SetRuns(id, typed, appliesPrefix = false, closesMarkAt = 7))
        assertEquals(listOf(NoteEditorRun("a "), NoteEditorRun("b", bold = true)), vm.block(1).runs)
        assertEquals(NoteEditorCaret(id, 3), vm.state.value.caret)
        vm.onAction(NoteEditorAction.Undo)
        assertEquals("a **b**", vm.texts()[1])
        vm.onAction(NoteEditorAction.Undo)
        assertEquals("First idea", vm.texts()[1])
        vm.close()
    }

    @Test fun `text pasted up to another place replaces what is between as one edit`() = runTest(dispatcher) {
        val vm = loaded()
        val end = NoteEditorCaret(vm.block(3).id, 1)
        vm.onAction(NoteEditorAction.Paste(vm.block(1).id, 5, "x\n- y", end))
        assertEquals(listOf("Plan", "Firstx", "ywo"), vm.texts())
        assertEquals(NoteEditorBlockType.BULLET, vm.block(2).type)
        assertEquals(NoteEditorCaret(vm.block(2).id, 1), vm.state.value.caret)
        vm.onAction(NoteEditorAction.Undo)
        assertEquals(listOf("Plan", "First idea", "one", "two"), vm.texts())
        vm.close()
    }

    @Test fun `the blocks read from pasted text are of the type they are pasted into`() {
        val into = NoteEditorBlock("a", NoteEditorBlockType.TODO, 0, false, emptyList(), null, null)
        val read = NoteTextReader.read("one\n**two**", into, keepsFormats = true)
        assertEquals(listOf(NoteEditorBlockType.TODO, NoteEditorBlockType.TODO), read.map { it.type })
        assertEquals(listOf(NoteEditorRun("two", bold = true)), read[1].runs)
        val alone = NoteTextReader.read("**one**\n- two", null, keepsFormats = false)
        assertEquals(listOf(NoteEditorBlockType.TEXT, NoteEditorBlockType.BULLET), alone.map { it.type })
        assertEquals(listOf(NoteEditorRun("**one**")), alone[0].runs)
    }

    @Test fun `a format without a word around the cursor waits for the next typed text`() = runTest(dispatcher) {
        val vm = loaded()
        val received = effects(vm)
        vm.onAction(NoteEditorAction.ToggleMark(vm.block(1).id, 5, 5, NoteEditorMark.BOLD))
        runCurrent()
        assertEquals(listOf<NoteEditorEffect>(NoteEditorEffect.PendingMark(NoteEditorMark.BOLD)), received)
        vm.onAction(NoteEditorAction.ToggleMark(vm.block(1).id, 2, 2, NoteEditorMark.BOLD))
        runCurrent()
        assertEquals(NoteEditorRun("First", bold = true), vm.block(1).runs.first())
        assertEquals(1, received.size)
        vm.close()
    }

    @Test fun `a link without a selection inserts its address and an existing link only changes it`() =
        runTest(dispatcher) {
            val vm = loaded()
            vm.onAction(NoteEditorAction.SetLink(vm.block(1).id, 0, 0, "alldots.cz"))
            assertEquals(NoteEditorRun("https://alldots.cz", link = "https://alldots.cz"), vm.block(1).runs.first())
            vm.onAction(NoteEditorAction.SetLink(vm.block(1).id, 3, 3, "https://other.cz"))
            assertEquals(NoteEditorRun("https://alldots.cz", link = "https://other.cz"), vm.block(1).runs.first())
            vm.onAction(NoteEditorAction.SetLink(vm.block(1).id, 3, 3, null))
            assertEquals(listOf(NoteEditorRun("https://alldots.czFirst idea")), vm.block(1).runs)
            vm.close()
        }

    @Test fun `a block becomes a subpage on the server and an empty one opens with its title focused`() =
        runTest(dispatcher) {
            val vm = loaded()
            val received = effects(vm)
            vm.onAction(NoteEditorAction.MakeSubpage(vm.block(1).id))
            assertTrue(vm.state.value.working)
            runCurrent()
            assertEquals(listOf("info p1", "read p1", "info p1", "subpage p1 s1", "info p1", "read p1"), pages.calls)
            assertEquals(NoteEditorBlockType.PAGE, vm.block(1).type)
            assertEquals("made-1", vm.block(1).pageId)
            assertTrue(received.isEmpty())
            vm.onAction(NoteEditorAction.TapBelow)
            vm.onAction(NoteEditorAction.MakeSubpage(vm.block(4).id))
            runCurrent()
            assertEquals(listOf<NoteEditorEffect>(NoteEditorEffect.OpenPage("made-4", "", focusTitle = true)), received)
            assertEquals(false, vm.state.value.working)
            vm.close()
        }

    @Test fun `the only block of a page nobody wrote on becomes a subpage`() = runTest(dispatcher) {
        pages.put("p2", "")
        val vm = loaded(NoteEditorSource.Page("p2", titleEditable = true))
        val received = effects(vm)
        vm.onAction(NoteEditorAction.MakeSubpage(vm.block(0).id))
        runCurrent()
        assertNull(vm.state.value.problem)
        assertEquals(NoteEditorBlockType.PAGE, vm.block(0).type)
        assertEquals(listOf<NoteEditorEffect>(NoteEditorEffect.OpenPage("made-0", "", focusTitle = true)), received)
        vm.close()
    }

    @Test fun `the chosen block becomes the subpage after the write before it merged a block in above`() =
        runTest(dispatcher) {
            val vm = loaded()
            val received = effects(vm)
            pages.writeAnswer = { _, markdown -> PageWrite.Merged("\"v2\"", "From B\n\n$markdown") }
            vm.onAction(NoteEditorAction.SetRuns(vm.block(1).id, listOf(NoteEditorRun("Chosen"))))
            vm.onAction(NoteEditorAction.MakeSubpage(vm.block(1).id))
            runCurrent()

            assertEquals(listOf("From B", "Plan", "Chosen", "one", "two"), vm.texts())
            assertEquals(listOf(null, null, "made-2", null, null), vm.state.value.blocks.map { it.pageId })
            assertTrue(received.isEmpty())

            pages.writeAnswer = { _, markdown -> PageWrite.Merged("\"v4\"", "Also B\n\n$markdown") }
            vm.onAction(NoteEditorAction.TapBelow)
            vm.onAction(NoteEditorAction.MakeSubpage(vm.block(5).id))
            runCurrent()

            assertEquals(listOf<NoteEditorEffect>(NoteEditorEffect.OpenPage("made-6", "", focusTitle = true)), received)
            assertNull(vm.state.value.problem)
            vm.close()
        }

    @Test fun `on a page changed elsewhere no block becomes a subpage and the page is shown as it is now`() =
        runTest(dispatcher) {
            val changed = listOf(
                "First idea\n\n# Plan\n\n- one\n- two",
                "# Plan\n\nReplaced\n\n- one\n- two",
                "# Plan\n\n> First idea\n\n- one\n- two",
                "# Plan\n\n[First idea](alldots://page/t1)\n\n- one\n- two",
            )
            for (page in changed) {
                pages.put("p1", NOTE_PAGE)
                val vm = loaded()
                pages.put("p1", page)
                vm.onAction(NoteEditorAction.MakeSubpage(vm.block(1).id))
                runCurrent()

                assertEquals(emptyList(), pages.calls.filter { it.startsWith("subpage") })
                assertEquals(page, pages.markdown["p1"])
                assertEquals(NoteDocument.read(page) { "x" }.map { it.plainText }, vm.texts())
                assertEquals(NoteEditorProblem.RELOADED, vm.state.value.problem)
                assertFalse(vm.state.value.working)
                vm.close()
            }
        }

    @Test fun `an empty block whose subpage the answer does not name opens nothing`() = runTest(dispatcher) {
        val vm = loaded()
        val received = effects(vm)
        pages.subpageUnnamed = true
        vm.onAction(NoteEditorAction.TapBelow)
        vm.onAction(NoteEditorAction.MakeSubpage(vm.block(4).id))
        runCurrent()

        assertEquals("made-4", vm.block(4).pageId)
        assertTrue(received.isEmpty())
        vm.close()
    }

    @Test fun `copies of a subpage and of text land after the last chosen block`() = runTest(dispatcher) {
        pages.put("p1", "[Trip](alldots://page/t1)\n\nPack\n\nEnd")
        val vm = loaded()
        vm.onAction(NoteEditorAction.Duplicate(listOf(vm.block(0).id, vm.block(1).id)))
        runCurrent()
        assertEquals(listOf("Trip", "Pack", "Pack", "Trip (kopie)", "End"), vm.texts())
        assertEquals("t1-copy", vm.block(3).pageId)
        settle()
        assertTrue(pages.markdown.getValue("p1").contains("Pack\n\n[Trip (kopie)](alldots://page/t1-copy)\n\nEnd"))
        vm.close()
    }

    @Test fun `a page block opens its subpage and the page title is renamed on the server`() = runTest(dispatcher) {
        pages.put("p1", "[Trip](alldots://page/t1)")
        val vm = loaded()
        val received = effects(vm)
        vm.onAction(NoteEditorAction.OpenPage(vm.block(0).id))
        runCurrent()
        assertEquals(listOf<NoteEditorEffect>(NoteEditorEffect.OpenPage("t1", "Trip", focusTitle = false)), received)
        vm.onAction(NoteEditorAction.SetTitle("Renamed"))
        runCurrent()
        assertEquals("rename p1 Renamed", pages.calls.last())
        assertEquals("Renamed", vm.state.value.title)
        vm.close()
    }

    @Test fun `a block is never made a page by a change of type`() = runTest(dispatcher) {
        val vm = loaded()
        val before = vm.state.value.blocks
        vm.onAction(NoteEditorAction.SetType(listOf(vm.block(1).id), NoteEditorBlockType.PAGE))
        vm.onAction(NoteEditorAction.ToggleType(listOf(vm.block(1).id), NoteEditorBlockType.PAGE))
        assertEquals(before, vm.state.value.blocks)
        vm.onAction(NoteEditorAction.SetType(listOf(vm.block(1).id), NoteEditorBlockType.QUOTE))
        assertEquals(NoteEditorBlockType.QUOTE, vm.block(1).type)
        vm.close()
    }

    @Test fun `clearing the format of a selection leaves it plain`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(NoteEditorAction.ToggleMark(vm.block(1).id, 0, 5, NoteEditorMark.BOLD))
        vm.onAction(NoteEditorAction.ClearFormat(vm.block(1).id, 0, 10))
        assertEquals(listOf(NoteEditorRun("First idea")), vm.block(1).runs)
        vm.close()
    }

    @Test fun `a selection takes a colour a highlight an underline and a strike and they are written`() =
        runTest(dispatcher) {
            val vm = loaded()
            val id = vm.block(1).id
            vm.onAction(NoteEditorAction.SetColor(id, 0, 5, NoteEditorColor.RED))
            vm.onAction(NoteEditorAction.SetHighlight(id, 0, 5, NoteEditorColor.YELLOW))
            vm.onAction(NoteEditorAction.ToggleMark(id, 0, 5, NoteEditorMark.UNDERLINE))
            vm.onAction(NoteEditorAction.ToggleMark(id, 0, 5, NoteEditorMark.STRIKE))
            val styled = NoteEditorRun(
                "First",
                strike = true,
                underline = true,
                color = NoteEditorColor.RED,
                highlight = NoteEditorColor.YELLOW,
            )
            assertEquals(listOf(styled, NoteEditorRun(" idea")), vm.block(1).runs)
            settle()
            val written = "<span data-color=\"red\"><mark data-color=\"yellow\"><u>~~First~~</u></mark></span> idea"
            assertTrue(pages.markdown.getValue("p1").contains(written))
            vm.onAction(NoteEditorAction.SetColor(id, 0, 5, null))
            assertEquals(null, vm.block(1).runs.first().color)
            vm.close()
        }

    @Test fun `a heading becomes a toggle heading and a toggle block keeps no toggle flag`() = runTest(dispatcher) {
        val vm = loaded()
        vm.onAction(NoteEditorAction.SetType(listOf(vm.block(0).id), NoteEditorBlockType.H1, toggle = true))
        assertTrue(vm.block(0).toggle)
        vm.onAction(NoteEditorAction.SetType(listOf(vm.block(1).id), NoteEditorBlockType.TOGGLE, toggle = true))
        assertEquals(NoteEditorBlockType.TOGGLE, vm.block(1).type)
        assertEquals(false, vm.block(1).toggle)
        settle()
        val heading = "<!-- alldots:block type=h1 indent=0 toggle=true -->\n# Plan"
        assertTrue(pages.markdown.getValue("p1").startsWith(heading))
        vm.close()
    }

    @Test fun `deleting the last block leaves one empty text block`() = runTest(dispatcher) {
        pages.put("p1", "Only")
        val vm = loaded()
        vm.onAction(NoteEditorAction.Delete(listOf(vm.block(0).id)))
        assertEquals(listOf(NoteEditorBlockType.TEXT), vm.state.value.blocks.map { it.type })
        assertEquals(listOf(""), vm.texts())
        vm.close()
    }

    @Test fun `three back quotes typed into an empty block make what is typed next code`() = runTest(dispatcher) {
        val vm = loaded()
        val id = vm.block(1).id
        val fence = listOf(NoteEditorRun("```"))
        vm.onAction(NoteEditorAction.SetRuns(id, fence, appliesPrefix = false))
        assertEquals("```", vm.texts()[1])
        vm.onAction(NoteEditorAction.SetRuns(id, fence, appliesPrefix = false, closesMarkAt = 3))
        runCurrent()
        assertEquals("", vm.texts()[1])
        assertEquals(NoteEditorCaret(id, 0), vm.state.value.caret)
        assertEquals(NoteEditorMark.CODE, vm.state.value.caretMark)
        vm.onAction(NoteEditorAction.SetRuns(id, listOf(NoteEditorRun("let a", code = true)), appliesPrefix = false))
        assertTrue(vm.block(1).isCode)
        vm.onAction(NoteEditorAction.SetRuns(id, listOf(NoteEditorRun("a"), NoteEditorRun("b", code = true))))
        assertFalse(vm.block(1).isCode)
        vm.close()
    }

    @Test fun `text moved to another block goes there as one edit`() = runTest(dispatcher) {
        val vm = loaded()
        val (from, to) = vm.block(1).id to vm.block(3).id
        val moved = vm.block(1).copy(runs = listOf(NoteEditorRun("First ")))
        vm.onAction(
            NoteEditorAction.MoveRange(
                NoteEditorCaret(from, 0),
                NoteEditorCaret(from, 6),
                NoteEditorCaret(to, 3),
                listOf(moved),
            ),
        )
        assertEquals(listOf("Plan", "idea", "one", "twoFirst "), vm.texts())
        assertEquals(to, vm.state.value.caret?.blockId)
        vm.onAction(NoteEditorAction.Undo)
        assertEquals(listOf("Plan", "First idea", "one", "two"), vm.texts())
        vm.close()
    }
}
