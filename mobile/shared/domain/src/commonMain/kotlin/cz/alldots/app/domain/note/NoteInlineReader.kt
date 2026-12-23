package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageInlineSyntax
import cz.alldots.app.domain.PageLinkDestination
import cz.alldots.app.domain.isAsciiPunctuation

/**
 * Reads the inline formats of one line of Markdown written elsewhere: emphasis with stars and underscores, strike,
 * code, links, bare web addresses, escapes and the character references of Markdown's own characters. An image leaves
 * its description, and a link whose address no note opens leaves its text.
 */
internal object NoteInlineReader {
    fun read(source: String): List<InlineRun> {
        val runs = mutableListOf<InlineRun>()
        Scanner(source, InlineRun(""), runs).scan()
        return NoteRuns.concat(runs, emptyList())
    }

    /** Scans [source], all of it in the format [style], whose text is empty. */
    private class Scanner(
        private val source: String,
        private val style: InlineRun,
        private val runs: MutableList<InlineRun>,
    ) {
        private var pos = 0
        private val at: (Int) -> Char? = source::getOrNull

        fun scan() {
            while (pos < source.length) if (!formatted()) take(source[pos].toString(), 1)
        }

        private fun formatted(): Boolean = when (source[pos]) {
            '\\', '&' -> literal()
            '`' -> code()
            '!' -> at(pos + 1) == '[' && link(pos + 1, isImage = true)
            '[' -> link(pos, isImage = false)
            '<' -> address(BRACKETED, trims = false)
            'h', 'H' -> !PageInlineSyntax.isWordChar(at(pos - 1)) && address(BARE, trims = true)
            '*', '_' -> emphasis(source[pos])
            '~' -> stretch("~~", canClose = { at(it + 2) != '~' }) { it.copy(strike = true) }
            else -> false
        }

        /** [text] stands for the next [length] characters. */
        private fun take(text: String, length: Int, format: InlineRun = style): Boolean {
            runs += format.copy(text = text)
            pos += length
            return true
        }

        /** An escaped mark, or the character reference of one. */
        private fun literal(): Boolean {
            val escaped = at(pos + 1)?.takeIf { source[pos] == '\\' && isAsciiPunctuation(it) }
            val reference = REFERENCES.firstOrNull { source.startsWith(it.first, pos) }
            return when {
                escaped != null -> take(escaped.toString(), 2)
                reference != null -> take(reference.second, reference.first.length)
                else -> false
            }
        }

        private fun code(): Boolean {
            val fence = PageInlineSyntax.fenceLength(source, pos)
            val end = PageInlineSyntax.codeSpanEnd(source, pos)
            if (end < 0) return take(source.substring(pos, pos + fence), fence)
            val content = source.substring(pos + fence, end - fence)
            val isPadded = content.startsWith(' ') && content.endsWith(' ') && content.isNotBlank()
            return take(if (isPadded) content.drop(1).dropLast(1) else content, end - pos, style.copy(code = true))
        }

        private fun link(open: Int, isImage: Boolean): Boolean {
            val end = PageInlineSyntax.findLinkTextEnd(source, open)
            val (address, behind) = (if (end < 0) null else destination(source, end + 1)) ?: return false
            val opens = !isImage && style.link == null && OPENED.containsMatchIn(address)
            Scanner(source.substring(open + 1, end), if (opens) style.copy(link = address) else style, runs).scan()
            pos = behind
            return true
        }

        private fun address(pattern: Regex, trims: Boolean): Boolean {
            val match = pattern.matchAt(source, pos)?.takeIf { style.link == null } ?: return false
            val written = match.groupValues[1]
            val address = if (trims) trimmed(written) else written
            return take(address, match.value.length - (written.length - address.length), style.copy(link = address))
        }

        private fun emphasis(mark: Char): Boolean {
            val isInWord = mark == '_' && PageInlineSyntax.isWordChar(at(pos - 1))
            val closes = { behind: Int -> mark != '_' || !PageInlineSyntax.isWordChar(at(behind)) }
            // Of three marks in a row the outer two are strong, and of a stretch's marks the last ones close it.
            return !isInWord && (
                stretch("$mark$mark", { at(it + 2) != mark && closes(it + 2) }) { it.copy(bold = true) } ||
                    stretch("$mark", { isSingle(it, mark) && closes(it + 1) }) { it.copy(italic = true) }
                )
        }

        /** Whether the mark at [index] is left over from the pairs beside it. */
        private fun isSingle(index: Int, mark: Char): Boolean {
            var start = index
            while (start > pos + 1 && at(start - 1) == mark) start -= 1
            return at(index + 1) != mark && (index - start) % 2 == 0
        }

        /** Text between two [token]s that touch it; [canClose] says which of them can end it. */
        private fun stretch(token: String, canClose: (Int) -> Boolean, format: (InlineRun) -> InlineRun): Boolean {
            val start = pos + token.length
            val opens = source.startsWith(token, pos) && !PageInlineSyntax.isSpace(at(start))
            val end = if (!opens) -1 else PageInlineSyntax.findDelimiter(source, start, token) {
                it > start && !PageInlineSyntax.isSpace(at(it - 1)) && canClose(it)
            }
            if (end < 0) return false
            Scanner(source.substring(start, end), format(style), runs).scan()
            pos = end + token.length
            return true
        }
    }

    private val BRACKETED = Regex("<((?:https?://|mailto:)[^\\s<>]+)>", RegexOption.IGNORE_CASE)
    private val BARE = Regex("(https?://[^\\s<]+)", RegexOption.IGNORE_CASE)
    private val TITLED = Regex("\\(([^\\s()]+)\\s+(?:\"[^\"]*\"|'[^']*')\\s*\\)")

    /** The addresses a note opens. */
    private val OPENED = Regex("^(?:https?|mailto|alldots):", RegexOption.IGNORE_CASE)
    private val REFERENCES = listOf("&amp;" to "&", "&lt;" to "<", "&gt;" to ">", "&quot;" to "\"", "&#39;" to "'")

    /** The address of a link in the parentheses at [index], without its title, and where the link ends. */
    private fun destination(source: String, index: Int): Pair<String, Int>? =
        PageLinkDestination.parse(source, index)
            ?: TITLED.matchAt(source, index)?.let { it.groupValues[1] to it.range.last + 1 }

    /** A bare address does not hold the punctuation behind it, nor a parenthesis it does not open. */
    private fun trimmed(address: String): String {
        var end = address.length
        while (end > 0 && (address[end - 1] in ".,;:!?'\"*_~" || closesNothing(address.take(end)))) end -= 1
        return address.take(end)
    }

    private fun closesNothing(address: String): Boolean =
        address.endsWith(')') && address.count { it == ')' } > address.count { it == '(' }
}
