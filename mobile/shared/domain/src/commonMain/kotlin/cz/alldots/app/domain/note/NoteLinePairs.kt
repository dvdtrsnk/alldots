package cz.alldots.app.domain.note

/** The pairs of [befores] and [afters], in order, that are the most alike together; the earliest of equal ones. */
internal fun likestPairs(befores: List<String>, afters: List<String>): List<Pair<Int, Int>> {
    if (befores.size.toLong() * afters.size > NOTE_MERGE_MAX_CELLS) return befores.indices.zip(afters.indices)
    val pairs = LineTable(befores, afters).pairs()
    val rewritten = pairs.isEmpty() && befores.size == afters.size
    return if (rewritten) befores.indices.zip(afters.indices) else pairs
}

/** How alike each two lines are and, for each two suffixes of the lines, how alike their best pairs are together. */
private class LineTable(private val befores: List<String>, private val afters: List<String>) {
    private val alike = befores.map { before ->
        IntArray(afters.size) { column ->
            val after = afters[column]
            splitLikeness(before, after, afters.getOrNull(column + 1)) ?: likeness(before, after)
        }
    }
    private val best = List(befores.size + 1) { IntArray(afters.size + 1) }

    init {
        for (row in befores.indices.reversed()) {
            for (column in afters.indices.reversed()) {
                best[row][column] = maxOf(paired(row, column), best[row + 1][column], best[row][column + 1])
            }
        }
    }

    /** How alike the best pairs from here are together when these two lines are one of them; 0 when they are unlike. */
    private fun paired(row: Int, column: Int) =
        if (alike[row][column] > 0) alike[row][column] + best[row + 1][column + 1] else 0

    fun pairs(): List<Pair<Int, Int>> {
        val pairs = mutableListOf<Pair<Int, Int>>()
        var row = 0
        var column = 0
        while (row < befores.size && column < afters.size && best[row][column] > 0) {
            when (best[row][column]) {
                paired(row, column) -> pairs += row++ to column++
                best[row + 1][column] -> row += 1
                else -> column += 1
            }
        }
        return pairs
    }
}

/** Whether [text] was written on from [before], which is not empty, and is not another text. */
internal fun isWrittenOnFrom(before: String, text: String) = before.isNotEmpty() && likeness(before, text) > 0

/** How alike [before] is to its first part, when its rest was moved to the [next] line and both may go on; or `null`. */
private fun splitLikeness(before: String, after: String, next: String?): Int? {
    // Both parts can go on with the same letter, so each place up to the first other letter may be the split.
    val places = 1..minOf(before.commonPrefixWith(after).length, before.length - 1)
    val isSplit = next != null && places.any { next.startsWith(before.substring(it)) }
    return if (isSplit) 2 * (1 + before.length) else null
}

private const val WHOLE_REST = 3

/**
 * How much of two lines is the same at their start and end, 0 for two different lines; an empty line is any line, but
 * less so than one with a letter in common. All
 * of the shorter one counts when the rest of it, more than a letter or two that any word may hold, stands in one piece
 * in the longer one, written on at both its ends.
 */
internal fun likeness(before: String, after: String): Int {
    val (short, long) = if (before.length <= after.length) before to after else after to before
    val start = short.commonPrefixWith(long).length
    val end = minOf(short.commonSuffixWith(long).length, short.length - start)
    val rest = short.substring(start, short.length - end)
    val isWhole = start + end > 0 && rest.length >= WHOLE_REST && rest in long.substring(start, long.length - end)
    return when {
        short.isEmpty() -> 1
        isWhole -> 2 * (1 + short.length)
        (start + end) * 2 < short.length -> 0
        else -> 2 * (1 + start + end)
    }
}
