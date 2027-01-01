package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.PageWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.note.NoteDocument
import cz.alldots.app.domain.note.NotePageRepository
import cz.alldots.app.domain.note.NoteStep
import cz.alldots.app.domain.note.RestoreSubpages
import cz.alldots.app.domain.note.writtenBy
import cz.alldots.app.domain.then

/**
 * Stores what the note editor wrote to a page in the undo center: the Markdown before and after each write. Undo and
 * redo make the change between the two in the page as it is then ([NoteStep]), so what anyone wrote since stays, such
 * as a subpage made meanwhile. A page too long to compare is left as it is and the undo or redo refused, as is one of
 * a write whose author is not signed in any more.
 */
internal class NoteUndo(private val pages: NotePageRepository, private val center: UndoCenter) {
    private val restore = RestoreSubpages(pages)

    /** Stores the write that turned [before], the Markdown it was edited from, into [after], the Markdown sent. */
    fun written(itemId: String, before: String, after: String, author: String?) {
        if (before == after) return
        val step = Step(itemId, before, after, author)
        center.recordFor(author, UndoKind.EDIT_NOTE, undo = step::undo, redo = step::redo)
    }

    /** Stores the new title [after] of a page called [before]; undo and redo leave a title given to it since. */
    fun renamed(itemId: String, before: String, after: String, author: String?) {
        center.recordFor(
            author,
            UndoKind.EDIT_NOTE,
            undo = { pages.writtenBy(author) { pages.rename(itemId, before, over = after) } },
            redo = { pages.writtenBy(author) { pages.rename(itemId, after, over = before) } },
        )
    }

    /**
     * One write and its two sides. Each undo and redo leaves the page it found and the page it made as the sides, so
     * the next one takes back exactly what this one did, which is nothing when the page no longer held the change.
     */
    private inner class Step(
        private val itemId: String,
        private var before: String,
        private var after: String,
        private val author: String?,
    ) {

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
        ): RepositoryResult<Unit> = pages.writtenBy(author) {
            pages.read(itemId).then { read -> restored(from, to, read) }.then { change ->
                val current = change.now.markdown
                val answer = when (change.made) {
                    current -> RepositoryResult.Content(Unit)
                    else -> pages.replace(itemId, change.made, change.now.etag, current, author).answered()
                }
                answer.also { if (it is RepositoryResult.Content) done(change.found, change.made) }
            }
        }

        /**
         * The change from [from] to [to] in [page]. Subpages it names again come out of the trash first. The server
         * adds a restored subpage at the end of the page, while the change names it at its own place, so the change is
         * then made in the page as it is after without what the server added.
         */
        private suspend fun restored(from: String, to: String, page: PageDocument): RepositoryResult<PageChange> {
            val next = made(from, to, page.markdown) ?: return RepositoryResult.Failure(FailureKind.REJECTED)
            return restore(NoteDocument.pageIds(next), page).then { hasRestored ->
                if (!hasRestored) return@then RepositoryResult.Content(PageChange(page, page.markdown, next))
                pages.read(itemId).then { now ->
                    val added = NoteDocument.pageIds(next) - NoteDocument.pageIds(page.markdown)
                    val found = NoteDocument.withoutSubpages(now.markdown, added)
                    made(from, to, found)?.let { RepositoryResult.Content(PageChange(now, found, it)) }
                        ?: RepositoryResult.Failure(FailureKind.REJECTED)
                }
            }
        }

        private fun made(from: String, to: String, current: String): String? =
            if (current == from) to else NoteStep.made(from, to, current)
    }

    /** What a change does to the page [now]: it turns [found], what the page held before the change, into [made]. */
    private class PageChange(val now: PageDocument, val found: String, val made: String)

    private fun RepositoryResult<PageWrite>.answered(): RepositoryResult<Unit> = when (this) {
        is RepositoryResult.Failure -> this
        is RepositoryResult.Content -> when (val answer = value) {
            is PageWrite.Refused -> RepositoryResult.Failure(answer.kind)
            PageWrite.Conflict -> RepositoryResult.Failure(FailureKind.REJECTED)
            is PageWrite.Saved, is PageWrite.Merged, PageWrite.Kept -> RepositoryResult.Content(Unit)
        }
    }
}
