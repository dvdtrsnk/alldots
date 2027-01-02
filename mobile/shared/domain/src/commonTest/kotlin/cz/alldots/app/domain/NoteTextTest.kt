package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class NoteTextTest {
    @Test fun `a note is read as its words without the marks of its Markdown`() {
        val cases = listOf(
            "<!-- alldots:block type=text indent=1 -->\nIndented" to "Indented",
            "<!-- alldots:block type=text indent=0 -->" to "",
            "First\n\n<!-- alldots:block type=text indent=0 -->\n\nSecond" to "First\nSecond",
            "First\n\n&#x20;\n\nSecond" to "First\nSecond",
            "Call&#x20;" to "Call ",
            "**Bold**, _italic_, ~~gone~~ and `code`" to "Bold, italic, gone and code",
            "See [the spec](https://example.com/spec)" to "See the spec",
            "[Roadmap](alldots://page/p1)" to "Roadmap",
            "## Plan\n\n- one\n  - two\n- [x] three\n1. four\n\n> five" to "Plan\none\ntwo\nthree\nfour\nfive",
            "one<br>two" to "one\ntwo",
            "5 * 3 and a_b and 2 ** 4" to "5 * 3 and a_b and 2 ** 4",
            "24\\. 11. 2026" to "24. 11. 2026",
            "24. 11. 2026 call" to "24. 11. 2026 call",
            "1. 12. 2026 call" to "1. 12. 2026 call",
            "1. one\n1. two\n1. three" to "one\ntwo\nthree",
            "5. floor" to "5. floor",
            "5." to "5.",
            "5.   floor" to "5.   floor",
            "1. 12\\. 2026" to "1. 12. 2026",
            "1. floor" to "floor",
            "1. milk\n2. eggs" to "milk\n2. eggs",
            "<!-- alldots:block type=number indent=0 -->" to "",
            "\\*a\\*" to "*a*",
            "#hashtag -5 & <3" to "#hashtag -5 & <3",
            "" to "",
        )
        cases.forEach { (markdown, text) -> assertEquals(text, noteText(markdown), markdown) }
    }
}
