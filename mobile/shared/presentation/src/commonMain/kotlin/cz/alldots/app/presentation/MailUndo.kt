package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.RepositoryResult

/** Stores the writes of mail threads in the undo center once the server has them, those made together as one step. */
internal class MailUndo(private val mail: MailRepository, private val center: UndoCenter) {

    suspend fun read(threadIds: List<String>, read: Boolean) = record(
        UndoKind.MARK_MAIL,
        threadIds,
        undo = { mail.setRead(it, !read) },
        redo = { mail.setRead(it, read) },
    )

    suspend fun flagged(threadIds: List<String>, flagged: Boolean) = record(
        UndoKind.FLAG_MAIL,
        threadIds,
        undo = { mail.setFlagged(it, !flagged) },
        redo = { mail.setFlagged(it, flagged) },
    )

    /** A restore is not stored: the server does not say where each message was before it. */
    suspend fun moved(threadIds: List<String>, to: MailThreadMove) {
        val kind = when (to) {
            MailThreadMove.ARCHIVE -> UndoKind.ARCHIVE_MAIL
            MailThreadMove.TRASH -> UndoKind.TRASH_MAIL
            MailThreadMove.RESTORE -> return
        }
        record(kind, threadIds, undo = { mail.restore(it) }, redo = { mail.move(it, to) })
    }

    private suspend fun <T> record(
        kind: UndoKind,
        threadIds: List<String>,
        undo: suspend (String) -> RepositoryResult<MailOutcome<T>>,
        redo: suspend (String) -> RepositoryResult<MailOutcome<T>>,
    ) {
        if (threadIds.isEmpty()) return
        center.record(
            kind,
            undo = threadIds.map<String, UndoWrite> { id -> { undo(id).unit() } }.inOrder(),
            redo = threadIds.map<String, UndoWrite> { id -> { redo(id).unit() } }.inOrder(),
        )
    }
}

internal suspend fun MailRepository.move(threadId: String, to: MailThreadMove): RepositoryResult<MailOutcome<Unit>> =
    when (to) {
        MailThreadMove.ARCHIVE -> archive(threadId)
        MailThreadMove.TRASH -> trash(threadId)
        MailThreadMove.RESTORE -> restore(threadId)
    }

/** A refusal of the provider is a rejected write for the undo center. */
private fun <T> RepositoryResult<MailOutcome<T>>.unit(): RepositoryResult<Unit> = when (this) {
    is RepositoryResult.Failure -> this
    is RepositoryResult.Content -> when (value) {
        is MailOutcome.Done -> RepositoryResult.Content(Unit)
        is MailOutcome.Refused -> RepositoryResult.Failure(FailureKind.REJECTED)
    }
}
