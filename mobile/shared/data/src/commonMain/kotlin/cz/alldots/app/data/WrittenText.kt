package cz.alldots.app.data

/**
 * The lines of [text] that [base] does not hold, in order, equal lines counted: what a person wrote themselves, without
 * what others wrote before. The whole text without a base.
 */
internal fun writtenBeyond(base: String?, text: String): String {
    if (base == null) return text
    val known = base.lines().groupingBy { it }.eachCount().toMutableMap()
    return text.lines().filter { line ->
        val count = known[line] ?: 0
        if (count > 0) known[line] = count - 1
        count == 0
    }.joinToString("\n")
}
