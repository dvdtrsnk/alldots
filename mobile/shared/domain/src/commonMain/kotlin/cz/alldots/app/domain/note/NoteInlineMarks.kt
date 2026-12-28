package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType

/**
 * Markdown around a stretch of text, applied when its closing mark is typed: `**bold**`, `__bold__`, `*italic*`,
 * `_italic_`, `~~strike~~`, `` `code` `` and `[text](address)`. An opening mark other than that of code stands at the
 * start of a word, and in code only a back quote closes anything.
 */
object NoteInlineMarks {

    /**
     * The note with the stretch that the character just typed before [caret] closes formatted and its marks taken out,
     * the cursor behind it; `null` when that character closes none.
     */
    fun close(blocks: List<NoteBlock>, caret: NoteCaret): NoteChange? {
        val index = blocks.indexOfFirst { it.id == caret.blockId }
        val block = blocks.getOrNull(index)?.takeIf { it.type != PageBlockType.PAGE && !it.isCode }
        val stretch = block?.let { closed(it, caret.offset) }
        if (block == null || stretch == null) return null
        val styled = NoteRuns.slice(block.runs, stretch.start, stretch.end).map(stretch.format)
        val before = NoteRuns.slice(block.runs, 0, stretch.opening)
        val after = NoteRuns.slice(block.runs, caret.offset, Int.MAX_VALUE)
        val changed = block.copy(runs = NoteRuns.concat(before + styled, after))
        val behind = stretch.opening + stretch.end - stretch.start
        return NoteChange(blocks.replacing(index, changed), NoteCaret(block.id, behind))
    }

    /** The text from [start] to [end] that gets [format]; its opening mark is at [opening]. */
    private class Stretch(val opening: Int, val start: Int, val end: Int, val format: (InlineRun) -> InlineRun)

    private fun closed(block: NoteBlock, offset: Int): Stretch? {
        val head = block.plainText.take(offset)
        val isInCode = NoteRuns.has(block.runs, offset - 1, offset, NoteMark.CODE)
        return when (head.lastOrNull()) {
            '`' -> marked(head)
            '*', '_', '~' -> if (isInCode) null else marked(head)
            ')' -> if (isInCode) null else linked(head)
            else -> null
        }
    }

    private fun marked(head: String): Stretch? {
        val (token, mark) = MARKS.firstOrNull { head.endsWith(it.first) } ?: return null
        val end = head.length - token.length
        val opening = head.take(end).lastIndexOf(token)
        val start = opening + token.length
        val isOpened = opening >= 0 && opens(token, mark, head.getOrNull(opening - 1))
        val closes = isOpened && isContent(head.substring(start, end))
        return if (closes) Stretch(opening, start, end) { it.with(mark, true) } else null
    }

    /** Whether [token] behind the character [before] opens a stretch: a single mark is not half of a double one. */
    private fun opens(token: String, mark: NoteMark, before: Char?): Boolean =
        before == null || before.toString() != token && (mark == NoteMark.CODE || !before.isLetterOrDigit())

    private fun isContent(text: String): Boolean = text.isNotEmpty() && !text.first().isWhitespace() &&
        !text.last().isWhitespace() && !text.all { it in "*_~`" }

    private fun linked(head: String): Stretch? {
        val match = LINK.find(head) ?: return null
        val (text, address) = match.destructured
        val start = match.range.first + 1
        return Stretch(match.range.first, start, start + text.length) { it.copy(link = address) }
    }

    private val MARKS = listOf(
        "**" to NoteMark.BOLD,
        "__" to NoteMark.BOLD,
        "~~" to NoteMark.STRIKE,
        "`" to NoteMark.CODE,
        "*" to NoteMark.ITALIC,
        "_" to NoteMark.ITALIC,
    )
    private val LINK = Regex("\\[([^\\[\\]]+)\\]\\((https?://[^\\s()]+)\\)$")
}
