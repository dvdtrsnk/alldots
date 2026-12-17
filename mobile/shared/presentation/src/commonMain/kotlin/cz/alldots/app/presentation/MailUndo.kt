package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.RepositoryResult

/** Stores the writes of a mail thread in the undo center once the server has them. */
internal class MailUndo(private val mail: MailRepository, private val center: UndoCenter) {

    fun read(threadId: String, read: Boolean) {
        center.record(
            UndoKind.MARK_MAIL,
            undo = { mail.setRead(threadId, !read).unit() },
            redo = { mail.setRead(threadId, read).unit() },
        )
    }

    fun flagged(threadId: String, flagged: Boolean) {
        center.record(
            UndoKind.FLAG_MAIL,
            undo = { mail.setFlagged(threadId, !flagged).unit() },
            redo = { mail.setFlagged(threadId, flagged).unit() },
        )
    }

    fun archived(threadId: String) {
        center.record(
            UndoKind.ARCHIVE_MAIL,
            undo = { mail.restore(threadId).unit() },
            redo = { mail.archive(threadId).unit() },
        )
    }

    fun trashed(threadId: String) {
        center.record(
            UndoKind.TRASH_MAIL,
            undo = { mail.restore(threadId).unit() },
            redo = { mail.trash(threadId).unit() },
        )
    }
}

/** A refusal of the provider is a rejected write for the undo center. */
private fun <T> RepositoryResult<MailOutcome<T>>.unit(): RepositoryResult<Unit> = when (this) {
    is RepositoryResult.Failure -> this
    is RepositoryResult.Content -> when (value) {
        is MailOutcome.Done -> RepositoryResult.Content(Unit)
        is MailOutcome.Refused -> RepositoryResult.Failure(FailureKind.REJECTED)
    }
}
