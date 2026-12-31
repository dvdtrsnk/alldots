package cz.alldots.app.presentation

import cz.alldots.app.domain.SempReview
import cz.alldots.app.domain.SempReviewMark
import cz.alldots.app.domain.note.NoteDocument

/** A block the reply took out of the page, drawn before the block [beforeBlockId], at the end without one. */
data class NoteEditorGhost(val beforeBlockId: String?, val block: NoteEditorBlock)

/** What a reply changed in the page: the blocks it added or rewrote, and those it took out. */
data class NoteEditorReview(
    val added: Set<String> = emptySet(),
    val changed: Set<String> = emptySet(),
    val removed: List<NoteEditorGhost> = emptyList(),
)

/**
 * Finds the blocks of a review among the blocks of the editor. The server names no block, so they are paired in page
 * order by type and text; a block the person has rewritten since gets no mark.
 */
internal fun reviewMarks(review: SempReview, blocks: List<NoteEditorBlock>): NoteEditorReview {
    var next = 0
    val marked = review.segments.filter { it.markdown.isNotBlank() }.flatMap { segment ->
        NoteDocument.read(segment.markdown) { "removed-${next++}" }.map { segment.mark to it }
    }
    val drawn = marked.map { it.second }.toEditor()
    val kept = marked.indices.filter { marked[it].first != SempReviewMark.REMOVED }
    val places = pairs(kept.map { drawn[it].key() }, blocks.map { it.key() })
    val placeOf = kept.indices.associate { kept[it] to places[it] }
    val added = mutableSetOf<String>()
    val changed = mutableSetOf<String>()
    val removed = mutableListOf<NoteEditorGhost>()
    val waiting = mutableListOf<NoteEditorBlock>()
    var after = 0
    marked.forEachIndexed { index, (mark, _) ->
        if (mark == SempReviewMark.REMOVED) {
            waiting += drawn[index]
            return@forEachIndexed
        }
        val place = placeOf[index] ?: return@forEachIndexed
        waiting.forEach { removed += NoteEditorGhost(blocks[place].id, it) }
        waiting.clear()
        after = place + 1
        if (mark == SempReviewMark.ADDED) added += blocks[place].id
        if (mark == SempReviewMark.CHANGED) changed += blocks[place].id
    }
    val following = blocks.getOrNull(after)?.id
    waiting.forEach { removed += NoteEditorGhost(following, it) }
    return NoteEditorReview(added, changed, removed)
}

private fun NoteEditorBlock.key() = type to runs.joinToString("") { it.text }.trim()

/** For each of [wanted] its place in [found] along their longest common subsequence, or `null`. */
private fun <T> pairs(wanted: List<T>, found: List<T>): List<Int?> {
    val lengths = Array(wanted.size + 1) { IntArray(found.size + 1) }
    for (i in wanted.indices.reversed()) {
        for (j in found.indices.reversed()) {
            lengths[i][j] =
                if (wanted[i] == found[j]) lengths[i + 1][j + 1] + 1 else maxOf(lengths[i + 1][j], lengths[i][j + 1])
        }
    }
    val places = MutableList<Int?>(wanted.size) { null }
    var i = 0
    var j = 0
    while (i < wanted.size && j < found.size) {
        when {
            wanted[i] == found[j] -> {
                places[i] = j
                i++
                j++
            }
            lengths[i + 1][j] >= lengths[i][j + 1] -> i++
            else -> j++
        }
    }
    return places
}
