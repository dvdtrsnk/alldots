package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.ItemChange

/** What an undoable change was; native code names it in its own words ("Undo Delete Task"). */
enum class UndoKind { ADD_TASK, DELETE_TASK, EDIT_TASK, COMPLETE_TASK, FLAG_TASK, MOVE_TASK }

/** One write that undoes or redoes a change. */
internal sealed interface UndoOp {
    data class Change(val kind: ItemKind, val taskId: String, val change: ItemChange) : UndoOp
    data class Delete(val kind: ItemKind, val taskId: String) : UndoOp
    data class Restore(val taskId: String) : UndoOp
}

/** One gesture of the person: the writes that take it back ([undo], in the order to run them) and that repeat it. */
internal class UndoStep(val kind: UndoKind, val undo: List<UndoOp>, val redo: List<UndoOp>)

/** The steps that can be undone, newest last, and the ones undone that can be redone; a new step ends the redo. */
internal class UndoJournal(private val limit: Int = UNDO_LIMIT) {
    private val undoable = ArrayDeque<UndoStep>()
    private val redoable = ArrayDeque<UndoStep>()

    val top: UndoStep? get() = undoable.lastOrNull()

    fun record(step: UndoStep) {
        undoable.addLast(step)
        if (undoable.size > limit) undoable.removeFirst()
        redoable.clear()
    }

    fun takeUndo(): UndoStep? = undoable.removeLastOrNull()

    fun takeRedo(): UndoStep? = redoable.removeLastOrNull()

    fun putBackUndo(step: UndoStep) = undoable.addLast(step)

    fun putBackRedo(step: UndoStep) = redoable.addLast(step)

    fun undone(step: UndoStep) = redoable.addLast(step)

    fun redone(step: UndoStep) = undoable.addLast(step)
}

/** The steps kept, as many as the system's undo manager keeps by default on a phone. */
internal const val UNDO_LIMIT = 50
