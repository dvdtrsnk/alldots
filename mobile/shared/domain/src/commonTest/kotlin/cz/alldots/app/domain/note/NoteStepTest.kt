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

    @Test fun `a change the note does not hold leaves it as it is`() {
        assertEquals("Theirs", NoteStep.made(from = "Mine", to = "Before", current = "Theirs"))
    }
}
