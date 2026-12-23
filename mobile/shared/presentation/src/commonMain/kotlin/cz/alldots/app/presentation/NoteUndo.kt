package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.domain.note.NoteMerge
import cz.alldots.app.domain.note.NotePageRepository

/**
 * Stores what the note editor wrote to a page in the undo center: the Markdown before and after each write.
 * Undo and redo put the one in the place of the other; what the page holds beside them by then, such as a subpage made
 * since, is kept by a three-way merge.
 */
internal class NoteUndo(private val pages: NotePageRepository, private val center: UndoCenter) {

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
        // A subpage the change trashed comes out of the trash first: the server takes no page that names a trashed one.
        // One the server's page still names is not trashed: the change that removed it waits on the device.
        val held = NoteDocument.pageIds(now.markdown) + NoteDocument.pageIds(now.onServer)
        val trashed = NoteDocument.pageIds(next) - held
        if (trashed.isNotEmpty()) {
            return when (val restored = pages.restoreSubpages(trashed.toList())) {
                is RepositoryResult.Failure -> restored
                is RepositoryResult.Content -> when (val read = pages.read(itemId)) {
                    is RepositoryResult.Failure -> read
                    is RepositoryResult.Content ->
                        write(itemId, NoteMerge.merge(from, to, read.value.markdown), read.value)
                }
            }
        }
        return write(itemId, next, now)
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
