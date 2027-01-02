package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

private const val TEAL = "Mind the <span data-color=\"teal\">teal</span> note"

private fun note(vararg blocks: String) = blocks.joinToString("\n\n")

private const val EMPTY_LINE = "<!-- alldots:block id=e1 type=text indent=0 -->"

/**
 * A text [sent] over [base] without an answer, what the server holds ([remote]) and the [local] text the device goes
 * on with: the [mergeBase] they give and the text [merged] over it.
 */
private class Unanswered(
    val base: String,
    val sent: String,
    val remote: String,
    val local: String,
    val mergeBase: String,
    val merged: String,
)

private val UNANSWERED = mapOf(
    "the server holds just the sent text" to Unanswered(
        base = note("A", "Owner of it&#x20;"),
        sent = note("A", "Owner of it milk"),
        remote = note("A", "Owner of it milk"),
        local = note("A", "Owner of it milk and eggs"),
        mergeBase = note("A", "Owner of it milk"),
        merged = note("A", "Owner of it milk and eggs"),
    ),
    "another paragraph before the person's" to Unanswered(
        base = note("A", "B"),
        sent = note("A one", "B", "Mine"),
        remote = note("Theirs", "A one", "B", "Mine"),
        local = note("A one two", "B", "Mine too"),
        mergeBase = note("A one", "B", "Mine"),
        merged = note("Theirs", "A one two", "B", "Mine too"),
    ),
    "another paragraph after the person's" to Unanswered(
        base = note("A", "B"),
        sent = note("A one", "B", "Mine"),
        remote = note("A one", "B", "Mine", "Theirs"),
        local = note("A one two", "B", "Mine too"),
        mergeBase = note("A one", "B", "Mine"),
        merged = note("A one two", "B", "Mine too", "Theirs"),
    ),
    "another paragraph between two of the person's" to Unanswered(
        base = "A",
        sent = note("A", "Mine", "Also"),
        remote = note("A", "Mine", "Theirs", "Also"),
        local = note("A", "Mine too", "Also this"),
        mergeBase = note("A", "Mine", "Also"),
        merged = note("A", "Mine too", "Theirs", "Also this"),
    ),
    "another change in the same line, away from the piece" to Unanswered(
        base = "Buy milk today",
        sent = "Buy milk today at ten",
        remote = "Please buy oat milk today at ten",
        local = "Buy milk today at ten sharp",
        mergeBase = "Buy milk today at ten",
        merged = "Please buy oat milk today at ten sharp",
    ),
    "a paragraph the other one removed and the person left alone" to Unanswered(
        base = note("A", "B", "C"),
        sent = note("A", "B", "C mine"),
        remote = note("A", "C mine"),
        local = note("A", "B", "C mine too"),
        mergeBase = note("A", "B", "C mine"),
        merged = note("A", "C mine too"),
    ),
    "a base and a piece that both end in a space" to Unanswered(
        base = "Owner of it&#x20;",
        sent = "Owner of it milk&#x20;",
        remote = "X Owner of it milk&#x20;",
        local = "Owner of it milk and",
        mergeBase = "Owner of it milk&#x20;",
        merged = "X Owner of it milk and",
    ),
    "a piece that ends like the base" to Unanswered(
        base = "Buy milk",
        sent = "Buy milk and silk",
        remote = "Please Buy milk and silk",
        local = "Buy milk and silk now",
        mergeBase = "Buy milk and silk",
        merged = "Please Buy milk and silk now",
    ),
    "a line written anew with a paragraph of the other one behind it" to Unanswered(
        base = note("A", "Garden"),
        sent = note("A", "Quite other words"),
        remote = note("A", "Quite other words", "Theirs"),
        local = note("A", "Quite other words here"),
        mergeBase = note("A", "Quite other words"),
        merged = note("A", "Quite other words here", "Theirs"),
    ),
    "an added paragraph with one of the other one right beside it" to Unanswered(
        base = note("A", "B"),
        sent = note("A", "Mine", "B"),
        remote = note("A", "Theirs", "Mine", "B"),
        local = note("A", "Mine too", "B"),
        mergeBase = note("A", "Mine", "B"),
        merged = note("A", "Theirs", "Mine too", "B"),
    ),
    "a paragraph removed and put back with one of the other one in its place" to Unanswered(
        base = note("A", "Water the beans", "C"),
        sent = note("A", "C"),
        remote = note("A", "Theirs", "C"),
        local = note("A", "Water the beans", "C"),
        mergeBase = note("A", "C"),
        merged = note("A", "Water the beans", "Theirs", "C"),
    ),
    "a paragraph the person removed and the other one changed" to Unanswered(
        base = note("A", "Water the beans", "C"),
        sent = note("A", "C"),
        remote = note("A", "Water the beans twice", "C"),
        local = note("A", "C mine"),
        mergeBase = note("A", "Water the beans", "C"),
        merged = note("A", "Water the beans twice", "C mine"),
    ),
    "two texts at one place of a line that share letters" to Unanswered(
        base = "Buy&#x20;",
        sent = "Buy milk",
        remote = "Buy silk",
        local = "Buy milk",
        mergeBase = "Buy&#x20;",
        merged = "Buy milksilk",
    ),
    "the server holds the base" to Unanswered(
        base = note("A", "Gone", "B"),
        sent = note("A mine", "B", "Mine"),
        remote = note("A", "Gone", "B"),
        local = note("A mine too", "B", "Mine too"),
        mergeBase = note("A", "Gone", "B"),
        merged = note("A mine too", "B", "Mine too"),
    ),
    "the server holds the base with a change of its own" to Unanswered(
        base = note("A", "B"),
        sent = note("A mine", "B"),
        remote = note("A", "B theirs", "Theirs"),
        local = note("A mine too", "B"),
        mergeBase = note("A", "B"),
        merged = note("A mine too", "B theirs", "Theirs"),
    ),
    "the same word typed by both" to Unanswered(
        base = note("Buy&#x20;", "B"),
        sent = note("Buy milk", "B"),
        remote = note("Buy milk", "B theirs"),
        local = note("Buy milk and eggs", "B"),
        mergeBase = note("Buy milk", "B"),
        merged = note("Buy milk and eggs", "B theirs"),
    ),
    "a changed type and a ticked box" to Unanswered(
        base = note("Idea", "- [ ] Task"),
        sent = note("# Idea", "- [x] Task"),
        remote = note("# Idea two", "- [x] Task today"),
        local = note("Idea", "- [ ] Task"),
        mergeBase = note("# Idea", "- [x] Task"),
        merged = note("Idea two", "- [ ] Task today"),
    ),
    "one of two equal letters taken away, and the save was not taken" to Unanswered(
        base = "comming home",
        sent = "coming home",
        remote = "Please comming home",
        local = "coming home",
        mergeBase = "comming home",
        merged = "Please coming home",
    ),
    "one of two equal letters taken away, and the save was taken" to Unanswered(
        base = "comming home",
        sent = "coming home",
        remote = "Please coming home",
        local = "coming home now",
        mergeBase = "coming home",
        merged = "Please coming home now",
    ),
    "a second equal letter typed, and the save was not taken" to Unanswered(
        base = "coming home",
        sent = "comming home",
        remote = "Please coming home",
        local = "comming home",
        mergeBase = "coming home",
        merged = "Please comming home",
    ),
    "one of two equal paragraphs taken away, and the save was not taken" to Unanswered(
        base = note("A", "A"),
        sent = "A",
        remote = note("Theirs", "A", "A"),
        local = "A",
        mergeBase = note("A", "A"),
        merged = note("Theirs", "A"),
    ),
    "a second equal paragraph, and the save was not taken" to Unanswered(
        base = "A",
        sent = note("A", "A"),
        remote = note("Theirs", "A"),
        local = note("A", "A"),
        mergeBase = "A",
        merged = note("Theirs", "A", "A"),
    ),
)

/** What each side added to one place of [base], and the text both are merged to. */
private class Added(val base: String, val local: String, val remote: String, val merged: String)

private val HEADED = note("# Home", "Milk", "# Work", "Milk")

private val ADDED = mapOf(
    "twice by the other side, over a blank page" to
        Added("", "Milk", HEADED, note("Milk", "# Home", "# Work", "Milk")),
    "twice by the other side, over a line" to
        Added("Plan", note("Plan", "Milk"), note("Plan", HEADED), note("Plan", "Milk", "# Home", "# Work", "Milk")),
    "once by each side" to
        Added("", "Milk", note("# Home", "Milk"), note("Milk", "# Home")),
    "twice by the local side" to
        Added("", note("Milk", "Bread", "Milk"), note("# Home", "Milk"), note("Milk", "Bread", "Milk", "# Home")),
)

private val LINES = listOf("Milk", "Bread", "# Home", "# Work")

/** A base and two sides of it that only add lines. */
private class AddedLines(val base: List<String>, val local: List<String>, val remote: List<String>)

/** The same 5,000 pairs of sides on each call, every other one over a page with one line that neither side adds. */
private fun addedLines(): List<AddedLines> {
    val random = Random(20_270_102)
    return List(5_000) { index ->
        val base = if (index % 2 == 0) emptyList() else listOf("Plan")
        fun side(): List<String> {
            val added = List(random.nextInt(1, 7)) { LINES.random(random) }
            val before = random.nextInt(added.size + 1)
            return added.take(before) + base + added.drop(before)
        }
        AddedLines(base, side(), side())
    }
}

/** Fails when [merge] leaves a line there less often than one of the sides has it. */
private fun assertKeepsLines(merge: (base: String, local: String, remote: String) -> String) {
    val lost = addedLines().filter { sides ->
        val (base, local, remote) = listOf(sides.base, sides.local, sides.remote).map { it.joinToString("\n\n") }
        val merged = merge(base, local, remote).split("\n\n")
        LINES.any { line ->
            merged.count { it == line } < maxOf(sides.local.count { it == line }, sides.remote.count { it == line })
        }
    }
    val first = lost.firstOrNull()
    assertTrue(lost.isEmpty(), "${lost.size} lost a line, first ${first?.base} ${first?.local} ${first?.remote}")
}

class NoteMergeTest {
    @Test fun `a text sent without an answer is merged once`() {
        val wrong = UNANSWERED.mapNotNull { (name, row) ->
            val base = NoteMerge.mergeBase(row.base, row.sent, row.remote)
            val merged = NoteMerge.merge(base, row.local, row.remote)
            "$name: base <$base> merged <$merged>".takeUnless { base == row.mergeBase && merged == row.merged }
        }
        assertEquals(emptyList(), wrong)
    }

    @Test fun `a sent text equal to the server's is the base as it was sent`() {
        val sent = note(TEAL, "* one", "B")
        assertEquals(sent, NoteMerge.mergeBase("Anything", sent, sent))
    }

    @Test fun `what is too much to compare stays as in the base`() {
        val start = "s".repeat(4000)
        val (base, sent, remote) = listOf("a", "b", "c").map { start + it.repeat(2001) }
        assertEquals(base, NoteMerge.mergeBase(base, sent, remote))
        val (before, mine, theirs) = listOf("base", "sent", "remote").map { side -> note(*Array(2001) { "$side $it" }) }
        assertEquals(before, NoteMerge.mergeBase(before, mine, theirs))
    }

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

    @Test fun `a line is there as often as on the side that added it more often`() {
        for ((name, row) in ADDED) assertEquals(row.merged, NoteMerge.merge(row.base, row.local, row.remote), name)
    }

    @Test fun `no line is lost where both sides add lines`() = assertKeepsLines(NoteMerge::merge)

    @Test fun `no line is lost where the text of a refused save is merged`() = assertKeepsLines { base, sent, remote ->
        NoteMerge.merge(NoteMerge.mergeBase(base, sent, remote), sent, remote)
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
