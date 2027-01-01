package cz.alldots.app.domain

/**
 * The text a person reads of a note stored as the canonical [markdown]: the words of each block on a line of their own,
 * without the marks of the block and of its styles. A block without words gives no line.
 */
fun noteText(markdown: String): String =
    PageMarkdown.parse(markdown).map { it.plainText }.filter { it.isNotBlank() }.joinToString("\n")
