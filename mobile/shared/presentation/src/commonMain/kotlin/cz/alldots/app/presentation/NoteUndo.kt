package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NotePageRepository

/**
 * Stores what the note editor wrote to a page in the undo center: the Markdown before and after each write, which
 * undo and redo put back as the whole page, on top of whatever the page holds then.
 */
internal class NoteUndo(private val pages: NotePageRepository, private val center: UndoCenter) {

    fun written(itemId: String, before: String, after: String) {
        if (before == after) return
        center.record(UndoKind.EDIT_NOTE, undo = replace(itemId, before), redo = replace(itemId, after))
    }

    fun renamed(itemId: String, before: String, after: String) {
        center.record(
            UndoKind.EDIT_NOTE,
            undo = { pages.rename(itemId, before) },
            redo = { pages.rename(itemId, after) },
        )
    }

    private fun replace(itemId: String, markdown: String): UndoWrite = {
        when (val read = pages.read(itemId)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> when (
                val written = pages.replace(itemId, markdown, read.value.etag, read.value.markdown)
            ) {
                is RepositoryResult.Failure -> written
                is RepositoryResult.Content -> when (written.value) {
                    PageWrite.Conflict -> RepositoryResult.Failure(FailureKind.REJECTED)
                    is PageWrite.Saved, is PageWrite.Merged, PageWrite.Kept -> RepositoryResult.Content(Unit)
                }
            }
        }
    }
}
