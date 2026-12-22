package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NoteMerge
import cz.alldots.app.domain.note.NotePageRepository

/**
 * Stores what the note editor wrote to a page in the undo center: the Markdown before and after each write. Undo and
 * redo merge the change between the two into the page as it is then, so what anyone wrote since stays.
 */
internal class NoteUndo(private val pages: NotePageRepository, private val center: UndoCenter) {

    /** Stores the write that turned [before], the Markdown it was edited from, into [after], the Markdown sent. */
    fun written(itemId: String, before: String, after: String) {
        if (before == after) return
        center.record(
            UndoKind.EDIT_NOTE,
            undo = change(itemId, from = after, to = before),
            redo = change(itemId, from = before, to = after),
        )
    }

    fun renamed(itemId: String, before: String, after: String) {
        center.record(
            UndoKind.EDIT_NOTE,
            undo = { pages.rename(itemId, before) },
            redo = { pages.rename(itemId, after) },
        )
    }

    private fun change(itemId: String, from: String, to: String): UndoWrite = {
        when (val read = pages.read(itemId)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> {
                val current = read.value.markdown
                val next = if (current == from) to else NoteMerge.merge(base = from, local = to, remote = current)
                // The page as the merge writes it when nothing changed: a merge can write the same blocks anew.
                val unchanged = NoteMerge.merge(base = from, local = from, remote = current)
                if (next == current || next == unchanged) {
                    RepositoryResult.Content(Unit)
                } else {
                    pages.replace(itemId, next, read.value.etag, current).answered()
                }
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
