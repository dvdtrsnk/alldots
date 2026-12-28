package cz.alldots.app.domain.note

/**
 * One block an editor shows: its [index] among all blocks, whether it folds what is under it, whether it is an open
 * toggle that holds nothing yet, and [end], the index among the shown blocks right after those under it.
 */
data class NoteOutlineRow(val index: Int, val folds: Boolean, val showsEmptyHint: Boolean, val end: Int)

/**
 * How the blocks of a note hold each other: the blocks right after one that are indented deeper are under it. An editor
 * that takes every block together with what is under it, as the Mac's does, asks here which blocks go together, which
 * can be indented and where dropped ones can stand. Which toggles are closed (`folded`) only the editor knows.
 */
object NoteOutline {

    /** The blocks shown while the toggles in [folded] are closed. */
    fun rows(blocks: List<NoteBlock>, folded: Set<String>): List<NoteOutlineRow> {
        val shown = mutableListOf<Int>()
        /** How many shown blocks stand before each block. */
        val before = IntArray(blocks.size + 1)
        var hiddenUntil = 0
        for ((index, block) in blocks.withIndex()) {
            if (index >= hiddenUntil) {
                shown += index
                if (NoteToggles.folds(block) && block.id in folded) hiddenUntil = NoteToggles.childrenEnd(blocks, index)
            }
            before[index + 1] = shown.size
        }
        return shown.map { index ->
            val folds = NoteToggles.folds(blocks[index])
            val end = NoteToggles.childrenEnd(blocks, index)
            val isOpenAndEmpty = folds && blocks[index].id !in folded && end == index + 1
            NoteOutlineRow(index, folds, isOpenAndEmpty, before[end])
        }
    }

    /** [ids] with what is under each of them, in the order of the note. */
    fun withChildren(blocks: List<NoteBlock>, ids: Set<String>): List<String> =
        roots(blocks, ids).flatMap { blocks.subList(it, NoteToggles.childrenEnd(blocks, it)) }.map { it.id }

    /**
     * The blocks that move when [ids] are indented by [delta] levels, each with what is under it; none when they
     * cannot. Indented, all go or none: the first one at most one level under the block above it. Outdented, a block
     * that would leave its toggle ([NoteToggles.indentFloor]) or the first level stays with what is under it.
     */
    fun shiftable(blocks: List<NoteBlock>, ids: Set<String>, delta: Int): List<String> {
        val roots = roots(blocks, ids)
        val first = roots.firstOrNull() ?: return emptyList()
        val moving = if (delta > 0) {
            roots.takeIf { first > 0 && blocks[first].indent <= blocks[first - 1].indent }.orEmpty()
        } else {
            roots.filter { blocks[it].indent + delta >= NoteToggles.indentFloor(blocks, it) }
        }
        return withChildren(blocks, moving.map { blocks[it].id }.toSet())
    }

    /** [folded] with every toggle that hides [blockId] opened. */
    fun revealing(blocks: List<NoteBlock>, blockId: String, folded: Set<String>): Set<String> {
        val index = blocks.indexOfFirst { it.id == blockId }
        return if (index < 0) folded else folded - holders(blocks, index).map { blocks[it].id }.toSet()
    }

    /**
     * The levels the blocks [moving] can take when they are dropped before the shown block [target] (an index among
     * [rows], their count for the end): as deep as the block above and one more, no shallower than the one below, so
     * that a block stays where the children of a toggle are, and inside an open toggle right under it.
     */
    fun dropLevels(blocks: List<NoteBlock>, folded: Set<String>, target: Int, moving: Set<String>): IntRange {
        val rows = rows(blocks, folded)
        val place = target.coerceIn(0, rows.size)
        val above = rows.take(place).lastOrNull { blocks[it.index].id !in moving } ?: return 0..0
        val below = rows.drop(place).firstOrNull { blocks[it.index].id !in moving }
        val aboveLevel = blocks[above.index].indent
        val belowLevel = below?.let { blocks[it.index].indent } ?: 0
        val deepest = (aboveLevel + 1).coerceAtMost(NOTE_MAX_INDENT)
        val isOpenToggle = above.showsEmptyHint || above.folds && belowLevel > aboveLevel
        return (if (isOpenToggle) deepest else belowLevel.coerceAtMost(deepest))..deepest
    }

    /** The indices of the blocks of [ids] that are not under another one of them. */
    private fun roots(blocks: List<NoteBlock>, ids: Set<String>): List<Int> {
        val roots = mutableListOf<Int>()
        var end = 0
        for ((index, block) in blocks.withIndex()) {
            if (index >= end && block.id in ids) {
                roots += index
                end = NoteToggles.childrenEnd(blocks, index)
            }
        }
        return roots
    }
}

/** The indices of the blocks the one at [index] is under, the nearest first. */
internal fun holders(blocks: List<NoteBlock>, index: Int): List<Int> {
    val holders = mutableListOf<Int>()
    var level = blocks[index].indent
    for (above in index - 1 downTo 0) {
        if (blocks[above].indent < level) {
            level = blocks[above].indent
            holders += above
        }
    }
    return holders
}
