package cz.alldots.app.presentation

import cz.alldots.app.domain.note.NoteOutline

/** A block an editor shows, as the domain's `NoteOutlineRow` describes it. */
data class NoteEditorOutlineRow(val index: Int, val folds: Boolean, val showsEmptyHint: Boolean, val end: Int)

/** The levels dropped blocks can take, from [shallowest] to [deepest]. */
data class NoteEditorDropLevels(val shallowest: Int, val deepest: Int)

/**
 * How the blocks of a note hold each other, for an editor that takes a block together with everything under it. It
 * answers for the [blocks] it was made of by their order, type and indent alone; their text does not matter.
 */
class NoteEditorOutline(blocks: List<NoteEditorBlock>) {
    private val blocks = blocks.map { it.toDomain() }

    /** The blocks shown while the toggles in [folded] are closed. */
    fun rows(folded: Set<String>): List<NoteEditorOutlineRow> =
        NoteOutline.rows(blocks, folded).map { NoteEditorOutlineRow(it.index, it.folds, it.showsEmptyHint, it.end) }

    /** [ids] with what is under each of them, in the order of the note. */
    fun withChildren(ids: Set<String>): List<String> = NoteOutline.withChildren(blocks, ids)

    /** The blocks to indent by [delta] levels when [ids] are to be: with what is under them, and none when none can. */
    fun shiftable(ids: Set<String>, delta: Int): List<String> = NoteOutline.shiftable(blocks, ids, delta)

    /** [folded] with every toggle that hides [blockId] opened. */
    fun revealing(blockId: String, folded: Set<String>): Set<String> = NoteOutline.revealing(blocks, blockId, folded)

    /** The levels the blocks [moving] can take before the shown block [target], while [folded] are closed. */
    fun dropLevels(target: Int, moving: Set<String>, folded: Set<String>): NoteEditorDropLevels =
        NoteOutline.dropLevels(blocks, folded, target, moving).let { NoteEditorDropLevels(it.first, it.last) }
}
