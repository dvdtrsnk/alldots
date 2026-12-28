package cz.alldots.app.domain.note

import cz.alldots.app.domain.PageBlockType
import kotlin.test.Test
import kotlin.test.assertEquals

class NoteOutlineTest {

    /** Blocks named by letters; a `^` makes a toggle and each `>` a level. */
    private fun note(vararg lines: String) = lines.map { line ->
        val name = line.filter { it.isLetter() }
        val type = if ('^' in line) PageBlockType.TOGGLE else PageBlockType.BULLET
        block(name, name, type, indent = line.count { it == '>' })
    }

    private fun shown(blocks: List<NoteBlock>, vararg folded: String) =
        NoteOutline.rows(blocks, folded.toSet()).map { blocks[it.index].id }

    private fun hinted(blocks: List<NoteBlock>, vararg folded: String) =
        NoteOutline.rows(blocks, folded.toSet()).filter { it.showsEmptyHint }.map { blocks[it.index].id }

    @Test fun `closed toggles hide what is under them and open empty ones say so`() {
        val blocks = note("^a", ">^b", ">>c", "d", "^e")
        assertEquals(listOf("a", "d", "e"), shown(blocks, "a"))
        assertEquals(listOf("a", "b", "d", "e"), shown(blocks, "b"))
        assertEquals(blocks.map { it.id }, shown(blocks, "d"))
        assertEquals(listOf("e"), hinted(blocks))
        assertEquals(emptyList(), hinted(blocks, "e"))
        assertEquals(listOf("a", "b", "e"), blocks.filter(NoteToggles::folds).map { it.id })
    }

    @Test fun `a shown block knows where what is under it ends`() {
        val blocks = note("^a", ">^b", ">>c", ">d", "e")
        assertEquals(listOf(4, 3, 3, 4, 5), NoteOutline.rows(blocks, emptySet()).map { it.end })
        assertEquals(listOf(3, 2, 3, 4), NoteOutline.rows(blocks, setOf("b")).map { it.end })
    }

    @Test fun `a block is shown by opening the toggles over it`() {
        val blocks = note("^a", ">^b", ">>c", "^d")
        assertEquals(setOf("d"), NoteOutline.revealing(blocks, "c", setOf("a", "b", "d")))
        assertEquals(setOf("b"), NoteOutline.revealing(blocks, "b", setOf("a", "b")))
        assertEquals(setOf("a"), NoteOutline.revealing(blocks, "gone", setOf("a")))
    }

    @Test fun `blocks go with what is under them`() {
        val blocks = note("a", ">b", ">>c", "d", ">e")
        assertEquals(listOf("a", "b", "c"), NoteOutline.withChildren(blocks, setOf("a")))
        assertEquals(listOf("b", "c", "d", "e"), NoteOutline.withChildren(blocks, setOf("d", "b", "c")))
    }

    @Test fun `blocks are indented under the block above them or not at all`() {
        val blocks = note("a", ">b", ">>c", "d", ">e")
        assertEquals(emptyList(), NoteOutline.shiftable(blocks, setOf("a"), 1))
        assertEquals(emptyList(), NoteOutline.shiftable(blocks, setOf("b"), 1))
        assertEquals(listOf("d", "e"), NoteOutline.shiftable(blocks, setOf("d"), 1))
        assertEquals(emptyList(), NoteOutline.shiftable(blocks, emptySet(), 1))
    }

    @Test fun `blocks are outdented with what is under them and never out of their toggle`() {
        val list = note("a", ">b", ">>c")
        assertEquals(emptyList(), NoteOutline.shiftable(list, setOf("a", "b"), -1))
        assertEquals(listOf("b", "c"), NoteOutline.shiftable(list, setOf("b"), -1))
        val toggles = note("^t", ">a", ">>b", ">>^u", ">>>c", ">>>>d", "e", ">f")
        for (kept in listOf("a", "c")) assertEquals(emptyList(), NoteOutline.shiftable(toggles, setOf(kept), -1), kept)
        assertEquals(listOf("b", "u", "c", "d", "f"), NoteOutline.shiftable(toggles, setOf("b", "u", "f"), -1))
        assertEquals(listOf("d", "f"), NoteOutline.shiftable(toggles, setOf("d", "f"), -1))
        assertEquals(listOf("f"), NoteOutline.shiftable(toggles, setOf("a", "f"), -1))
    }

    @Test fun `dropped blocks take a level between their neighbours`() {
        val blocks = note("a", ">b", "^t", ">x", "z")
        fun levels(target: Int, vararg folded: String) =
            NoteOutline.dropLevels(blocks, folded.toSet(), target, setOf("z"))
        assertEquals(0..0, levels(0))
        assertEquals(1..1, levels(1))
        assertEquals(0..2, levels(2))
        // Right under an open toggle a block goes inside it, under a closed one also beside it.
        assertEquals(1..1, levels(3))
        assertEquals(0..1, levels(3, "t"))
        assertEquals(0..2, levels(5))
        val empty = note("^t", "z")
        assertEquals(1..1, NoteOutline.dropLevels(empty, emptySet(), 1, setOf("z")))
        val deepest = listOf(block("d", "d", indent = NOTE_MAX_INDENT), block("z", "z"))
        assertEquals(0..NOTE_MAX_INDENT, NoteOutline.dropLevels(deepest, emptySet(), 1, setOf("z")))
    }
}
