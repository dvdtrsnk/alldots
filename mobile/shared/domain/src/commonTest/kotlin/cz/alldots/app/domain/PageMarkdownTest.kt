package cz.alldots.app.domain

import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.domain.note.TestIds
import cz.alldots.app.domain.note.shape
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Vectors taken from `shared/block-model/fixtures/markdown.json`, the contract the TypeScript parser keeps. */
class PageMarkdownTest {
    private fun runs(markdown: String): List<InlineRun> = PageMarkdown.parse(markdown).single().runs

    @Test fun `the project notes sample reads as typed blocks`() {
        val markdown = "## Project notes\n\nBuild `0.4 (52)` is out, see [the spec](https://example.com/spec)\n\n" +
            "- Release checklist\n  - Tag the build\n- [x] Ship build `0.4 (52)`\n\n> Keep the scope small\n\n" +
            "[Roadmap](alldots://page/page-roadmap)"
        val blocks = PageMarkdown.parse(markdown)
        assertEquals(
            listOf(
                PageBlockType.H2, PageBlockType.TEXT, PageBlockType.BULLET, PageBlockType.BULLET,
                PageBlockType.TODO, PageBlockType.QUOTE, PageBlockType.PAGE,
            ),
            blocks.map { it.type },
        )
        assertEquals(listOf(0, 0, 0, 1, 0, 0, 0), blocks.map { it.indent })
        assertEquals(
            listOf(
                InlineRun("Build "),
                InlineRun("0.4 (52)", code = true),
                InlineRun(" is out, see "),
                InlineRun("the spec", link = "https://example.com/spec"),
            ),
            blocks[1].runs,
        )
        assertTrue(blocks[4].done)
        assertEquals("page-roadmap", blocks[6].pageId)
        assertEquals("Roadmap", blocks[6].plainText)
        assertEquals(listOf(0, 2, 4, 5, 6, 8, 10), blocks.map { it.firstLine })
    }

    @Test fun `inline formatting becomes runs without syntax`() {
        assertEquals(
            listOf(
                InlineRun("bold", bold = true),
                InlineRun(" and "),
                InlineRun("italic", italic = true),
                InlineRun(" and a"),
                InlineRun("b", italic = true),
                InlineRun("c and "),
                InlineRun("both", bold = true, italic = true),
            ),
            runs("**bold** and _italic_ and a*b*c and **_both_**"),
        )
    }

    @Test fun `html tags that cross are read as overlapping formats`() {
        assertEquals(
            listOf(
                InlineRun("x"),
                InlineRun("ab", bold = true),
                InlineRun("cd", bold = true, italic = true),
                InlineRun("ef", italic = true),
                InlineRun("y"),
            ),
            runs("x<strong>ab<em>cd</strong>ef</em>y"),
        )
    }

    @Test fun `escapes and unmatched delimiters stay literal text`() {
        val escaped = runs("a \\* b \\_x\\_ \\<b> \\`c\\` \\[d\\] e\\\\f snake_case")
        assertEquals("a * b _x_ <b> `c` [d] e\\f snake_case", escaped.single().text)
        assertEquals("5 * 3 and a_b and 2 ** 4", runs("5 * 3 and a_b and 2 ** 4").single().text)
    }

    @Test fun `a link with parentheses carries its formatting`() {
        assertEquals(
            listOf(
                InlineRun("bold", bold = true, link = "https://example.com/a_(b)"),
                InlineRun(" link", link = "https://example.com/a_(b)"),
            ),
            runs("[**bold** link](<https://example.com/a_(b)>)"),
        )
    }

    @Test fun `code with a backtick and soft breaks are read`() {
        assertEquals(listOf(InlineRun("a`b", code = true)), runs("``a`b``"))
        assertEquals(listOf(InlineRun("a\nb", bold = true)), runs("**a<br>b**"))
        assertEquals(listOf(InlineRun("&#x20; and "), InlineRun("&#x20;", code = true)), runs("\\&#x20; and `&#x20;`"))
    }

    @Test fun `whitespace references are read as the whitespace`() {
        assertEquals(" \tHello\r ", runs("&#x20;&#x9;Hello&#xd;&#xa0;").single().text)
    }

    @Test fun `alternative markers are accepted on read`() {
        val blocks = PageMarkdown.parse("* star bullet\n* [X] done todo\n1. first\n2. second")
        assertEquals(
            listOf(PageBlockType.BULLET, PageBlockType.TODO, PageBlockType.NUMBER, PageBlockType.NUMBER),
            blocks.map {
                it.type
            }
        )
        assertTrue(blocks[1].done)
    }

    @Test fun `a comment keeps an unknown type and the indent of a non list block`() {
        val unknown = PageMarkdown.parse("<!-- alldots:block id=u1 type=callout indent=2 -->\nHeads up").single()
        assertEquals(PageBlockType.TEXT, unknown.type)
        assertEquals("callout", unknown.preservedType)
        assertEquals(2, unknown.indent)
        assertEquals(0, unknown.firstLine)
        assertEquals(1, unknown.lastLine)
        val indented = PageMarkdown.parse(
            "<!-- alldots:block id=h1 type=h2 indent=3 -->\n## Title\n\n" +
                "<!-- alldots:block id=q1 type=quote indent=1 -->\n> Quoted",
        )
        assertEquals(listOf(PageBlockType.H2, PageBlockType.QUOTE), indented.map { it.type })
        assertEquals(listOf(3, 1), indented.map { it.indent })
    }

    @Test fun `a comment alone is an empty block`() {
        val block = PageMarkdown.parse("<!-- alldots:block id=e1 type=text indent=0 -->").single()
        assertEquals(PageBlockType.TEXT, block.type)
        assertEquals("", block.plainText)
        assertTrue(block.hasComment)
    }

    @Test fun `two lines without a blank line are two blocks`() {
        val blocks = PageMarkdown.parse("first line\nsecond line")
        assertEquals(listOf("first line", "second line"), blocks.map { it.plainText })
    }

    @Test fun `escaped line starts are plain text`() {
        val blocks = PageMarkdown.parse("\\# not a heading\n\n\\- not a list\n\n\\> not a quote\n\n16\\. 10. jsme...")
        assertEquals(List(4) { PageBlockType.TEXT }, blocks.map { it.type })
        val texts = listOf("# not a heading", "- not a list", "> not a quote", "16. 10. jsme...")
        assertEquals(texts, blocks.map { it.plainText })
    }

    @Test fun `an empty document has no blocks to show`() {
        assertEquals(emptyList(), PageMarkdown.parse(""))
    }

    @Test fun `a page link in the diary is a subpage block with its caption`() {
        val block = PageMarkdown.parse("[Krkonose - co sbalit](alldots://page/jv1)").single()
        assertEquals(PageBlockType.PAGE, block.type)
        assertEquals("jv1", block.pageId)
        assertEquals("Krkonose - co sbalit", block.plainText)
        assertNull(PageMarkdown.parse("plain").single().pageId)
    }

    /** What [markdown] reads as, each block as `type:indent:text`, and what the writer makes of it. */
    private class Vector(val markdown: String, val canonical: String, vararg val blocks: String)

    @Test fun `a numbered line is an item only at its place in a list and never as a date`() {
        val vectors = listOf(
            Vector("24. 11. 2026 zavolat", "24\\. 11. 2026 zavolat", "text:0:24. 11. 2026 zavolat"),
            Vector("1. 12. 2026 zavolat", "1\\. 12. 2026 zavolat", "text:0:1. 12. 2026 zavolat"),
            Vector("5. patro", "5\\. patro", "text:0:5. patro"),
            Vector("5.", "5\\.", "text:0:5."),
            Vector("2026. rok", "2026\\. rok", "text:0:2026. rok"),
            Vector("01. x", "01\\. x", "text:0:01. x"),
            Vector("5.   patro", "5\\.   patro", "text:0:5.   patro"),
            Vector("3. tri\n4. ctyri", "3\\. tri\n\n4\\. ctyri", "text:0:3. tri", "text:0:4. ctyri"),
            Vector("1. a\n2. b\n3. c", "1. a\n1. b\n1. c", "number:0:a", "number:0:b", "number:0:c"),
            Vector("1. a\n\n2. b\n\n3. c", "1. a\n1. b\n1. c", "number:0:a", "number:0:b", "number:0:c"),
            Vector(
                "1. a\n  - x\n  - y\n2. b",
                "1. a\n  - x\n  - y\n1. b",
                "number:0:a", "bullet:1:x", "bullet:1:y", "number:0:b",
            ),
            Vector("1. a\n\ntext\n\n2. b", "1. a\n\ntext\n\n2\\. b", "number:0:a", "text:0:text", "text:0:2. b"),
            Vector("1. a\n- x\n2. b", "1. a\n- x\n\n2\\. b", "number:0:a", "bullet:0:x", "text:0:2. b"),
            Vector("1. a\n2. 12. 2026", "1. a\n\n2\\. 12. 2026", "number:0:a", "text:0:2. 12. 2026"),
            Vector("1. a\n2. 12.2026", "1. a\n\n2\\. 12.2026", "number:0:a", "text:0:2. 12.2026"),
            Vector("1. 12.\u00a02026", "1\\. 12.\u00a02026", "text:0:1. 12.\u00a02026"),
            Vector("1.   12. 2026", "1\\.   12. 2026", "text:0:1.   12. 2026"),
            Vector("1. a\n  5. b\n2. c", "1. a\n\n5\\. b\n\n2\\. c", "number:0:a", "text:0:5. b", "text:0:2. c"),
            Vector(
                "1. a\n  1. b\n  2. c\n2. d\n  1. e",
                "1. a\n  1. b\n  1. c\n1. d\n  1. e",
                "number:0:a", "number:1:b", "number:1:c", "number:0:d", "number:1:e",
            ),
            Vector("1. 3.5 l\n2. 1.5 l", "1. 3.5 l\n1. 1.5 l", "number:0:3.5 l", "number:0:1.5 l"),
            Vector("1. a\n1. b\n1. c", "1. a\n1. b\n1. c", "number:0:a", "number:0:b", "number:0:c"),
            Vector("1. 12\\. 2026", "1. 12\\. 2026", "number:0:12. 2026"),
            Vector("1. 12\\.", "1. 12\\.", "number:0:12."),
            Vector("1. 12\\.2026", "1. 12\\.2026", "number:0:12.2026"),
            Vector("1. `12. 2026`", "1. `12. 2026`", "number:0:12. 2026"),
        )
        vectors.forEach { vector ->
            val read = NoteDocument.read(vector.markdown, TestIds().newId)
            val ids = read.map { it.id }
            val expected = vector.blocks.mapIndexed { index, block -> "${ids[index]}:$block" }
            assertEquals(expected, read.shape(), vector.markdown)
            assertEquals(vector.canonical, NoteDocument.markdown(read), vector.markdown)
            val again = NoteDocument.read(vector.canonical, TestIds().newId)
            assertEquals(read, again, vector.canonical)
            assertEquals(vector.canonical, NoteDocument.markdown(again), vector.canonical)
        }
    }
}
