package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NotePageRepository
import cz.alldots.app.domain.note.NoteStep

/**
 * Stores what the note editor wrote to a page in the undo center: the Markdown before and after each write. Undo and
 * redo make the change between the two in the page as it is then ([NoteStep]), so what anyone wrote since stays. A
 * page too long to compare is left as it is and the undo or redo refused.
 */
internal class NoteUndo(private val pages: NotePageRepository, private val center: UndoCenter) {

    /** Stores the write that turned [before], the Markdown it was edited from, into [after], the Markdown sent. */
    fun written(itemId: String, before: String, after: String) {
        if (before == after) return
        val step = Step(itemId, before, after)
        center.record(UndoKind.EDIT_NOTE, undo = step::undo, redo = step::redo)
    }

    fun renamed(itemId: String, before: String, after: String) {
        center.record(
            UndoKind.EDIT_NOTE,
            undo = { pages.rename(itemId, before) },
            redo = { pages.rename(itemId, after) },
        )
    }

    /**
     * One write and its two sides. Each undo and redo leaves the page it found and the page it made as the sides, so
     * the next one takes back exactly what this one did, which is nothing when the page no longer held the change.
     */
    private inner class Step(private val itemId: String, private var before: String, private var after: String) {

        suspend fun undo(): RepositoryResult<Unit> = make(from = after, to = before) { found, made ->
            after = found
            before = made
        }

        suspend fun redo(): RepositoryResult<Unit> = make(from = before, to = after) { found, made ->
            before = found
            after = made
        }

        private suspend fun make(
            from: String,
            to: String,
            done: (found: String, made: String) -> Unit,
        ): RepositoryResult<Unit> = when (val read = pages.read(itemId)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> {
                val current = read.value.markdown
                val next = if (current == from) to else NoteStep.made(from, to, current)
                val answer = when (next) {
                    null -> return RepositoryResult.Failure(FailureKind.REJECTED)
                    current -> RepositoryResult.Content(Unit)
                    else -> pages.replace(itemId, next, read.value.etag, current).answered()
                }
                answer.also { if (it is RepositoryResult.Content) done(current, next) }
            }
        }
    }

    private fun RepositoryResult<PageWrite>.answered(): RepositoryResult<Unit> = when (this) {
        is RepositoryResult.Failure -> this
        is RepositoryResult.Content -> when (value) {
            PageWrite.Conflict -> RepositoryResult.Failure(FailureKind.REJECTED)
            is PageWrite.Saved, is PageWrite.Merged, PageWrite.Kept -> RepositoryResult.Content(Unit)
        }
    }
}
