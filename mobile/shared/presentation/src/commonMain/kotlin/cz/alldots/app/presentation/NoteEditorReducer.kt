package cz.alldots.app.presentation

import cz.alldots.app.domain.InlineRun
import cz.alldots.app.domain.note.NoteBlock
import cz.alldots.app.domain.note.NoteCaret
import cz.alldots.app.domain.note.NoteChange
import cz.alldots.app.domain.note.NoteInlineMarks
import cz.alldots.app.domain.note.NoteLinks
import cz.alldots.app.domain.note.NoteMerge
import cz.alldots.app.domain.note.NotePaste
import cz.alldots.app.domain.note.NoteRanges
import cz.alldots.app.domain.note.NoteRunStyles
import cz.alldots.app.domain.note.NoteRuns
import cz.alldots.app.domain.note.NoteStretch
import cz.alldots.app.domain.note.NoteStructure
import cz.alldots.app.domain.note.NoteToggles
import cz.alldots.app.domain.note.NoteTyping
import cz.alldots.app.domain.note.NoteWords

/**
 * What an editing action does to the blocks: the blocks after it, whether the cursor moves (and where; `null` ends
 * editing) and a format waiting for the next typed text: [pendingMark] switches it where the cursor stands, [caretMark] is the one
 * the text typed where the cursor went has. [typed] is the note as it was typed, before its Markdown
 * prefix or marks made [blocks] of it: undo takes back the two one after the other. The document rules are the
 * domain's; this only routes.
 */
internal data class NoteReduction(
    val blocks: List<NoteBlock>,
    val movesCaret: Boolean = false,
    val caret: NoteCaret? = null,
    val pendingMark: NoteEditorMark? = null,
    val caretMark: NoteEditorMark? = null,
    val typed: List<NoteBlock>? = null,
)

internal object NoteEditorReducer {

    /** What [action], which may be several edits in one, does to [blocks]. */
    fun reduce(blocks: List<NoteBlock>, action: NoteEditorAction.Edit, newId: () -> String): NoteReduction =
        when (action) {
            is NoteEditorAction.Batch ->
                action.actions.filterIsInstance<NoteEditorAction.Edit>().fold(NoteReduction(blocks)) { done, next ->
                    val step = reduce(done.blocks, next, newId)
                    if (step.movesCaret) step.copy(typed = null) else done.copy(blocks = step.blocks)
                }
            is NoteEditorAction.Typing -> typing(blocks, action, newId)
            is NoteEditorAction.Structure -> structure(blocks, action)
            is NoteEditorAction.Arrangement -> arrangement(blocks, action, newId)
        }

    private fun typing(blocks: List<NoteBlock>, action: NoteEditorAction.Typing, newId: () -> String): NoteReduction =
        when (action) {
            is NoteEditorAction.SetRuns -> setRuns(blocks, action)
            is NoteEditorAction.Enter ->
                NoteTyping.enter(blocks, NoteCaret(action.blockId, action.offset), newId, action.folded).moved()
            is NoteEditorAction.AddChild -> NoteToggles.addChild(blocks, action.blockId, newId).moved()
            is NoteEditorAction.BackspaceAtStart -> NoteTyping.backspaceAtStart(blocks, action.blockId, newId).moved()
            is NoteEditorAction.DeleteAtEnd -> NoteTyping.deleteAtEnd(blocks, action.blockId).moved()
            is NoteEditorAction.CommandEnter -> NoteReduction(NoteTyping.commandEnter(blocks, action.blockId))
            is NoteEditorAction.Paste -> paste(blocks, action, newId).moved()
            is NoteEditorAction.ToggleMark -> toggleMark(blocks, action)
            is NoteEditorAction.SetLink -> setLink(blocks, action)
            is NoteEditorAction.ClearFormat -> restyle(blocks, action.blockId) {
                NoteRunStyles.clear(it, action.start, action.end)
            }
            is NoteEditorAction.SetColor -> restyle(blocks, action.blockId) {
                NoteRunStyles.color(it, action.start, action.end, action.color?.toDomain())
            }
            is NoteEditorAction.SetHighlight -> restyle(blocks, action.blockId) {
                NoteRunStyles.highlight(it, action.start, action.end, action.color?.toDomain())
            }
        }

    private fun structure(blocks: List<NoteBlock>, action: NoteEditorAction.Structure): NoteReduction =
        when (action) {
            // A block becomes a page only through the subpage operation.
            is NoteEditorAction.SetType if action.type == NoteEditorBlockType.PAGE -> NoteReduction(blocks)
            is NoteEditorAction.ToggleType if action.type == NoteEditorBlockType.PAGE -> NoteReduction(blocks)
            is NoteEditorAction.SetType -> NoteReduction(
                NoteStructure.setType(blocks, action.blockIds.toSet(), action.type.toDomain(), action.toggle),
            )
            is NoteEditorAction.ToggleType ->
                NoteReduction(NoteStructure.toggleType(blocks, action.blockIds.toSet(), action.type.toDomain()))
            is NoteEditorAction.ShiftIndent ->
                NoteReduction(NoteStructure.shiftIndent(blocks, action.blockIds.toSet(), action.delta))
            is NoteEditorAction.ToggleDone -> NoteReduction(NoteStructure.toggleDone(blocks, action.blockId))
        }

    private fun arrangement(
        blocks: List<NoteBlock>,
        action: NoteEditorAction.Arrangement,
        newId: () -> String,
    ): NoteReduction =
        when (action) {
            is NoteEditorAction.Move ->
                NoteReduction(
                    NoteStructure.move(blocks, action.blockIds.toSet(), action.targetIndex, action.indentDelta),
                )
            is NoteEditorAction.Duplicate ->
                NoteReduction(NoteStructure.duplicate(blocks, action.blockIds.toSet(), newId))
            is NoteEditorAction.Delete ->
                NoteReduction(NoteStructure.delete(blocks, action.blockIds.toSet(), newId), movesCaret = true)
            is NoteEditorAction.ReplaceRange -> NoteRanges.replace(
                blocks,
                action.start.toDomain(),
                action.end.toDomain(),
                action.blocks.map { it.toDomain() },
                newId,
            ).moved()
            is NoteEditorAction.MoveRange -> NoteRanges.move(
                blocks,
                NoteStretch(action.start.toDomain(), action.end.toDomain()),
                action.target.toDomain(),
                action.blocks.map { it.toDomain() },
                newId,
            ).moved()
            NoteEditorAction.TapBelow -> NoteStructure.tapBelow(blocks, newId).moved()
        }

    private fun NoteChange.moved() = NoteReduction(blocks, movesCaret = true, caret = caret)

    private fun paste(blocks: List<NoteBlock>, action: NoteEditorAction.Paste, newId: () -> String): NoteChange {
        val start = NoteCaret(action.blockId, action.offset)
        val end = action.end?.toDomain() ?: return NotePaste.paste(blocks, start, action.text, newId)
        return NotePaste.replace(blocks, start, end, action.text, newId)
    }

    /**
     * The typed text; a Markdown prefix at the start of a text block then turns it into its type, and a closing mark
     * formats the stretch it ends. An editor in which marks close also makes a block code by three back quotes.
     */
    private fun setRuns(blocks: List<NoteBlock>, action: NoteEditorAction.SetRuns): NoteReduction {
        val runs = action.runs.map { it.toDomain() }
        val from = action.from?.map { it.toDomain() }
        val now = blocks.firstOrNull { it.id == action.blockId }?.runs.orEmpty()
        val merged = if (from == null) runs else NoteMerge.runs(from, runs, now)
        val typed = NoteStructure.setRuns(blocks, action.blockId, merged)
        val prefixed = if (action.appliesPrefix) NoteTyping.applyPrefix(typed, action.blockId) else null
        // The cursor counts in the text as it was typed, not in one a change from elsewhere was merged into.
        val closing = action.closesMarkAt?.takeIf { merged == runs }
        val code = closing?.let { NoteTyping.startCode(typed, action.blockId) }
        if (code != null) return code.moved().copy(typed = typed, caretMark = NoteEditorMark.CODE)
        val marked = prefixed ?: closing?.let { NoteInlineMarks.close(typed, NoteCaret(action.blockId, it)) }
        return marked?.moved()?.copy(typed = typed) ?: NoteReduction(typed)
    }

    /** The runs of [blockId] changed by [change]. */
    private fun restyle(
        blocks: List<NoteBlock>,
        blockId: String,
        change: (List<InlineRun>) -> List<InlineRun>,
    ) = NoteReduction(blocks.map { if (it.id == blockId) it.copy(runs = change(it.runs)) else it })

    private fun toggleMark(blocks: List<NoteBlock>, action: NoteEditorAction.ToggleMark): NoteReduction {
        val block = blocks.firstOrNull { it.id == action.blockId } ?: return NoteReduction(blocks)
        val range = if (action.end > action.start) action.start until action.end else
            NoteWords.wordAround(block.plainText, action.start)
        return if (range == null) {
            NoteReduction(blocks, pendingMark = action.mark)
        } else {
            val runs = NoteRuns.toggle(block.runs, range.first, range.last + 1, action.mark.toDomain())
            NoteReduction(blocks.map { if (it.id == block.id) it.copy(runs = runs) else it })
        }
    }

    /**
     * A selection gets the link; without one the address is inserted at the cursor as linked text; at an existing
     * link only its address changes, and `null` takes the link away.
     */
    private fun setLink(blocks: List<NoteBlock>, action: NoteEditorAction.SetLink): NoteReduction {
        val block = blocks.firstOrNull { it.id == action.blockId } ?: return NoteReduction(blocks)
        val address = action.address?.let(NoteWords::linkAddress)
        val existing = NoteLinks.range(block.runs, action.start)
        val runs = when {
            action.end > action.start -> NoteRuns.link(block.runs, action.start, action.end, address)
            existing != null -> NoteRuns.link(block.runs, existing.first, existing.last + 1, address)
            address == null -> block.runs
            else -> {
                val inserted = NoteRuns.insert(block.runs, action.start, address)
                NoteRuns.link(inserted, action.start, action.start + address.length, address)
            }
        }
        return NoteReduction(blocks.map { if (it.id == block.id) it.copy(runs = runs) else it })
    }
}
