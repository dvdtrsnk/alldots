package cz.alldots.app.domain.note

import cz.alldots.app.domain.PageBlockType

/**
 * Reads Markdown as people and other apps write it: each line is a block, its indentation a level, and blank lines only
 * stand between blocks. The page's own Markdown is read by [NoteDocument].
 */
internal object NoteMarkdownReader {

    /** The blocks of [lines]; one without a prefix is of the type [inherited]. */
    fun read(lines: List<String>, inherited: PageBlockType): List<NoteBlock> {
        val blocks = mutableListOf<NoteBlock>()
        val levels = Levels()
        var fence: MutableList<String>? = null
        for (line in lines) {
            val content = line.trim()
            val code = fence
            when {
                isFence(content) -> {
                    if (code != null) blocks += NotePastedText.code(code)
                    fence = if (code == null) mutableListOf() else null
                }
                code != null -> code += line
                content.isNotEmpty() && !isRule(content) -> {
                    val (type, done, text) = line(content)
                    val indent = levels.of(line, isList = type in LISTS).coerceAtMost(NOTE_MAX_INDENT)
                    blocks += NoteBlock("", type ?: inherited, indent, done, NoteInlineReader.read(text))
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

        fun of(line: String, isList: Boolean): Int {
            val width = line.takeWhile { it == ' ' || it == '\t' }.sumOf { if (it == '\t') TAB_WIDTH else 1 }
            if (isList || width > 0) widths.removeAll { it >= width } else widths.clear()
            return widths.size.also { if (isList) widths += width }
        }
    }

    /** A line without its prefix, which gave the [type]; `null` when it had none. */
    private data class Line(val type: PageBlockType?, val done: Boolean, val text: String)

    private fun line(content: String): Line {
        val (type, match) = PREFIXES.firstNotNullOfOrNull { (type, prefix) -> prefix.find(content)?.let { type to it } }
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
        PageBlockType.NUMBER to Regex("^\\d{1,3}[.)] +(.*)$"),
        PageBlockType.QUOTE to Regex("^> ?(.*)$"),
    )
}
