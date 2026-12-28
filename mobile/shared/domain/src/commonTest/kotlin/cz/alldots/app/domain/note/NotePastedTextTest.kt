package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType
import kotlin.test.Test
import kotlin.test.assertEquals

class NotePastedTextTest {

    private fun read(text: String, into: NoteBlock? = null, keepsFormats: Boolean = true) =
        NotePastedText.read(text, into, keepsFormats)

    /** `>` for each level, the type, `+` when done and the text. */
    private fun List<NoteBlock>.lines() = map {
        ">".repeat(it.indent) + it.type.name.lowercase() + (if (it.done) "+" else "") + ": " + it.plainText
    }

    @Test fun `lines of Markdown become blocks`() {
        val text = """
            ## Head
            - one
              - two
                still two
            - [x] done
            1) first

            ---
            #### Deep ##
            > said
            plain **bold** and `code`
            ```swift
            let a = 1

            let b = 2
            ```
        """.trimIndent()
        val blocks = read(text)
        assertEquals(
            listOf(
                "h2: Head", "bullet: one", ">bullet: two", ">>text: still two", "todo+: done", "number: first",
                "h3: Deep", "quote: said", "text: plain bold and code", "text: let a = 1\n\nlet b = 2",
            ),
            blocks.lines(),
        )
        assertEquals(
            listOf(
                InlineRun("plain "),
                InlineRun("bold", bold = true),
                InlineRun(" and "),
                InlineRun("code", code = true),
            ),
            blocks[8].runs,
        )
        assertEquals(listOf(InlineRun("let a = 1\n\nlet b = 2", code = true)), blocks[9].runs)
    }

    @Test fun `code in one line is no fence and an open fence goes to the end`() {
        assertEquals(listOf("text: code here", "text: next"), read("```code``` here\nnext").lines())
        assertEquals(listOf("text: a", "text: b\n- c"), read("a\n```\nb\n- c").lines())
    }

    @Test fun `one line is taken as it is`() {
        assertEquals(listOf("text: # *not* Markdown"), read("\n# *not* Markdown\r\n").lines())
        assertEquals(emptyList(), read(""))
        assertEquals(emptyList(), read("\n\n"))
    }

    @Test fun `every way to end a line ends one`() {
        assertEquals(listOf("a", "b", "c", "d", "e"), read("a\r\nb\rc\u2028d\u2029e").map { it.plainText })
    }

    @Test fun `a line without a prefix takes the list type it is pasted into and code stays code`() {
        val text = "one\n# two\n```\nthree\n```\n- [ ] four"
        val cases = mapOf(
            PageBlockType.TODO to listOf("todo: one", "h1: two", "text: three", "todo: four"),
            PageBlockType.NUMBER to listOf("number: one", "h1: two", "text: three", "todo: four"),
            PageBlockType.TOGGLE to listOf("toggle: one", "h1: two", "text: three", "todo: four"),
            PageBlockType.H1 to listOf("text: one", "h1: two", "text: three", "todo: four"),
        )
        for ((type, lines) in cases) assertEquals(lines, read(text, block("a", "x", type)).lines(), "$type")
    }

    @Test fun `without formats only the prefixes count`() {
        val text = "**one**\n- two\n\n```"
        assertEquals(listOf("text: **one**", "bullet: two", "text: ", "text: ```"), read(text, null, false).lines())
    }

    @Test fun `lines pasted into code are lines of it`() {
        val code = NoteBlock("a", PageBlockType.TEXT, runs = listOf(InlineRun("x", code = true)))
        for (keepsFormats in listOf(true, false)) {
            assertEquals(
                listOf(NoteBlock("", PageBlockType.TEXT, runs = listOf(InlineRun("\n# x\n\n  y", code = true)))),
                read("\r\n# x\n\n  y", code, keepsFormats),
            )
        }
    }

    @Test fun `no level is deeper than a note takes`() {
        val text = (0..8).joinToString("\n") { "  ".repeat(it) + "- $it" }
        assertEquals(listOf(0, 1, 2, 3, 4, 5, 5, 5, 5), read(text).map { it.indent })
    }

    @Test fun `the inline formats of other apps are read`() {
        val plain = InlineRun("x")
        val cases = mapOf(
            "__x__" to listOf(plain.copy(bold = true)),
            "_x_" to listOf(plain.copy(italic = true)),
            "~~x~~" to listOf(plain.copy(strike = true)),
            "***x***" to listOf(plain.copy(bold = true, italic = true)),
            "*a **b***" to listOf(InlineRun("a ", italic = true), InlineRun("b", bold = true, italic = true)),
            "**x**y" to listOf(plain.copy(bold = true), InlineRun("y")),
            "``a`b``" to listOf(InlineRun("a`b", code = true)),
            "**a `b**` c**" to listOf(
                InlineRun("a ", bold = true),
                InlineRun("b**", bold = true, code = true),
                InlineRun(" c", bold = true),
            ),
            "\\*x\\* &amp; &lt;" to listOf(InlineRun("*x* & <")),
            "[**b** x](https://a.cz)" to listOf(
                InlineRun("b", bold = true, link = "https://a.cz"),
                InlineRun(" x", link = "https://a.cz"),
            ),
            "[x](https://a.cz \"title\")" to listOf(plain.copy(link = "https://a.cz")),
            "[x](alldots://page/p1)" to listOf(plain.copy(link = "alldots://page/p1")),
            "[x](file:///etc/hosts) [x](docs/a.md)" to listOf(InlineRun("x x")),
            "![x](https://a.cz/x.png)" to listOf(plain),
            "<mailto:a@b.cz>" to listOf(InlineRun("mailto:a@b.cz", link = "mailto:a@b.cz")),
            "(https://a.cz/x_y_z(1))." to listOf(
                InlineRun("("),
                InlineRun("https://a.cz/x_y_z(1)", link = "https://a.cz/x_y_z(1)"),
                InlineRun(")."),
            ),
        )
        for ((markdown, runs) in cases) assertEquals(runs, read("$markdown\nend").first().runs, markdown)
    }

    @Test fun `marks that close nothing stay text`() {
        val lines = listOf("2 * 3 * 4", "snake_case_name", "** x", "a [x] y", "_a_b", "a ** b", "~x", "`x", "http:// x")
        for (line in lines) assertEquals(listOf(InlineRun(line)), read("$line\nend", null).first().runs, line)
    }
}
