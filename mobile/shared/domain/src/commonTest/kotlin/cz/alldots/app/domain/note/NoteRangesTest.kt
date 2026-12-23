package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType
import kotlin.test.Test
import kotlin.test.assertEquals

class NoteRangesTest {
    private val note = listOf(
        block("a", "Alpha", PageBlockType.BULLET),
        block("p", "Sub", PageBlockType.PAGE, pageId = "sub"),
        block("b", "Beta", PageBlockType.H1),
        block("c", "Gamma"),
    )

    private fun replace(
        from: NoteCaret,
        to: NoteCaret,
        vararg inserted: NoteBlock,
        blocks: List<NoteBlock> = note,
    ): NoteChange = NoteRanges.replace(blocks, from, to, inserted.toList(), TestIds().newId)

    @Test fun `deleting across blocks joins the two ends in the first and takes what is between`() {
        val change = replace(NoteCaret("a", 2), NoteCaret("c", 3))
        assertEquals(listOf("a:bullet:0:Alma"), change.blocks.shape())
        assertEquals(NoteCaret("a", 2), change.caret)
    }

    @Test fun `typing over a selection keeps the formatting around it`() {
        val bold = NoteBlock("a", PageBlockType.TEXT, runs = listOf(InlineRun("one "), InlineRun("two", bold = true)))
        val change = replace(NoteCaret("a", 1), NoteCaret("a", 5), block("x", "!"), blocks = listOf(bold))
        assertEquals(listOf(InlineRun("o!"), InlineRun("wo", bold = true)), change.blocks.single().runs)
        assertEquals(NoteCaret("a", 2), change.caret)
    }

    @Test fun `a page block is kept whole at the edge of the stretch and goes when the stretch covers it`() {
        val cases = listOf(
            // The stretch ends in front of the page block.
            Triple(NoteCaret("a", 5), NoteCaret("p", 0), listOf("a", "p", "b", "c")),
            // It starts behind the page block, whose text nothing joins.
            Triple(NoteCaret("p", 3), NoteCaret("b", 0), listOf("a", "p", "b", "c")),
            Triple(NoteCaret("p", 0), NoteCaret("b", 0), listOf("a", "b", "c")),
            Triple(NoteCaret("a", 5), NoteCaret("p", 3), listOf("a", "b", "c")),
        )
        cases.forEach { (from, to, left) ->
            assertEquals(left, replace(from, to).blocks.map { it.id }, "$from..$to")
        }
    }

    @Test fun `a note whose every block is taken keeps an empty line`() {
        val page = listOf(block("p", "Sub", PageBlockType.PAGE, pageId = "sub"))
        val change = replace(NoteCaret("p", 0), NoteCaret("p", 3), blocks = page)
        assertEquals(listOf("n1:text:0:"), change.blocks.shape())
        assertEquals(NoteCaret("n1", 0), change.caret)
    }

    @Test fun `blocks pasted inside a text split it and count their indent from it`() {
        val nested = listOf(block("a", "Alpha", PageBlockType.BULLET, indent = 1))
        val change = replace(
            NoteCaret("a", 2),
            NoteCaret("a", 3),
            block("x", "one"),
            block("y", "two", PageBlockType.TODO, indent = 1, done = true),
            blocks = nested,
        )
        assertEquals(listOf("a:bullet:1:Alone", "n2:todo:2:twoha"), change.blocks.shape())
        assertEquals(NoteCaret("n2", 3), change.caret)
    }

    @Test fun `a block pasted into an empty line gives it its type and into an empty bullet only its text`() {
        val line = replace(
            NoteCaret("e", 0), NoteCaret("e", 0), block("x", "Title", PageBlockType.H2), blocks = listOf(block("e")),
        )
        assertEquals(listOf("e:h2:0:Title"), line.blocks.shape())
        val bullet = replace(
            NoteCaret("e", 0),
            NoteCaret("e", 0),
            block("x", "text"),
            blocks = listOf(block("e", type = PageBlockType.BULLET)),
        )
        assertEquals(listOf("e:bullet:0:text"), bullet.blocks.shape())
    }

    @Test fun `a pasted page block stays one only when the note does not hold its page`() {
        val moved = block("x", "Other", PageBlockType.PAGE, pageId = "other")
        val copied = block("x", "Sub", PageBlockType.PAGE, pageId = "sub")
        assertEquals("page", replace(NoteCaret("c", 5), NoteCaret("c", 5), moved).blocks[4].type.name.lowercase())
        assertEquals("GammaSub", replace(NoteCaret("c", 5), NoteCaret("c", 5), copied).blocks[3].plainText)
    }

    @Test fun `a stretch the note does not hold changes nothing`() {
        assertEquals(note, replace(NoteCaret("c", 1), NoteCaret("a", 1)).blocks)
        assertEquals(note, replace(NoteCaret("gone", 1), NoteCaret("a", 1)).blocks)
    }

    @Test fun `plain text over a selection is pasted by the rules of pasting at the cursor`() {
        val text = "one\r\n# two\u2028three"
        val change = NotePaste.replace(note, NoteCaret("a", 2), NoteCaret("c", 3), text, TestIds().newId)
        assertEquals(listOf("Alone", "two", "threema"), change.blocks.map { it.plainText })
        assertEquals(
            listOf(PageBlockType.BULLET, PageBlockType.H1, PageBlockType.BULLET),
            change.blocks.map { it.type },
        )
        assertEquals(NoteCaret(change.blocks[2].id, 5), change.caret)
        val bold = listOf(NoteBlock("a", PageBlockType.TEXT, runs = listOf(InlineRun("bold", bold = true))))
        val single = NotePaste.replace(bold, NoteCaret("a", 1), NoteCaret("a", 3), "*x*", TestIds().newId)
        assertEquals(listOf(InlineRun("b*x*d", bold = true)), single.blocks.single().runs)
    }

    @Test fun `plain text pasted into code or over a page block`() {
        val code = listOf(NoteBlock("a", PageBlockType.TEXT, runs = listOf(InlineRun("ab", code = true))))
        val inCode = NotePaste.replace(code, NoteCaret("a", 1), NoteCaret("a", 1), "1\n- 2", TestIds().newId)
        assertEquals(listOf(InlineRun("a1\n- 2b", code = true)), inCode.blocks.single().runs)
        assertEquals(NoteCaret("a", 6), inCode.caret)
        val overPage = NotePaste.replace(note, NoteCaret("p", 0), NoteCaret("p", 3), "x\ny", TestIds().newId)
        assertEquals(listOf("Alpha", "x", "y", "Beta", "Gamma"), overPage.blocks.map { it.plainText })
    }
}
