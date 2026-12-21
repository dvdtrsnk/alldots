package cz.alldots.app.domain.note

import cz.alldots.app.domain.PageBlockType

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
        if (from < 0 || to < from || (from == to && end.offset < start.offset)) return NoteChange(blocks, start)
        val first = blocks[from]
        val last = blocks[to]
        val keepsFirst = first.type == PageBlockType.PAGE && start.offset > 0
        val keepsLast = last.type == PageBlockType.PAGE && end.offset == 0 && (to > from || !keepsFirst)
        val head = first.takeIf { it.type != PageBlockType.PAGE }
            ?.let { it.copy(runs = NoteRuns.slice(it.runs, 0, start.offset)) }
        val tail = last.takeIf { it.type != PageBlockType.PAGE }
            ?.let { it.copy(runs = NoteRuns.slice(it.runs, end.offset, Int.MAX_VALUE)) }
        val before = blocks.take(from) + listOfNotNull(first.takeIf { keepsFirst })
        val after = listOfNotNull(last.takeIf { keepsLast }) + blocks.drop(to + 1)
        val kept = (before + after).mapNotNull { it.pageId }.toSet()
        val fitted = inserted.map { it.fitted(kept, first.indent, newId) }
        val middle = joined(head, fitted, tail, NoteBlock(newId(), PageBlockType.TEXT, first.indent))
        return NoteChange(NoteDocument.normalize(before + middle.blocks + after, newId), middle.caret)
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
