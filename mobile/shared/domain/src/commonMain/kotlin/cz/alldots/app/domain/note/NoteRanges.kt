package cz.alldots.app.domain.note

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.PageBlockType

/** The part of a note between two places, which may span several blocks. */
data class NoteStretch(val start: NoteCaret, val end: NoteCaret)

/**
 * Replacing a stretch of the note that may span several blocks: typing over a selection, deleting or cutting it and
 * pasting formatted blocks. The block the stretch starts in keeps its id, type and the text before the stretch; the
 * text after it, in the block it ends in, joins what stands before it; the blocks between are gone. Nothing is ever
 * written into a page block: one the stretch starts behind or ends in front of stays whole, any other one it touches is
 * removed.
 */
object NoteRanges {

    /**
     * The note with [start]..[end] replaced by [inserted], whose indents count from the block the stretch starts in and
     * whose ids are not used. The first inserted block joins the text before the stretch, and gives an empty text block
     * its type; the text after the stretch joins the last one. The cursor goes right behind what was inserted. A page
     * block is inserted only when the note does not hold its page already, otherwise its caption is, as text.
     */
    fun replace(
        blocks: List<NoteBlock>,
        start: NoteCaret,
        end: NoteCaret,
        inserted: List<NoteBlock>,
        newId: () -> String,
    ): NoteChange {
        val from = blocks.indexOfFirst { it.id == start.blockId }
        val to = blocks.indexOfFirst { it.id == end.blockId }
        val runsForward = to > from || (to == from && end.offset >= start.offset)
        if (from < 0 || !runsForward) return NoteChange(blocks, start)
        val (before, head) = blocks[from].cutAt(start.offset, keepsPage = start.offset > 0) { it.first }
        val keepsLastPage = end.offset == 0 && (to > from || before == null)
        val (after, tail) = blocks[to].cutAt(end.offset, keepsPage = keepsLastPage) { it.second }
        val above = blocks.take(from) + listOfNotNull(before)
        val below = listOfNotNull(after) + blocks.drop(to + 1)
        val kept = (above + below).mapNotNull { it.pageId }.toSet()
        val level = blocks[from].indent
        val fitted = inserted.map { it.fitted(kept, level, newId) }
        val middle = joined(head, fitted, tail, NoteBlock(newId(), PageBlockType.TEXT, level))
        return NoteChange(NoteDocument.normalize(above + middle.blocks + below, newId), middle.caret)
    }

    /**
     * [stretch] moved to [target], which is outside of it, as the blocks [taken] that hold what it held. It is taken out
     * first, so a subpage in it is moved and not copied; a [target] behind it in the block it ends in follows the text
     * there to where that text joins what stands before the stretch, and one in the caption of a page block that goes
     * with the stretch gives way to where the stretch was.
     */
    fun move(
        blocks: List<NoteBlock>,
        stretch: NoteStretch,
        target: NoteCaret,
        taken: List<NoteBlock>,
        newId: () -> String,
    ): NoteChange {
        val left = replace(blocks, stretch.start, stretch.end, emptyList(), newId)
        val behind = target.offset - stretch.end.offset
        val follows = target.blockId == stretch.end.blockId && behind >= 0 &&
            blocks.none { it.id == target.blockId && it.type == PageBlockType.PAGE }
        val joined = left.caret?.takeIf { follows }?.let { it.copy(offset = it.offset + behind) }
        val kept = target.takeIf { place -> left.blocks.any { it.id == place.blockId } }
        val place = joined ?: kept ?: left.caret ?: target
        return replace(left.blocks, place, place, taken, newId)
    }

    /**
     * A block at one end of the stretch: the page block that stays whole beside it, or the block with the [part] of its
     * text outside the stretch.
     */
    private fun NoteBlock.cutAt(
        offset: Int,
        keepsPage: Boolean,
        part: (Pair<List<InlineRun>, List<InlineRun>>) -> List<InlineRun>,
    ): Pair<NoteBlock?, NoteBlock?> =
        if (type == PageBlockType.PAGE) {
            takeIf { keepsPage } to null
        } else {
            null to copy(runs = part(NoteRuns.split(runs, offset)))
        }

    /** What stands in the place of the stretch: [head], [inserted] and [tail] joined; [empty] when nothing is left. */
    private fun joined(
        head: NoteBlock?,
        inserted: List<NoteBlock>,
        tail: NoteBlock?,
        empty: NoteBlock,
    ): NoteChange {
        val placed = when {
            head == null -> inserted
            inserted.isEmpty() -> listOf(head)
            inserted.first().type == PageBlockType.PAGE ->
                if (head.plainText.isEmpty()) inserted else listOf(head) + inserted
            else -> listOf(opened(head, inserted.first())) + inserted.drop(1)
        }
        val last = placed.lastOrNull()
        return when {
            last == null -> (tail ?: empty).let { NoteChange(listOf(it), NoteCaret(it.id, 0)) }
            last.type == PageBlockType.PAGE -> {
                val below = empty.copy(runs = tail?.runs.orEmpty())
                NoteChange(placed + below, NoteCaret(below.id, 0))
            }
            else -> {
                val closed = last.copy(runs = NoteRuns.concat(last.runs, tail?.runs.orEmpty()))
                NoteChange(placed.dropLast(1) + closed, NoteCaret(last.id, last.plainText.length))
            }
        }
    }

    /** [head] with the text of [first] behind its own; an empty text block takes the type of [first] too. */
    private fun opened(head: NoteBlock, first: NoteBlock): NoteBlock {
        val takesType = head.plainText.isEmpty() && first.type != PageBlockType.TEXT
        val shape = if (takesType) head.copy(type = first.type, done = first.done, toggle = first.toggle) else head
        return shape.copy(runs = NoteRuns.concat(head.runs, first.runs))
    }

    private fun NoteBlock.fitted(kept: Set<String>, base: Int, newId: () -> String): NoteBlock {
        val isCopy = type == PageBlockType.PAGE && (pageId == null || pageId in kept)
        return copy(
            id = newId(),
            type = if (isCopy) PageBlockType.TEXT else type,
            pageId = pageId.takeIf { !isCopy },
            indent = (base + indent).coerceIn(0, NOTE_MAX_INDENT),
        )
    }
}
