package cz.alldots.app.presentation

import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftFields
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.MailPrefill
import cz.alldots.app.domain.MailWrite
import cz.alldots.app.domain.MoveMailDraft
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt
import cz.alldots.app.domain.mailWrite
import cz.alldots.app.domain.toWrite
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

/**
 * The one draft on the server a message is written into, from the first write that makes it, and whether it is there
 * only for the screen. Its caller makes the writes one after the other.
 */
internal class MailHeldDraft(private val drafts: MailDraftRepository) {
    /** The draft as the last write answered it; `null` for a message that has none. */
    var draft: MailDraft? = null

    /** The Files items of the draft by those the screen knows them by, which a move to another mailbox changes. */
    private var copies = emptyMap<String, String>()

    /** Whether the draft was made only for this screen, so that leaving without sending it discards it. */
    var isTemporary = false

    /** Whether a blank message is being made a draft now, which the screen then has to answer for. */
    private var isMaking = false

    /** Whether leaving has nothing to discard. */
    val isKept get() = !isTemporary && !isMaking

    /** The person left without the message; a draft that a move is still making must not stay. */
    private var isDiscarded = false

    /**
     * The draft the screen starts from, or none for a blank message. A reply from a project's mail is written from
     * [replyMailboxId]; without a mailbox there is no draft of it either.
     */
    suspend fun open(start: MailComposeStart, replyMailboxId: String?): MailWrite<MailDraft?> {
        val opened: MailWrite<MailDraft?> = when (start) {
            MailComposeStart.New -> MailWrite.Done(null)
            is MailComposeStart.Reply -> prefilled(
                MailPrefill(start.mailboxId, start.mode.toDraftMode(), start.sourceEmailId, body = ""),
            )
            is MailComposeStart.Draft -> mailAttempt { drafts.read(start.draftId) }.toWrite()
            is MailComposeStart.ProjectReply -> if (replyMailboxId == null) {
                MailWrite.Done(null)
            } else {
                val mode = start.mode.toDraftMode()
                prefilled(MailPrefill(replyMailboxId, mode, sourceEmailId = null, body = "", start.replyTo))
            }
        }
        if (opened is MailWrite.Done) draft = opened.value
        return opened
    }

    private suspend fun prefilled(prefill: MailPrefill): MailWrite<MailDraft?> =
        mailWrite { drafts.createPrefilled(prefill) }.also { if (it is MailWrite.Done) isTemporary = true }

    /** Updates the draft, or makes one of a blank message; for another mailbox it is made again there. */
    suspend fun store(fields: MailDraftFields): MailWrite<MailDraft> {
        val existing = draft
        return when {
            existing == null -> make(fields)
            existing.mailboxId != fields.mailboxId -> move(existing, fields)
            else -> changing { drafts.update(existing.id, existing.version, fields) }
        }
    }

    private suspend fun make(fields: MailDraftFields): MailWrite<MailDraft> {
        isMaking = true
        return try {
            changing { drafts.create(fields, threadId = null) }
                .also { if (it is MailWrite.Done) isTemporary = true }
        } finally {
            isMaking = false
        }
    }

    suspend fun detach(fileItemId: String): MailWrite<MailDraft> {
        val existing = draft ?: return MailWrite.Failed(null)
        return changing { drafts.detach(existing.id, copies[fileItemId] ?: fileItemId) }
    }

    /** Discards the draft, and answers whether it is gone. */
    suspend fun discard(): Boolean {
        val unsent = draft ?: return true
        isDiscarded = true
        isDiscarded = mailAttempt { drafts.discard(unsent.id) } is RepositoryResult.Content
        return isDiscarded
    }

    /** It runs to its end also when the screen closes, or the draft would stay in both mailboxes. */
    private suspend fun move(old: MailDraft, fields: MailDraftFields): MailWrite<MailDraft> {
        val written = withContext(NonCancellable) {
            when (val moved = MoveMailDraft(drafts)(old, fields)) {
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
        }
        // What comes after it, a send above all, is not for a screen that closed.
        currentCoroutineContext().ensureActive()
        return written
    }

    /** Runs a write that answers the draft as it is then. */
    suspend fun changing(
        write: suspend () -> RepositoryResult<MailOutcome<MailDraft>>,
    ): MailWrite<MailDraft> = mailWrite(write).also { if (it is MailWrite.Done) draft = it.value }
}
