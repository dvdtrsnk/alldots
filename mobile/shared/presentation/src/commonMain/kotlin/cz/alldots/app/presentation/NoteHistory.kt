package cz.alldots.app.presentation

import cz.alldots.app.domain.PageBlockType
import cz.alldots.app.domain.note.NoteBlock
import cz.alldots.app.domain.note.NoteCaret
import cz.alldots.app.domain.note.NoteChange
import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.domain.note.NoteMerge

/**
 * The edits made in one open editor, which undo takes back one by one and redo repeats, before they are written as well
 * as after. Text typed into one block without a pause of [pauseMillis] is one step. An edit is taken back from the note
 * as it is now: what came from elsewhere since is kept by a three-way merge.
 */
internal class NoteHistory(private val pauseMillis: Long, private val elapsedMillis: () -> Long) {
    private data class Step(val before: List<NoteBlock>, val after: List<NoteBlock>, val typedIn: String?)

    private val undoable = ArrayDeque<Step>()
    private val redoable = ArrayDeque<Step>()
    private var typedAt = 0L

    val canUndo: Boolean get() = undoable.isNotEmpty()
    val canRedo: Boolean get() = redoable.isNotEmpty()

    /** Stores the edit that made [after] of [before]; [typedIn] is the block whose text was typed, if it was typing. */
    fun record(before: List<NoteBlock>, after: List<NoteBlock>, typedIn: String?) {
        if (before == after) return
        redoable.clear()
        val now = elapsedMillis()
        val last = undoable.lastOrNull()
        // Only the very list the last step left continues it: a merge in between makes another list.
        val continues = typedIn != null && last?.typedIn == typedIn && last.after === before &&
            now - typedAt < pauseMillis
        typedAt = now
        if (continues) {
            undoable[undoable.lastIndex] = last.copy(after = after)
        } else {
            undoable.addLast(Step(before, after, typedIn))
            if (undoable.size > NOTE_HISTORY_LIMIT) undoable.removeFirst()
        }
    }

    /** What puts the history back to how it is now, for an edit that could not be carried out after all. */
    fun checkpoint(): () -> Unit {
        val done = undoable.toList()
        val undone = redoable.toList()
        return {
            undoable.clear()
            undoable.addAll(done)
            redoable.clear()
            redoable.addAll(undone)
        }
    }

    /** The newest edit taken back ([back]) or repeated on [current]; `null` when there is none. */
    fun replay(back: Boolean, current: List<NoteBlock>, newId: () -> String): NoteChange? {
        val step = (if (back) undoable.removeLastOrNull() else redoable.removeLastOrNull()) ?: return null
        val (from, to) = if (back) step.after to step.before else step.before to step.after
        val result = changedOver(from, to, current, newId)
        if (back) {
            redoable.addLast(Step(result, current, null))
        } else {
            undoable.addLast(Step(current, result, null))
        }
        return NoteChange(result, caretAfter(current, result))
    }

    /** The cursor behind what differs between [before] and [after], in the nearest block that takes one. */
    private fun caretAfter(before: List<NoteBlock>, after: List<NoteBlock>): NoteCaret? {
        val start = before.zip(after).takeWhile { (old, new) -> old == new }.size
        val shared = minOf(before.size, after.size) - start
        val tail = before.asReversed().zip(after.asReversed()).take(shared).takeWhile { (old, new) -> old == new }.size
        val changed = after.size - tail - 1
        val target = after.getOrNull(changed.takeIf { it >= start } ?: (start - 1).coerceAtLeast(0))
        if (target == null || target.type == PageBlockType.PAGE) return null
        val text = target.plainText
        val old = before.firstOrNull { it.id == target.id }?.plainText.takeIf { it != text }.orEmpty()
        return NoteCaret(target.id, text.length - old.commonSuffixWith(text).length)
    }
}

/** [current] with the change that made [to] of [from]; what came to it from elsewhere since [from] is kept. */
internal fun changedOver(
    from: List<NoteBlock>,
    to: List<NoteBlock>,
    current: List<NoteBlock>,
    newId: () -> String,
): List<NoteBlock> {
    if (current == from) return to
    val markdown = NoteMerge.merge(
        base = NoteDocument.markdown(from),
        local = NoteDocument.markdown(to),
        remote = NoteDocument.markdown(current),
    )
    return NoteMerge.adopt(current, NoteDocument.parse(markdown, newId)).blocks
}

private const val NOTE_HISTORY_LIMIT = 200
