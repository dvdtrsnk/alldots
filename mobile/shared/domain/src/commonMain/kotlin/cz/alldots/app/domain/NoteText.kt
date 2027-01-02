package cz.alldots.app.domain

/** The number the editor writes for every item of a numbered list. */
private const val LIST_NUMBER = "1"
private val NUMBER_WITH_DOT = Regex("^\\d+\\.")

/**
 * The text a person reads of a note stored as the canonical [markdown]: the words of each block on a line of their own,
 * without the marks of the block and of its styles. An empty block gives no line.
 *
 * A line whose number is no place in a list, as a date, is text and keeps it. The number of an item stays too, as a
 * person may have typed it as a part of the text, unless it is [LIST_NUMBER] before anything but another number with a
 * dot.
 */
fun noteText(markdown: String): String {
    val lines = markdown.split("\n")
    return PageMarkdown.parse(markdown)
        .map { block -> listOfNotNull(block.typedNumber(lines), block.plainText.ifEmpty { null }).joinToString(" ") }
        .filter { it.isNotBlank() }
        .joinToString("\n")
}

/** The number with its dot that [this] item has in [lines] and that stays in its text; `null` for none. */
private fun PageBlock.typedNumber(lines: List<String>): String? {
    if (type != PageBlockType.NUMBER) return null
    val number = lines[lastLine].trim().takeWhile { it.isDigit() }
    val isMark = number == LIST_NUMBER && !NUMBER_WITH_DOT.containsMatchIn(plainText)
    return "$number.".takeUnless { isMark || number.isEmpty() }
}
