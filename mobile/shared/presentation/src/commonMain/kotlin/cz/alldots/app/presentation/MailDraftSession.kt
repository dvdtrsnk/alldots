package cz.alldots.app.presentation

import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftFields
import cz.alldots.app.domain.MailDraftFile
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.MailPrefill
import cz.alldots.app.domain.MailSentDraft
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * The server's draft behind a message being written. Every write waits for the one before it, because each carries the
 * version the last one answered.
 */
internal class MailDraftSession(private val drafts: MailDraftRepository) {
    private val writes = Mutex()

    var draft: MailDraft? = null
        private set

    /** The Files items of the draft by those the screen knows them by, which a move to another mailbox changes. */
    private var copies = emptyMap<String, String>()

    /** Whether the draft was made only for this screen, so that leaving without sending it discards it. */
    var isTemporary = false
        private set

    /** The person left without the message; a draft that a move is still making must not stay. */
    private var isDiscarded = false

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
        changing { drafts.detach(existing.id, copies[fileItemId] ?: fileItemId) }
    }

    /** Discards the draft once the writes before it are done, and answers whether it is gone. */
    suspend fun discard(): Boolean = writes.withLock { discardNow() }

    /** The same without waiting, for a person who leaves while the message is being sent. */
    suspend fun discardNow(): Boolean {
        val unsent = draft ?: return true
        isDiscarded = true
        isDiscarded = mailAttempt { drafts.discard(unsent.id) } is RepositoryResult.Content
        return isDiscarded
    }

    /** Updates the draft, or makes one of a blank message; for another mailbox it is made again there. */
    private suspend fun store(fields: MailDraftFields): MailWrite<MailDraft> {
        val existing = draft
        return when {
            existing == null -> changing { drafts.create(fields, threadId = null) }
                .also { if (it is MailWrite.Done) isTemporary = true }
            existing.mailboxId != fields.mailboxId -> move(existing, fields)
            else -> changing { drafts.update(existing.id, existing.version, fields) }
        }
    }

    /** It runs to its end also when the screen closes, or the draft would stay in both mailboxes. */
    private suspend fun move(old: MailDraft, fields: MailDraftFields): MailWrite<MailDraft> =
        // What comes after it, a send above all, is not for a screen that closed.
        withContext(NonCancellable) { moved(old, fields) }.also { currentCoroutineContext().ensureActive() }

    private suspend fun moved(old: MailDraft, fields: MailDraftFields): MailWrite<MailDraft> =
        when (val moved = MailDraftMove(drafts).move(old, fields)) {
            is MailWrite.Done -> if (isDiscarded) {
                mailAttempt { drafts.discard(moved.value.draft.id) }
                MailWrite.Failed(null)
            } else {
                val taken = moved.value.files
                copies = copies.mapValues { (_, id) -> taken[id] ?: id } + taken
                draft = moved.value.draft
                MailWrite.Done(moved.value.draft)
            }
            is MailWrite.Failed -> moved
        }

    private suspend fun changing(
        write: suspend () -> RepositoryResult<MailOutcome<MailDraft>>,
    ): MailWrite<MailDraft> = mailWrite(write).also { if (it is MailWrite.Done) draft = it.value }
}

private fun MailDraft.fileItemIds() = attachments.map { it.fileItemId }
