package cz.alldots.app.domain.note

import cz.alldots.app.domain.ListPlaces
import cz.alldots.app.domain.NumberedLine
import cz.alldots.app.domain.PageBlockType

/**
 * Reads Markdown as people and other apps write it: each line is a block, its indentation a level, and blank lines only
 * stand between blocks. A line with a number is an item only where [ListPlaces] takes it, counted over the blocks read
 * here; any other one has no prefix and keeps its number. The page's own Markdown is read by [NoteDocument].
 */
internal object NoteMarkdownReader {

    /** The blocks of [lines]; one without a prefix is of the type [inherited]. */
    fun read(lines: List<String>, inherited: PageBlockType): List<NoteBlock> {
        val blocks = mutableListOf<NoteBlock>()
        val levels = Levels()
        val places = ListPlaces()
        var fence: MutableList<String>? = null
        fun add(block: NoteBlock) {
            blocks += block
            places.add(block.type, block.indent)
        }
        for (line in lines) {
            val content = line.trim()
            val code = fence
            when {
                isFence(content) -> {
                    if (code != null) add(NotePastedText.code(code))
                    fence = if (code == null) mutableListOf() else null
                }
                code != null -> code += line
                content.isNotEmpty() && !isRule(content) -> {
                    val indent = levels.of(line).coerceAtMost(NOTE_MAX_INDENT)
                    val (type, done, text) = line(content) { places.takes(it, indent) }
                    if (type in LISTS) levels.addItem(line)
                    add(NoteBlock("", type ?: inherited, indent, done, NoteInlineReader.read(text)))
                }
            }
        }
        fence?.takeIf { it.isNotEmpty() }?.let { blocks += NotePastedText.code(it) }
        return blocks
    }

    private fun isFence(content: String) = content.startsWith(FENCE) && '`' !in content.drop(FENCE.length)

    /** Three marks alone are a rule between paragraphs. */
    private fun isRule(content: String) = content.length >= FENCE.length && content.all { it in "-*_ " }

    /** The widths of the indentations of the list items above a line, from the outermost. */
    private class Levels {
        private val widths = mutableListOf<Int>()

        /** The level of [line], which ends the items that are not above it. */
        fun of(line: String): Int {
            val width = widthOf(line)
            widths.removeAll { it >= width }
            return widths.size
        }

        /** Puts the item on [line] above the lines that follow. */
        fun addItem(line: String) {
            widths += widthOf(line)
        }

        private fun widthOf(line: String) =
            line.takeWhile { it == ' ' || it == '\t' }.sumOf { if (it == '\t') TAB_WIDTH else 1 }
    }

    /** A line without its prefix, which gave the [type]; `null` when it had none. */
    private data class Line(val type: PageBlockType?, val done: Boolean, val text: String)

    private fun line(content: String, isItem: (NumberedLine) -> Boolean): Line {
        val (type, match) = PREFIXES.firstNotNullOfOrNull { (type, prefix) -> prefix.find(content)?.let { type to it } }
            ?.takeIf { (type, match) ->
                type != PageBlockType.NUMBER || isItem(NumberedLine(match.groupValues[1], match.groupValues.last()))
            }
            ?: return Line(null, false, content)
        val done = type == PageBlockType.TODO && match.groupValues[1].equals("x", ignoreCase = true)
        return Line(type, done, match.groupValues.last())
    }

    private const val FENCE = "```"
    private const val TAB_WIDTH = 4
    private val LISTS = setOf(PageBlockType.BULLET, PageBlockType.NUMBER, PageBlockType.TODO)

    /** What starts a line of each type; the last group is the text behind it. */
    private val PREFIXES = listOf(
        PageBlockType.TODO to Regex("^(?:[-*+] )?\\[([ xX]?)] +(.*)$"),
        PageBlockType.H1 to Regex("^# +(.*?)(?: +#+)?$"),
        PageBlockType.H2 to Regex("^## +(.*?)(?: +#+)?$"),
        PageBlockType.H3 to Regex("^#{3,6} +(.*?)(?: +#+)?$"),
        PageBlockType.BULLET to Regex("^[-*+•◦▪‣] +(.*)$"),
        PageBlockType.NUMBER to Regex("^(\\d{1,3})[.)] +(.*)$"),
        PageBlockType.QUOTE to Regex("^> ?(.*)$"),
    )
}
