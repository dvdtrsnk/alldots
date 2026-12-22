package cz.alldots.app.domain.note

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The change of a note whose middle is [middle] items, on a page where others changed its first and last item. */
private class LongCase(val name: String, private val middle: Int, private val separator: String) {
    val before = text("first", "mine", "last")
    val sent = text("first", "changed", "last")
    val page = text("theirs", "changed", "end")
    val undone = text("theirs", "mine", "end")

    private fun text(first: String, changed: String, last: String): String =
        (listOf(first) + List(middle) { "item$it" } + changed + last).joinToString(separator)
}

class NoteStepTest {

    @Test fun `a long note and a long block are changed up to the size of a comparison`() {
        listOf(
            LongCase("blocks", middle = 1_500, separator = "\n\n"),
            LongCase("words of one block", middle = 900, separator = " "),
        ).forEach { case ->
            assertEquals(case.undone, NoteStep.made(case.sent, case.before, case.page), "undo: ${case.name}")
            assertEquals(case.page, NoteStep.made(case.before, case.sent, case.undone), "redo: ${case.name}")
        }
    }

    @Test fun `past the size of a comparison no change is made`() {
        listOf(
            LongCase("blocks", middle = 2_000, separator = "\n\n"),
            LongCase("words and spaces of one block", middle = 1_100, separator = " "),
            LongCase("words of one block", middle = 2_100, separator = " "),
        ).forEach { case ->
            assertNull(NoteStep.made(case.sent, case.before, case.page), case.name)
        }
    }

    @Test fun `undo of a join puts both lines back in their order beside blocks others added`() {
        val theirs = "[Trip](alldots://page/t1)\n\nFrom B"
        listOf(
            Triple("lima delta\n\ngamma nov alpha", "lima delta gamma nov alpha", "the second half is longer"),
            Triple("gamma nov alpha\n\nlima delta", "gamma nov alpha lima delta", "the first half is longer"),
            Triple("one\n\ntwo three four\n\nfive", "one two three four five", "the middle one is the longest"),
            Triple("Plan\n\nPlan\n\nTrip", "Plan more\n\nPlan\n\n# Trip", "a line that is there twice"),
        ).forEach { (before, sent, name) ->
            listOf("$sent\n\n$theirs" to "$before\n\n$theirs", "$theirs\n\n$sent" to "$theirs\n\n$before")
                .forEach { (page, undone) ->
                    assertEquals(undone, NoteStep.made(from = sent, to = before, current = page), "undo: $name")
                    assertEquals(page, NoteStep.made(from = before, to = sent, current = undone), "redo: $name")
                }
        }
    }

    @Test fun `a change the note does not hold leaves it as it is`() {
        assertEquals("Theirs", NoteStep.made(from = "Mine", to = "Before", current = "Theirs"))
    }
}
