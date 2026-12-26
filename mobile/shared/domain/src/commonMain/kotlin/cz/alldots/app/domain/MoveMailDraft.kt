package cz.alldots.app.domain

import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

/** A draft made again in another mailbox; [files] are its Files items by those of the draft before. */
data class MailMovedDraft(val draft: MailDraft, val files: Map<String, String>)

/**
 * The server keeps a draft in the mailbox it was made in, so for another sender it is made again there, with the same
 * files. The old draft goes only once the new one has everything; a new one that could not be finished goes itself,
 * also when the caller is gone before it is.
 */
class MoveMailDraft(private val drafts: MailDraftRepository) {
    suspend operator fun invoke(old: MailDraft, fields: MailDraftFields): MailWrite<MailMovedDraft> =
        mailWrite { remake(old, fields) }.then { made ->
            var spare = made
            try {
                val moved = written(made, old, fields).then { withFiles(it, old.attachments) }
                if (moved is MailWrite.Done) spare = old
                moved
            } finally {
                // The message is safe in the other draft; one the server would not delete stays in the drafts.
                withContext(NonCancellable) { mailAttempt { drafts.discard(spare.id) } }
            }
        }

    private suspend fun remake(old: MailDraft, fields: MailDraftFields): RepositoryResult<MailOutcome<MailDraft>> {
        val source = old.sourceEmailId
        val answered = old.replyTo?.message
        return if (old.mode == MailDraftMode.NEW || (source == null && answered == null)) {
            drafts.create(fields, old.threadId)
        } else {
            drafts.createPrefilled(MailPrefill(fields.mailboxId, old.mode, source, body = "", replyTo = answered))
        }
    }

    /** A draft the server prefilled takes the text and the recipients of the message as it is written. */
    private suspend fun written(made: MailDraft, old: MailDraft, fields: MailDraftFields): MailWrite<MailDraft> =
        if (old.mode == MailDraftMode.NEW) {
            MailWrite.Done(made)
        } else {
            mailWrite { drafts.update(made.id, made.version, fields) }
        }

    /**
     * Gives [made] the files of [wanted] and takes off those the server put there besides. Each draft has Files items
     * of its own, so a file that is there already is told by its name and size.
     */
    private suspend fun withFiles(made: MailDraft, wanted: List<MailDraftAttachment>): MailWrite<MailMovedDraft> {
        val spare = made.attachments.toMutableList()
        val there = wanted.mapNotNull { file ->
            spare.firstOrNull { it.filename == file.filename && it.byteSize == file.byteSize }
                ?.also { spare -= it }
                ?.let { file.fileItemId to it.fileItemId }
        }.toMap()
        val start: MailWrite<MailMovedDraft> = MailWrite.Done(MailMovedDraft(made, there))
        val attached = wanted.filter { it.fileItemId !in there }
            .fold(start) { moved, file -> moved.then { attach(it, file.fileItemId) } }
        return spare.fold(attached) { moved, file -> moved.then { detach(it, file.fileItemId) } }
    }

    private suspend fun attach(moved: MailMovedDraft, fileItemId: String): MailWrite<MailMovedDraft> {
        val before = moved.draft.attachments.map { it.fileItemId }
        return mailWrite { drafts.attachStored(moved.draft.id, fileItemId) }.then { draft ->
            val own = draft.attachments.map { it.fileItemId }.firstOrNull { it !in before }
            MailWrite.Done(MailMovedDraft(draft, moved.files + listOfNotNull(own?.let { fileItemId to it })))
        }
    }

    private suspend fun detach(moved: MailMovedDraft, fileItemId: String): MailWrite<MailMovedDraft> =
        mailWrite { drafts.detach(moved.draft.id, fileItemId) }.then { MailWrite.Done(moved.copy(draft = it)) }
}
