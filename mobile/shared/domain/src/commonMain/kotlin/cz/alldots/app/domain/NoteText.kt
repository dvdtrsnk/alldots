package cz.alldots.app.domain

/** The number the editor writes for every item of a numbered list. */
private const val LIST_NUMBER = "1"
private val NUMBER_WITH_DOT = Regex("^\\d+\\.")

/**
 * The text a person reads of a note stored as the canonical [markdown]: the words of each block on a line of their own,
 * without the marks of the block and of its styles. An empty block gives no line.
 *
 * A note typed in the card of a task is stored as it was typed, so a line that begins with a date reads as an item of a
 * numbered list. The number of an item therefore stays, unless it is [LIST_NUMBER] before anything but another number
 * with a dot, and a line of such a number alone is kept.
 */
fun noteText(markdown: String): String {
    val lines = markdown.split("\n")
    return PageMarkdown.parse(markdown)
        .map { block -> listOfNotNull(block.typedNumber(lines), block.plainText.ifEmpty { null }).joinToString(" ") }
        .filter { it.isNotBlank() }
        .joinToString("\n")
}

/** The number with its dot that [this] item has in [lines] and a person reads as a part of the text; `null` for none. */
private fun PageBlock.typedNumber(lines: List<String>): String? {
    if (type != PageBlockType.NUMBER) return null
    val number = lines[lastLine].trim().takeWhile { it.isDigit() }
    val isMark = number == LIST_NUMBER && !NUMBER_WITH_DOT.containsMatchIn(plainText)
    return "$number.".takeUnless { isMark || number.isEmpty() }
}
