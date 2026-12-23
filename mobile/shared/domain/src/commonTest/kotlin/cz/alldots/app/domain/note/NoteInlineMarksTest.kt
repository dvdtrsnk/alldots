package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class NoteInlineMarksTest {

    private fun close(text: String, behind: String = ""): NoteChange? =
        NoteInlineMarks.close(listOf(block("a", text + behind)), NoteCaret("a", text.length))

    @Test fun `a closing mark formats the stretch it ends and the cursor goes behind it`() {
        val cases = mapOf(
            "**bold**" to InlineRun("bold", bold = true),
            "__bold__" to InlineRun("bold", bold = true),
            "*slant*" to InlineRun("slant", italic = true),
            "_slant_" to InlineRun("slant", italic = true),
            "~~gone~~" to InlineRun("gone", strike = true),
            "`code`" to InlineRun("code", code = true),
            "[text](https://a.cz)" to InlineRun("text", link = "https://a.cz"),
        )
        for ((typed, run) in cases) {
            val change = close("a $typed", behind = " b")
            assertEquals(listOf(InlineRun("a "), run, InlineRun(" b")), change?.blocks?.single()?.runs, typed)
            assertEquals(NoteCaret("a", 2 + run.text.length), change?.caret, typed)
        }
    }

    @Test fun `the formats inside a stretch stay and the marks go wherever they are`() {
        val runs = listOf(InlineRun("*a "), InlineRun("b", bold = true, link = "https://a.cz"), InlineRun("* c"))
        val change = NoteInlineMarks.close(listOf(NoteBlock("a", PageBlockType.TODO, runs = runs)), NoteCaret("a", 5))
        val slanted = InlineRun("b", bold = true, italic = true, link = "https://a.cz")
        assertEquals(listOf(InlineRun("a ", italic = true), slanted, InlineRun(" c")), change?.blocks?.single()?.runs)
    }

    @Test fun `marks that open nothing stay text`() {
        val texts = listOf(
            "2 * 3 *", "snake_case_", "** x **", "**", "****", "~x~", "**bold*", "[text](file:///a)", "(a)", "bold**",
            "[](https://a.cz)",
        )
        for (text in texts) assertNull(close(text), text)
        assertNull(close("**bold**x"))
        assertNull(close(""))
    }

    @Test fun `a page and code take no marks and in code only a back quote closes`() {
        val page = block("p", "**a**", PageBlockType.PAGE, pageId = "p1")
        val code = NoteBlock("a", PageBlockType.TEXT, runs = listOf(InlineRun("**a**", code = true)))
        assertNull(NoteInlineMarks.close(listOf(page), NoteCaret("p", 5)))
        assertNull(NoteInlineMarks.close(listOf(code), NoteCaret("a", 5)))
        val mixed = NoteBlock("a", PageBlockType.TEXT, runs = listOf(InlineRun("x "), InlineRun("*a*", code = true)))
        assertNull(NoteInlineMarks.close(listOf(mixed), NoteCaret("a", 5)))
        assertNull(NoteInlineMarks.close(listOf(mixed), NoteCaret("gone", 5)))
    }
}
