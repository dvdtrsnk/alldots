package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

private const val TEAL = "Mind the <span data-color=\"teal\">teal</span> note"

private fun note(vararg blocks: String) = blocks.joinToString("\n\n")

private const val EMPTY_LINE = "<!-- alldots:block id=e1 type=text indent=0 -->"

class NoteMergeTest {
    @Test fun `blocks only one side changed take that side`() {
        val base = note("A", "B", "C")
        val changed = note("A", "B changed", "C")
        assertEquals(changed, NoteMerge.merge(base, changed, base))
        assertEquals(changed, NoteMerge.merge(base, base, changed))
    }

    @Test fun `different blocks changed on each side both stay`() {
        assertEquals(
            note("A changed", "B", "C changed"),
            NoteMerge.merge(note("A", "B", "C"), note("A changed", "B", "C"), note("A", "B", "C changed")),
        )
    }

    @Test fun `a block both sides changed the same way is taken once`() {
        val changed = note("A", "B changed")
        assertEquals(changed, NoteMerge.merge(note("A", "B"), changed, changed))
    }

    @Test fun `different words of one block both stay`() {
        assertEquals(
            "The quick brown fox jumps high",
            NoteMerge.merge("The quick fox jumps", "The quick brown fox jumps", "The quick fox jumps high"),
        )
    }

    @Test fun `two texts typed into one empty block become two blocks with the local one first`() {
        val empty = "<!-- alldots:block id=e1 type=text indent=0 -->"
        assertEquals(
            note("A", "From here", "From there"),
            NoteMerge.merge(note("A", empty), note("A", "From here"), note("A", "From there")),
        )
    }

    @Test fun `the same text typed into one empty block on both sides is taken once`() {
        val empty = "<!-- alldots:block id=e1 type=text indent=0 -->"
        assertEquals(note("A", "Same"), NoteMerge.merge(note("A", empty), note("A", "Same"), note("A", "Same")))
    }

    @Test fun `both sides rewriting the same words keep the local words and then the remote ones`() {
        assertEquals("Call JimKay", NoteMerge.merge("Call Bob", "Call Jim", "Call Kay"))
    }

    @Test fun `the rest of a line one side moved to a new one is not doubled by what the other wrote behind it`() {
        assertEquals(note("four B1", "B0"), NoteMerge.merge("four B0", note("four", "B0"), "four B0 B1"))
        assertEquals(
            note("oneKRTL1 B1", "B0 KRTL2"),
            NoteMerge.merge("one B0", note("oneKRTL1", "B0 KRTL2"), "one B0 B1").replace("&#x20;", ""),
        )
        assertEquals("four K B1", NoteMerge.merge("four B0", "four K", "four B0 B1"))
    }

    @Test fun `a line one side wrote into at two places is still the line the other side went on with`() {
        assertEquals(
            "fourB1 KRTL0KRTL1 B3",
            NoteMerge.merge("fourKRTL0", "fourKRTL0KRTL1", "fourB1 KRTL0 B3"),
        )
        assertEquals(
            note("fourB1 KRTL0KRTL1 B3", "New"),
            NoteMerge.merge("fourKRTL0", note("fourKRTL0KRTL1", "New"), "fourB1 KRTL0 B3"),
        )
    }

    @Test fun `a line split at a space is the line the other side went on with`() {
        val split = NoteMerge.merge("two K0", "two K0K1", note("two B1", "&#x20;K0 B2"))
        assertEquals(1, split.split("K1").size - 1)
        assertEquals(1, split.split("K0").size - 1, split)
    }

    @Test fun `a text written in place of one the other side took away stays whole`() {
        assertEquals("a0ax", NoteMerge.merge("row0", "a0ax", EMPTY_LINE))
        assertEquals("a0ax", NoteMerge.merge("row0", EMPTY_LINE, "a0ax"))
    }

    @Test fun `lines each side wrote around a changed one keep their words whole`() {
        val base = note("row0", "row1")
        assertEquals(
            note("KRTL", "row0 B1", "row1"),
            NoteMerge.merge(base, note("KRTL", "row0", "row1"), note("row0 B1", "row1")),
        )
        assertEquals(
            note("row0 K1", "KRTL", "row1 B1"),
            NoteMerge.merge(base, note("row0 K1", "KRTL", "row1"), note("row0", "row1 B1")),
        )
    }

    @Test fun `typing an editor held back is kept beside what reached its line meanwhile`() {
        fun runs(text: String) = listOf(InlineRun(text)).filter { text.isNotEmpty() }
        assertEquals(runs("two K B"), NoteMerge.runs(runs("two"), runs("two K"), runs("two B")))
        assertEquals(runs("two K"), NoteMerge.runs(runs("two"), runs("two K"), runs("two")))
        assertEquals(runs("K"), NoteMerge.runs(emptyList(), runs("K"), emptyList()))
    }

    @Test fun `characters keep their inline style`() {
        assertEquals("Hi **world**", NoteMerge.merge("Hello world", "Hello **world**", "Hi world"))
    }

    @Test fun `a character outside the basic plane stays whole`() {
        assertEquals("😁!", NoteMerge.merge("😀", "😁", "😀!"))
        assertEquals("Hi 😁😂", NoteMerge.merge("Hi 😀", "Hi 😁", "Hi 😂"))
    }

    @Test fun `a block deleted on one side and changed on the other keeps the change`() {
        val base = note("A", "B", "C")
        val changed = note("A", "B changed", "C")
        assertEquals(changed, NoteMerge.merge(base, note("A", "C"), changed))
        assertEquals(changed, NoteMerge.merge(base, changed, note("A", "C")))
    }

    @Test fun `a block deleted on one side and kept on the other is deleted`() {
        assertEquals(note("A", "C"), NoteMerge.merge(note("A", "B", "C"), note("A", "C"), note("A", "B", "C")))
    }

    @Test fun `blocks both sides added are kept with the local ones first`() {
        assertEquals(note("A", "Mine", "Theirs"), NoteMerge.merge("A", note("A", "Mine"), note("A", "Theirs")))
        assertEquals(note("A", "Same"), NoteMerge.merge("A", note("A", "Same"), note("A", "Same")))
    }

    @Test fun `a block both sides added beside a block both changed is kept once`() {
        assertEquals(
            note("A", "B12", "X"),
            NoteMerge.merge(note("A", "B"), note("A", "B1", "X"), note("A", "B2", "X")),
        )
    }

    @Test fun `a block one side changed is not mixed with one the other side added in front of it`() {
        val base = note("A", "Konec")
        val page = "[Podstranka](alldots://page/t1)"
        assertEquals(note("A", page, "Konec!"), NoteMerge.merge(base, note("A", "Konec!"), note("A", page, "Konec")))
        assertEquals(note("A", page, "Konec!"), NoteMerge.merge(base, note("A", page, "Konec"), note("A", "Konec!")))
        assertEquals(note("A", "New", "Kone"), NoteMerge.merge(base, note("A", "Kone"), note("A", "New", "Konec")))
    }

    @Test fun `a block one side deleted in front of another keeps the other side's change of each`() {
        assertEquals(note("P two", "Q two"), NoteMerge.merge(note("P", "Q"), "Q", note("P two", "Q two")))
    }

    @Test fun `a block both sides changed takes each field from the side that changed it`() {
        assertEquals("# Idea two", NoteMerge.merge("Idea", "# Idea", "Idea two"))
        assertEquals("- [x] Task list", NoteMerge.merge("- [ ] Task", "- [ ] Task list", "- [x] Task"))
    }

    @Test fun `a field both sides changed takes the local value`() {
        assertEquals("# Idea!?", NoteMerge.merge("Idea", "# Idea!", "## Idea?"))
    }

    @Test fun `blank notes hold no block`() {
        assertEquals("", NoteMerge.merge("", "", ""))
        assertEquals("Mine", NoteMerge.merge("", "Mine", ""))
        assertEquals(note("Mine", "Theirs"), NoteMerge.merge("", "Mine", "Theirs"))
        assertEquals("", NoteMerge.merge("Base", "", "Base"))
        assertEquals("Base changed", NoteMerge.merge("Base", "", "Base changed"))
    }

    @Test fun `a block taken unchanged keeps the lines its side had`() {
        val base = note(TEAL, "Second")
        assertEquals(note(TEAL, "Second edited"), NoteMerge.merge(base, note(TEAL, "Second edited"), base))
        assertEquals(note(TEAL, "Second edited"), NoteMerge.merge(base, base, note(TEAL, "Second edited")))
    }

    @Test fun `blocks too many to compare take the local side`() {
        val count = 2001
        val local = note(*Array(count) { "local $it" })
        val merged = NoteMerge.merge(note(*Array(count) { "base $it" }), local, note(*Array(count) { "remote $it" }))
        assertEquals(local, merged)
    }

    @Test fun `a text too long to compare takes the local side`() {
        val start = "s".repeat(4000)
        val local = start + "b".repeat(2001)
        assertEquals(local, NoteMerge.merge(start + "a".repeat(2001), local, start + "c".repeat(2001)))
    }

    @Test fun `a text just short enough to compare is merged`() {
        val start = "s".repeat(4000)
        val (base, local, remote) = listOf("a", "b", "c").map { it.repeat(1999) }
        assertEquals(start + local + remote, NoteMerge.merge(start + base, start + local, start + remote))
    }

    @Test fun `adopting keeps the ids of the blocks held unchanged and the lines they are written with`() {
        val previous = NoteDocument.parse(note(TEAL, "B", "C"), TestIds().newId).blocks
        var next = 0
        val read = NoteDocument.parse(note(TEAL, "C", "D")) { "m${++next}" }
        val adopted = NoteMerge.adopt(previous, read)
        assertEquals(listOf("n1", "n3", "m3"), adopted.blocks.map { it.id })
        assertEquals(note(TEAL, "C", "D"), NoteDocument.markdown(adopted.blocks, adopted.source))
    }

    @Test fun `a block changed in place keeps its id between unchanged blocks and after the last one`() {
        val previous = NoteDocument.parse(note(TEAL, "B", "C", "D"), TestIds().newId).blocks
        var next = 0
        val read = NoteDocument.parse(note(TEAL, "B changed", "C", "D changed")) { "m${++next}" }
        val adopted = NoteMerge.adopt(previous, read)
        assertEquals(listOf("n1", "n2", "n3", "n4"), adopted.blocks.map { it.id })
        assertEquals(note(TEAL, "B changed", "C", "D changed"), NoteDocument.markdown(adopted.blocks, adopted.source))
    }

    @Test fun `a block typed in keeps its id beside a line added elsewhere`() {
        val previous = NoteDocument.parse(note("A", "B0"), TestIds().newId).blocks
        var next = 0
        val read = NoteDocument.parse(note("A", "New", "B0 more", "Last")) { "m${++next}" }
        assertEquals(listOf("n1", "m2", "n2", "m4"), NoteMerge.adopt(previous, read).blocks.map { it.id })
    }

    @Test fun `unlike blocks of unequal stretches are not paired`() {
        val previous = NoteDocument.parse(note(TEAL, "B", "C"), TestIds().newId).blocks
        var next = 0
        val read = NoteDocument.parse(note(TEAL, "X", "Y", "C", "D")) { "m${++next}" }
        val adopted = NoteMerge.adopt(previous, read)
        assertEquals(listOf("n1", "m2", "m3", "n3", "m5"), adopted.blocks.map { it.id })
    }

    @Test fun `a note too long to compare is adopted with its own ids`() {
        val previous = NoteDocument.parse(note("X", *Array(2001) { "a$it" }), TestIds().newId).blocks
        var next = 0
        val read = NoteDocument.parse(note(*Array(2001) { "b$it" }, "X")) { "m${++next}" }
        val adopted = NoteMerge.adopt(previous, read)
        assertEquals(read, adopted)
        assertNotEquals(previous.first().id, adopted.blocks.last().id)
    }
}
