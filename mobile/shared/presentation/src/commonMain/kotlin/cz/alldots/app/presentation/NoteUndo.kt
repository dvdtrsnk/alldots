package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.domain.note.NoteMerge
import cz.alldots.app.domain.note.NotePageRepository
import cz.alldots.app.domain.note.RestoreSubpages

/**
 * Stores what the note editor wrote to a page in the undo center: the Markdown before and after each write.
 * Undo and redo put the one in the place of the other; what the page holds beside them by then, such as a subpage made
 * since, is kept by a three-way merge.
 */
internal class NoteUndo(private val pages: NotePageRepository, private val center: UndoCenter) {
    private val restore = RestoreSubpages(pages)

    fun written(itemId: String, before: String, after: String) {
        if (before == after) return
        center.record(UndoKind.EDIT_NOTE, undo = replace(itemId, after, before), redo = replace(itemId, before, after))
    }

    fun renamed(itemId: String, before: String, after: String) {
        center.record(
            UndoKind.EDIT_NOTE,
            undo = { pages.rename(itemId, before) },
            redo = { pages.rename(itemId, after) },
        )
    }

    private fun replace(itemId: String, from: String, to: String): UndoWrite = {
        when (val read = pages.read(itemId)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> put(itemId, from, to, read.value)
        }
    }

    private suspend fun put(itemId: String, from: String, to: String, now: PageDocument): RepositoryResult<Unit> {
        val next = if (now.markdown == from) to else NoteMerge.merge(from, to, now.markdown)
        return when (val restored = restore(NoteDocument.pageIds(next), now)) {
            is RepositoryResult.Failure -> restored
            is RepositoryResult.Content -> if (restored.value) again(itemId, from, to) else write(itemId, next, now)
        }
    }

    /** The server put the restored subpages back into the page, so the change is made to the page as it is now. */
    private suspend fun again(itemId: String, from: String, to: String): RepositoryResult<Unit> =
        when (val read = pages.read(itemId)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> write(itemId, NoteMerge.merge(from, to, read.value.markdown), read.value)
        }

    private suspend fun write(itemId: String, next: String, now: PageDocument): RepositoryResult<Unit> =
        when (val written = pages.replace(itemId, next, now.etag, now.markdown)) {
            is RepositoryResult.Failure -> written
            is RepositoryResult.Content -> when (val answer = written.value) {
                is PageWrite.Refused -> RepositoryResult.Failure(answer.kind)
                PageWrite.Conflict -> RepositoryResult.Failure(FailureKind.REJECTED)
                is PageWrite.Saved, is PageWrite.Merged, PageWrite.Kept -> RepositoryResult.Content(Unit)
            }
        }
}
