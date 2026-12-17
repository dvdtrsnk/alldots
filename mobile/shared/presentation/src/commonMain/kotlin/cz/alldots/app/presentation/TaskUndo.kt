package cz.alldots.app.presentation

import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem

/**
 * The journal of the Tasks screen and the writes that take its steps back and repeat them. [loaded] are the tasks the
 * screen holds; [stored] is told each task a write answered with the version it was written against.
 */
internal class TaskUndo(
    private val items: ItemRepository,
    private val loaded: () -> List<WorkItem>,
    private val stored: (WorkItem, String) -> Unit,
) {
    val journal = UndoJournal()

    /** Runs [ops] in order, up to the first that fails. */
    suspend fun run(ops: List<UndoOp>): RepositoryResult<Unit> {
        for (op in ops) {
            val answer = when (op) {
                is UndoOp.Change -> change(op)
                is UndoOp.Delete -> items.delete(op.kind, op.taskId)
                is UndoOp.Restore -> items.restore(op.taskId)
            }
            if (answer is RepositoryResult.Failure) return answer
        }
        return RepositoryResult.Content(Unit)
    }

    /** Writes [op] on the task as it is now, read from the server when the screen does not hold it. */
    private suspend fun change(op: UndoOp.Change): RepositoryResult<Unit> {
        val current = loaded().named(op.taskId) ?: when (val read = items.load(op.kind, op.taskId)) {
            is RepositoryResult.Content -> read.value
            is RepositoryResult.Failure -> return read
        }
        return when (val answer = items.update(current, op.change)) {
            is RepositoryResult.Failure -> answer
            is RepositoryResult.Content -> {
                stored(answer.value, current.version)
                RepositoryResult.Content(Unit)
            }
        }
    }
}
