package cz.alldots.app.presentation

import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftFields
import cz.alldots.app.domain.MailDraftFile
import cz.alldots.app.domain.MailDraftMode
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.MailPrefill
import cz.alldots.app.domain.MailSentDraft
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The server's draft behind a message being written. Every write waits for the one before it, because each carries the
 * version the last one answered.
 */
internal class MailDraftSession(private val drafts: MailDraftRepository) {
    private val writes = Mutex()

    var draft: MailDraft? = null
        private set

    /** Whether the draft was made only for this screen, so that leaving without sending it discards it. */
    var isTemporary = false
        private set

    /** The draft the screen starts from, or none for a blank message. */
    suspend fun open(start: MailComposeStart): MailWrite<MailDraft?> {
        val opened: MailWrite<MailDraft?> = when (start) {
            MailComposeStart.New -> MailWrite.Done(null)
            is MailComposeStart.Reply -> {
                val prefill = MailPrefill(start.mailboxId, start.mode.toDraftMode(), start.sourceEmailId, body = "")
                mailWrite { drafts.createPrefilled(prefill) }.also { if (it is MailWrite.Done) isTemporary = true }
            }
            is MailComposeStart.Draft -> mailAttempt { drafts.read(start.draftId) }.toWrite()
        }
        if (opened is MailWrite.Done) draft = opened.value
        return opened
    }

    /** Stores [fields]; [keep] says the person wants the draft to stay. */
    suspend fun save(fields: MailDraftFields, keep: Boolean): MailWrite<MailDraft> = writes.withLock {
        store(fields).also { if (it is MailWrite.Done && keep) isTemporary = false }
    }

    suspend fun send(fields: MailDraftFields): MailWrite<MailSentDraft> = writes.withLock {
        when (val saved = store(fields)) {
            is MailWrite.Done ->
                mailWrite { drafts.send(saved.value.id) }.also { if (it is MailWrite.Done) draft = null }
            is MailWrite.Failed -> saved
        }
    }

    /**
     * Attaches [file], to a new draft with [fields] when there is none yet, and answers its Files item; `null` when the
     * draft had the file already.
     */
    suspend fun attach(fields: MailDraftFields, file: MailDraftFile): MailWrite<String?> = writes.withLock {
        val existing = draft
        when (val target = if (existing != null) MailWrite.Done(existing) else store(fields)) {
            is MailWrite.Done -> {
                val before = target.value.fileItemIds()
                when (val attached = changing { drafts.attach(target.value.id, file) }) {
                    is MailWrite.Done -> MailWrite.Done(attached.value.fileItemIds().firstOrNull { it !in before })
                    is MailWrite.Failed -> attached
                }
            }
            is MailWrite.Failed -> target
        }
    }

    suspend fun detach(fileItemId: String): MailWrite<MailDraft> = writes.withLock {
        val existing = draft ?: return MailWrite.Failed(null)
        changing { drafts.detach(existing.id, fileItemId) }
    }

    /** Discards the draft once the writes before it are done, and answers whether it is gone. */
    suspend fun discard(): Boolean = writes.withLock { discardNow() }

    /** The same without waiting, for a person who leaves while the message is being sent. */
    suspend fun discardNow(): Boolean {
        val unsent = draft ?: return true
        return mailAttempt { drafts.discard(unsent.id) } is RepositoryResult.Content
    }

    /** Updates the draft, or makes one of a blank message. */
    private suspend fun store(fields: MailDraftFields): MailWrite<MailDraft> {
        val existing = draft
        if (existing != null && existing.mailboxId != fields.mailboxId) return move(existing, fields)
        if (existing != null) return changing { drafts.update(existing.id, existing.version, fields) }
        return changing { drafts.create(fields, threadId = null) }.also { if (it is MailWrite.Done) isTemporary = true }
    }

    /**
     * The server keeps a draft in the mailbox it was made in, so for another sender it is made again there, with the
     * same files. [old] goes only once the new draft has everything; one that could not be finished goes itself.
     */
    private suspend fun move(old: MailDraft, fields: MailDraftFields): MailWrite<MailDraft> {
        val made = mailWrite { remake(old, fields) }
        if (made !is MailWrite.Done) return made
        val filled = fill(made.value, old, fields)
        val left = if (filled is MailWrite.Done) old else made.value
        // The message is safe in the other draft; one the server would not delete stays in the drafts.
        mailAttempt { drafts.discard(left.id) }
        if (filled is MailWrite.Done) draft = filled.value
        return filled
    }

    private suspend fun remake(old: MailDraft, fields: MailDraftFields): RepositoryResult<MailOutcome<MailDraft>> {
        val source = old.sourceEmailId
        return if (old.mode == MailDraftMode.NEW || source == null) {
            drafts.create(fields, old.threadId)
        } else {
            drafts.createPrefilled(MailPrefill(fields.mailboxId, old.mode, source, body = ""))
        }
    }

    /** Gives the draft [made] the text of [fields] and the files of [old]. */
    private suspend fun fill(made: MailDraft, old: MailDraft, fields: MailDraftFields): MailWrite<MailDraft> {
        val wanted = old.fileItemIds()
        val steps = buildList<suspend (MailDraft) -> RepositoryResult<MailOutcome<MailDraft>>> {
            if (old.mode != MailDraftMode.NEW) add { drafts.update(it.id, it.version, fields) }
            (wanted - made.fileItemIds().toSet()).forEach { id -> add { drafts.attachStored(it.id, id) } }
            (made.fileItemIds() - wanted.toSet()).forEach { id -> add { drafts.detach(it.id, id) } }
        }
        return steps.fold<_, MailWrite<MailDraft>>(MailWrite.Done(made)) { done, step ->
            if (done is MailWrite.Done) mailWrite { step(done.value) } else done
        }
    }

    private suspend fun changing(
        write: suspend () -> RepositoryResult<MailOutcome<MailDraft>>,
    ): MailWrite<MailDraft> = mailWrite(write).also { if (it is MailWrite.Done) draft = it.value }
}

private fun MailDraft.fileItemIds() = attachments.map { it.fileItemId }
