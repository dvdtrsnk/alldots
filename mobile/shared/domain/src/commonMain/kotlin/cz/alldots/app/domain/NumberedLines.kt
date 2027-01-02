package cz.alldots.app.domain

private const val FIRST_NUMBER = "1"
private const val MAX_INDENT = 5
private const val INDENT_WIDTH = 2
private val NUMBERED_LINE = Regex("(\\d+)\\.(?: +([\\s\\S]*))?")
private val NUMBER_START = Regex("\\d+\\.(?:[ \u00A0]|\\d{4}(?!\\d)|(?![\\s\\S]))")

/** A line `number. rest`; [rest] is what follows the spaces after the dot, or after the bracket in a pasted line. */
internal class NumberedLine(val number: String, val rest: String)

/**
 * Which lines `number. rest` are items of a numbered list, as `parseMarkdown` of `shared/block-model` decides it. Such a
 * line is an item when its number is `1` or the item's place in its list ([ListPlaces]), and when what follows does not
 * begin as the rest of a date does ([beginsWithNumber]). Any other one is text with its number.
 */
internal object NumberedLines {
    /** The number and the rest of [line], or `null` when it is no such line. Spaces around it do not count. */
    fun of(line: String): NumberedLine? =
        NUMBERED_LINE.matchEntire(line.trim())?.let { NumberedLine(it.groupValues[1], it.groupValues[2]) }

    /** The indent an item has on [line]. */
    fun indentOf(line: String): Int = (line.takeWhile { it == ' ' }.length / INDENT_WIDTH).coerceIn(0, MAX_INDENT)

    /** Whether [content], without its leading spaces, begins as `12. 2026` and `12.2026` do. */
    fun beginsWithNumber(content: String): Boolean = NUMBER_START.matchesAt(content.trimStart(' '), 0)

    /** Whether [line] begins with two such numbers, as a date does: it is text, whatever stands around it. */
    fun isDate(line: String): Boolean = of(line)?.let { beginsWithNumber(it.rest) } == true

    /** [line], which begins with a number and a dot, with that dot escaped. */
    fun escaped(line: String): String = line.replaceFirst(".", "\\.")

    /** The line of an item with [number] in place of its own; a line without a number, as a comment, stays. */
    fun renumbered(line: String, number: String): String {
        val own = of(line)?.number ?: return line
        return line.replaceFirst(own, number)
    }
}

/**
 * Counts the numbered items at each indent, as the editor numbers them: any other block ends the count at its own indent
 * and the deeper ones, a numbered item only at the deeper ones.
 */
internal class ListPlaces {
    private val counts = IntArray(MAX_INDENT + 1)

    /** The number for the next item at [indent]: [number] when that is its place there, otherwise `1`. */
    fun numberFor(number: String?, indent: Int): String = number?.takeIf { isPlace(it, indent) } ?: FIRST_NUMBER

    /** Whether [line] at [indent] is read as an item when it comes next. */
    fun takes(line: NumberedLine, indent: Int): Boolean =
        (line.number == FIRST_NUMBER || isPlace(line.number, indent)) && !NumberedLines.beginsWithNumber(line.rest)

    fun add(type: PageBlockType, indent: Int) {
        val isItem = type == PageBlockType.NUMBER
        if (isItem) counts[indent] += 1
        counts.fill(0, if (isItem) indent + 1 else indent)
    }

    private fun isPlace(number: String, indent: Int): Boolean = number == (counts[indent] + 1).toString()
}
