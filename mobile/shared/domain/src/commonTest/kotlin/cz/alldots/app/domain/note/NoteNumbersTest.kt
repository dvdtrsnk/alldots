package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType
import kotlin.test.Test
import kotlin.test.assertEquals

/** The numbers at the start of the lines of a note through reading, editing, merging and writing. */
class NoteNumbersTest {
    private fun parsed(markdown: String) = NoteDocument.parse(markdown, TestIds().newId)

    private fun NoteRead.typedIn(index: Int) = copy(
        blocks = NoteStructure.setRuns(blocks, blocks[index].id, blocks[index].runs + InlineRun("!")),
    )

    private fun NoteRead.written(isOwnerText: Boolean = false) = NoteDocument.markdown(blocks, source, isOwnerText)

    private fun texts(markdown: String) = NoteDocument.read(markdown, TestIds().newId).map { it.type to it.plainText }

    private val teal = "<span data-color=\"teal\">teal</span>"

    /** A note, the block typed in, and what is then stored in a page and, if other than that, in an owner's text. */
    private class Typed(val markdown: String, val index: Int, val page: String, val owner: String = page)

    @Test fun `typing in a line or adding one behind it keeps every number`() {
        val cases = listOf(
            Typed("24. 11. 2026 zavolat", 0, "24\\. 11. 2026 zavolat!", "24. 11. 2026 zavolat!"),
            Typed("1. 12. 2026 zavolat", 0, "1\\. 12. 2026 zavolat!", "1. 12. 2026 zavolat!"),
            Typed("1. 12.2026", 0, "1\\. 12.2026!", "1. 12.2026!"),
            Typed("5. patro", 0, "5\\. patro!"),
            Typed("5.", 0, "5.!"),
            Typed("2026. rok", 0, "2026\\. rok!"),
            Typed("01. x", 0, "01\\. x!"),
            Typed("3. tri\n4. ctyri", 1, "3. tri\n\n4\\. ctyri!"),
            Typed("1. milk\n2. eggs\n3. tea", 0, "1. milk!\n2. eggs\n3. tea"),
            Typed("1. milk\n2. eggs\n3. tea", 1, "1. milk\n2. eggs!\n3. tea"),
            Typed("1. milk\n2. eggs\n3. tea", 2, "1. milk\n2. eggs\n3. tea!"),
            Typed("1. milk\n  1. a\n  2. b\n2. eggs", 2, "1. milk\n  1. a\n  2. b!\n2. eggs"),
            Typed("1. a\n\n2. b\n\n3. c", 1, "1. a\n2. b!\n3. c"),
            Typed("1. a\n  - x\n  - y\n2. b", 3, "1. a\n  - x\n  - y\n2. b!"),
            Typed("1. a\n\ntext\n\n2. b", 2, "1. a\n\ntext\n\n2\\. b!"),
            Typed("1. a\n- x\n2. b", 2, "1. a\n- x\n\n2\\. b!"),
            Typed("1. 3.5 l\n2. 1.5 l", 1, "1. 3.5 l\n2. 1.5 l!"),
            Typed("1. a\n2. 12.2026", 1, "1. a\n\n2\\. 12.2026!", "1. a\n\n2. 12.2026!"),
            Typed("1. a\n1. b\n1. c", 1, "1. a\n1. b!\n1. c"),
            Typed("1. a\n2. 12. 2026", 1, "1. a\n\n2\\. 12. 2026!", "1. a\n\n2. 12. 2026!"),
            Typed("1. a\n  5. b\n2. c", 1, "1. a\n\n5\\. b!\n\n2. c"),
            Typed("1. 12\\. 2026", 0, "1. 12\\. 2026!"),
        )
        cases.forEach { case ->
            val read = parsed(case.markdown)
            val typed = read.typedIn(case.index)
            mapOf(false to case.page, true to case.owner).forEach { (isOwnerText, stored) ->
                assertEquals(case.markdown.filter { it != '\n' }, read.written(isOwnerText).filter { it != '\n' })
                assertEquals(stored, typed.written(isOwnerText), case.markdown)
                assertEquals(typed.blocks.map { it.type to it.plainText }, texts(stored), stored)
                val added = read.copy(blocks = read.blocks + block("new", "last"))
                assertEquals(texts(case.markdown) + (PageBlockType.TEXT to "last"), texts(added.written(isOwnerText)))
                assertEquals(case.markdown.filter(Char::isDigit), added.written(isOwnerText).filter(Char::isDigit))
            }
        }
    }

    @Test fun `a list without its first item starts at 1 and keeps a style the app does not know`() {
        val read = parsed("1. milk\n2. $teal eggs\n3. tea")
        assertEquals("1. $teal eggs\n1. tea", read.copy(blocks = read.blocks.drop(1)).written())
    }

    @Test fun `a text that would become an item at its new place stays text with its number`() {
        val above = parsed("patro\n2. $teal patro")
        val item = above.blocks.first().copy(type = PageBlockType.NUMBER)
        val cases = mapOf(
            above.copy(blocks = above.blocks.replacing(0, item)) to "1. patro\n\n2\\. $teal patro",
            parsed("1. a\n- b\n2. c").let { it.copy(blocks = it.blocks.removing(1)) } to "1. a\n\n2\\. c",
            parsed("1. a\n  1. x\n- b\n  2. c").let { it.copy(blocks = it.blocks.removing(2)) } to
                "1. a\n  1. x\n\n  2\\. c",
        )
        cases.forEach { (read, stored) ->
            assertEquals(stored, read.written())
            assertEquals(stored, read.written(isOwnerText = true))
            assertEquals(read.blocks.map { it.type to it.plainText }, texts(stored))
        }
    }

    @Test fun `a merge that puts an item above a text keeps it text`() {
        val merged = NoteMerge.merge(base = "a\n\n2. patro", local = "1. a\n\n2\\. patro", remote = "a\n\n2. patro")
        assertEquals(listOf(PageBlockType.NUMBER to "a", PageBlockType.TEXT to "2. patro"), texts(merged))
        val added = NoteMerge.merge(base = "2. patro", local = "2. patro\n\nmine", remote = "1. a\n\n2\\. patro")
        assertEquals(
            listOf(PageBlockType.NUMBER to "a", PageBlockType.TEXT to "2. patro", PageBlockType.TEXT to "mine"),
            texts(added),
        )
    }

    @Test fun `a merge with a change made elsewhere keeps the day of a date`() {
        val date = "24. 11. 2026 zavolat"
        val base = "$date\n\nSecond"
        val merged = NoteMerge.merge(base, local = "$date dnes\n\nSecond", remote = "$date\n\nOther")
        assertEquals(listOf(PageBlockType.TEXT to "$date dnes", PageBlockType.TEXT to "Other"), texts(merged))
        val both = NoteMerge.merge(base = date, local = "$date dnes", remote = "$date\n\nOther")
        assertEquals(listOf(PageBlockType.TEXT to "$date dnes", PageBlockType.TEXT to "Other"), texts(both))
    }

    @Test fun `an item whose text begins as a date is read back as the same item`() {
        listOf("12. 2026", "12.", "12.2026").forEach { text ->
            listOf(false, true).forEach { isCode ->
                val item = NoteBlock("n1", PageBlockType.NUMBER, runs = listOf(InlineRun(text, code = isCode)))
                listOf(false, true).forEach { isOwnerText ->
                    val markdown = NoteDocument.markdown(listOf(item), isOwnerText = isOwnerText)
                    assertEquals(listOf(item), NoteDocument.read(markdown, TestIds().newId), markdown)
                }
            }
        }
    }
}
