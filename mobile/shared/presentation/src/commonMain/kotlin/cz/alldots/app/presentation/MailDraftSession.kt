package cz.alldots.app.presentation

import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftFields
import cz.alldots.app.domain.MailDraftFile
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailSentDraft
import cz.alldots.app.domain.MailWrite
import cz.alldots.app.domain.mailWrite
import cz.alldots.app.domain.then
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The server's draft behind a message being written. Every write waits for the one before it, because each carries the
 * version the last one answered.
 */
internal class MailDraftSession(private val drafts: MailDraftRepository) {
    private val writes = Mutex()

    private val held = MailHeldDraft(drafts)

    /** Whether leaving has nothing to discard. */
    val isKept get() = held.isKept

    /** The draft as the last write answered it; `null` for a message that has none. */
    val draft get() = held.draft

    /** The person is leaving without the message, so nothing more is sent or uploaded for it. */
    private var isLeaving = false

    /** How many files could not be taken off, the last of them for [lastFailedRemoval]. */
    var failedRemovals = 0
        private set
    private var lastFailedRemoval: MailWrite.Failed? = null

    /** The draft the screen starts from, or none for a blank message. */
    suspend fun open(start: MailComposeStart, replyMailboxId: String? = null): MailWrite<MailDraft?> =
        held.open(start, replyMailboxId)

    /** Stores [fields]; [keep] says the person wants the draft to stay. */
    suspend fun save(fields: MailDraftFields, keep: Boolean): MailWrite<MailDraft> = writes.withLock {
        held.store(fields).also { if (it is MailWrite.Done && keep) held.isTemporary = false }
    }

    /**
     * Sends the message as the person saw it when [failedRemovals] was [removals]: a file whose removal failed since is
     * still in it, so nothing is sent then.
     */
    suspend fun send(fields: MailDraftFields, removals: Int): MailWrite<MailSentDraft> = writes.withLock {
        val stored = lastFailedRemoval?.takeIf { failedRemovals != removals } ?: held.store(fields)
        when {
            stored is MailWrite.Failed -> stored
            isLeaving || stored !is MailWrite.Done -> MailWrite.Failed(null)
            else -> mailWrite { drafts.send(stored.value.id) }.also { if (it is MailWrite.Done) held.draft = null }
        }
    }

    /**
     * Attaches [file], to a new draft with [fields] when there is none yet. One that is not [wanted] any more once it is
     * there is taken off again before the next write, a send above all.
     */
    suspend fun attach(
        fields: MailDraftFields,
        file: MailDraftFile,
        wanted: () -> Boolean,
    ): MailWrite<MailAttachedFile> = writes.withLock {
        val existing = held.draft
        when (val target = if (existing != null) MailWrite.Done(existing) else held.store(fields)) {
            is MailWrite.Done -> if (isLeaving) MailWrite.Failed(null) else upload(target.value, file, wanted)
            is MailWrite.Failed -> target
        }
    }

    private suspend fun upload(
        target: MailDraft,
        file: MailDraftFile,
        wanted: () -> Boolean,
    ): MailWrite<MailAttachedFile> {
        val before = target.fileItemIds()
        return held.changing { drafts.attach(target.id, file) }.then { attached ->
            val added = attached.fileItemIds().firstOrNull { it !in before }
            val left = if (added == null || wanted()) null else takeOff(added)
            MailWrite.Done(MailAttachedFile(added.takeIf { left !is MailWrite.Done }, left as? MailWrite.Failed))
        }
    }

    suspend fun detach(fileItemId: String): MailWrite<MailDraft> = writes.withLock { takeOff(fileItemId) }

    private suspend fun takeOff(fileItemId: String): MailWrite<MailDraft> {
        val taken = held.detach(fileItemId)
        if (taken is MailWrite.Failed) {
            failedRemovals += 1
            lastFailedRemoval = taken
        }
        return taken
    }

    /** Discards the draft once the writes before it are done, and answers whether it is gone. */
    suspend fun discard(): Boolean = writes.withLock { held.discard() }

    /**
     * Discards a draft that was made only for this screen, and answers whether nothing of it is left. Whether it was is
     * decided once the writes before it are done, a save the person asked for among them; only a message that is
     * [sending] from its draft is not waited for.
     */
    suspend fun leave(sending: Boolean): Boolean {
        isLeaving = true
        return try {
            if (sending && held.draft != null) held.discard() else writes.withLock { isKept || held.discard() }
        } finally {
            isLeaving = false
        }
    }
}

/**
 * An uploaded file: its Files item in the draft, or `null` when it is not there or was there before. A file that should
 * have been taken off again and is still there says why in [notTakenOff].
 */
internal data class MailAttachedFile(val fileItemId: String?, val notTakenOff: MailWrite.Failed? = null)

private fun MailDraft.fileItemIds() = attachments.map { it.fileItemId }
