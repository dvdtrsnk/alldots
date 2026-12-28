package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.MailAccount
import cz.alldots.app.domain.MailAddress
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftFields
import cz.alldots.app.domain.MailDraftMode
import cz.alldots.app.domain.MailDraftReaders
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.MailSentDraft
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailWrite
import cz.alldots.app.domain.MailboxRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt
import cz.alldots.app.domain.replyMailbox
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

private const val SUGGESTION_DELAY_MILLIS = 250L

/**
 * A new message, the reply to one, or a saved draft. A new message becomes a draft on the server when it is saved, gets
 * a file or is sent; a reply is a draft from the start, because the server writes its recipients, subject and quote. Sending always goes through
 * the draft as the person: update with the text, then send. A draft that was made only for this screen is discarded when
 * the person leaves without sending it; a draft that was already there (Semp's) is left alone.
 *
 * A draft that members of a shared project will read says so ([MailComposeState.seenIn]), which is read again before
 * it is sent.
 */
class MailComposeViewModel internal constructor(
    private val start: MailComposeStart,
    private val drafts: MailDraftRepository,
    private val mailboxes: MailboxRepository,
    private val mail: MailRepository,
    sharing: MailSpaceSharing,
) : ScreenViewModel<MailComposeState, MailComposeAction, MailComposeEffect>(MailComposeState()) {
    private var loadJob: Job? = null
    private var suggestJob: Job? = null
    private var saves = 0

    /** How often the person asked to leave, which a send that is still being checked gives way to. */
    private var leaves = 0
    private val readers = MailDraftReaders(mail, drafts, sharing)

    /** Whether the screen was told to close, which it is once. */
    private var hasLeft = false
    private val session = MailDraftSession(drafts)
    private val attaching = MailComposeAttachFlow(
        FlowHost(viewModelScope, { state.value }, { update(it) }, { emit(it) }),
        session,
    )

    init {
        load()
    }

    override fun onAction(action: MailComposeAction) {
        if (isClosed) return
        when (action) {
            MailComposeAction.Retry -> load()
            is MailComposeAction.Addressing -> address(action)
            is MailComposeAction.SelectSender -> update { it.copy(senderId = action.mailboxId) }
            is MailComposeAction.AttachFiles -> attach(action)
            is MailComposeAction.RemoveAttachment -> attaching.remove(action.id)
            is MailComposeAction.SaveDraft -> saveDraft(action)
            is MailComposeAction.Send -> send(action.subject, action.body)
            MailComposeAction.Discard -> {
                leaves += 1
                leaving { session.discard() }
            }
            MailComposeAction.Cancel -> cancel()
        }
    }

    private fun address(action: MailComposeAction.Addressing) = when (action) {
        is MailComposeAction.SearchContacts -> searchContacts(action.text.trim())
        is MailComposeAction.AddRecipient -> addRecipient(MailRecipient(action.name, action.address), action.field)
        is MailComposeAction.AddAddress -> addAddress(action.text.trim(), action.field)
        is MailComposeAction.RemoveRecipient -> update { it.without(action.address, action.field) }
    }

    private fun load() {
        loadJob?.cancel()
        update { MailComposeState() }
        loadJob = viewModelScope.launch {
            val accounts = mailAttempt { mailboxes.mailboxes() }
            val senders = (accounts as? RepositoryResult.Content)?.value.orEmpty().toSenders()
            val prepared: MailWrite<MailDraft?> = when (accounts) {
                is RepositoryResult.Content -> when (
                    val from = (start as? MailComposeStart.ProjectReply)
                        ?.let { mail.replyMailbox(it.ownThreadId, senders.map { sender -> sender.mailboxId }) }
                        ?: MailWrite.Done(null)
                ) {
                    is MailWrite.Done -> session.open(start, from.value)
                    is MailWrite.Failed -> from
                }
                is RepositoryResult.Failure -> MailWrite.Failed(accounts.kind)
                null -> MailWrite.Failed(null)
            }
            ensureActive()
            when (prepared) {
                is MailWrite.Done -> {
                    // A read that fails names nobody here; the send reads again and does not go without an answer.
                    val seen = prepared.value?.let { draft -> mailAttempt { readers.of(draft) } }
                    ensureActive()
                    val files = attaching.opened(prepared.value)
                    val names = (seen as? RepositoryResult.Content)?.value.orEmpty()
                    update { it.ready(senders, prepared.value).copy(attachments = files, seenIn = names) }
                }
                is MailWrite.Failed -> update {
                    it.copy(phase = MailComposePhase.ERROR, failure = prepared.failure, refusal = prepared.refusal)
                }
            }
        }
    }

    private fun searchContacts(text: String) {
        suggestJob?.cancel()
        if (text.isEmpty()) {
            update { it.copy(suggestions = emptyList()) }
            return
        }
        val taken = state.value.let { it.to + it.cc }.map { it.address }
        suggestJob = viewModelScope.launch {
            delay(SUGGESTION_DELAY_MILLIS)
            val result = mailAttempt { drafts.contacts(text, taken) }
            ensureActive()
            val found = (result as? RepositoryResult.Content)?.value.orEmpty()
            update { it.copy(suggestions = found.map { c -> MailSuggestion(c.name, c.address, c.relationship) }) }
        }
    }

    private fun addAddress(text: String, field: MailRecipientField) {
        if (MailAddressRule.accepts(text)) {
            addRecipient(MailRecipient("", text), field)
        } else {
            update { it.copy(invalidAddress = true) }
        }
    }

    private fun addRecipient(recipient: MailRecipient, field: MailRecipientField) {
        suggestJob?.cancel()
        update {
            (if (it.has(recipient.address, field)) it else it.adding(recipient, field))
                .copy(suggestions = emptyList(), invalidAddress = false)
        }
    }

    /** A file that comes once the message is on its way or gone would only make another draft of it. */
    private fun attach(action: MailComposeAction.AttachFiles) {
        val current = state.value
        val fields = current.fields(action.subject, action.body)
        if (fields != null && !current.isSendingOrSent) attaching.attach(action.files, fields)
    }

    private fun send(subject: String, body: String) {
        val current = state.value
        val fields = current.fields(subject, body)
        if (fields == null || !current.canSend()) return
        update { it.copy(sendPhase = MailSendPhase.SENDING, sendFailure = null, sendRefusal = null) }
        val removals = session.failedRemovals
        val asked = leaves
        viewModelScope.launch {
            val draft = session.draft
            val seen = if (draft == null) {
                RepositoryResult.Content(emptyList())
            } else {
                mailAttempt { readers.again(draft) }
            }
            ensureActive()
            when {
                leaves != asked -> update { it.copy(sendPhase = MailSendPhase.IDLE) }
                seen !is RepositoryResult.Content -> {
                    val kind = (seen as? RepositoryResult.Failure)?.kind
                    update { it.afterSend(MailWrite.Failed(kind)) }
                }
                !state.value.seenIn.containsAll(seen.value) ->
                    update { it.copy(seenIn = seen.value, sendPhase = MailSendPhase.IDLE) }
                else -> {
                    update { it.copy(seenIn = seen.value) }
                    val sent = session.send(fields, removals)
                    ensureActive()
                    update { it.afterSend(sent) }
                }
            }
        }
    }

    /** Every save is made, in order, and the last one says how it went: what was typed since is only in that one. */
    private fun saveDraft(action: MailComposeAction.SaveDraft) {
        val current = state.value
        val fields = current.fields(action.subject, action.body)
        if (fields == null || current.isSendingOrSent) return
        saves += 1
        val save = saves
        update { it.copy(savePhase = MailDraftSavePhase.SAVING, saveFailure = null, saveRefusal = null) }
        viewModelScope.launch {
            val saved = session.save(fields, keep = true)
            ensureActive()
            if (save == saves) update { it.afterSave(saved) }
            if (action.close && saved is MailWrite.Done) leaving { true }
        }
    }

    /**
     * Only a draft that this screen made and did not send is discarded, and only once: leaving again after a failed
     * discard keeps it.
     */
    private fun cancel() {
        leaves += 1
        val current = state.value
        val hasNothing = session.isKept || current.discardFailed || current.sendPhase == MailSendPhase.SENT
        leaving { hasNothing || session.leave(sending = current.sendPhase == MailSendPhase.SENDING) }
    }

    private fun leaving(discard: suspend () -> Boolean) {
        viewModelScope.launch {
            val discarded = discard()
            ensureActive()
            if (!discarded) update { it.copy(discardFailed = true) }
            if (discarded && !hasLeft) {
                hasLeft = true
                emit(MailComposeEffect.Close)
            }
        }
    }
}

/**
 * Whether [address] is written to already. A blind copy does not count for the other fields: the screen of the phone
 * does not show it, so an address refused for its sake would vanish without a reason.
 */
private fun MailComposeState.has(address: String, field: MailRecipientField): Boolean {
    val taken = if (field == MailRecipientField.BCC) to + cc + bcc else to + cc
    return taken.any { it.address.equals(address, ignoreCase = true) }
}

private fun MailComposeState.without(address: String, field: MailRecipientField?): MailComposeState {
    fun List<MailRecipient>.left(of: MailRecipientField): List<MailRecipient> {
        val leaves = if (field == null) of != MailRecipientField.BCC else field == of
        return if (leaves) filterNot { it.address == address } else this
    }
    return copy(
        to = to.left(MailRecipientField.TO),
        cc = cc.left(MailRecipientField.CC),
        bcc = bcc.left(MailRecipientField.BCC),
    )
}

private fun MailComposeState.adding(recipient: MailRecipient, field: MailRecipientField) = when (field) {
    MailRecipientField.TO -> copy(to = to + recipient)
    MailRecipientField.CC -> copy(cc = cc + recipient)
    MailRecipientField.BCC -> copy(bcc = bcc + recipient)
}

private val MailComposeState.isSendingOrSent
    get() = sendPhase == MailSendPhase.SENDING || sendPhase == MailSendPhase.SENT

/** Somebody to send to, no send under way and every file in the draft. */
private fun MailComposeState.canSend() = to.isNotEmpty() && sendPhase != MailSendPhase.SENDING &&
    attachments.all { it.phase == MailComposeAttachmentPhase.READY }

/** The draft as it is written now, or `null` without a mailbox to send from. */
private fun MailComposeState.fields(subject: String, body: String): MailDraftFields? {
    val sender = senders.firstOrNull { it.mailboxId == senderId } ?: return null
    return MailDraftFields(
        mailboxId = sender.mailboxId,
        from = sender.address,
        to = to.map { MailAddress(it.name, it.address) },
        cc = cc.map { MailAddress(it.name, it.address) },
        bcc = bcc.map { MailAddress(it.name, it.address) },
        subject = subject,
        body = body,
    )
}

private fun MailComposeState.afterSend(sent: MailWrite<MailSentDraft>) = when (sent) {
    is MailWrite.Done -> copy(sendPhase = MailSendPhase.SENT, sentFrom = sent.value.mailboxName)
    is MailWrite.Failed ->
        copy(sendPhase = MailSendPhase.FAILED, sendFailure = sent.failure, sendRefusal = sent.refusal)
}

private fun MailComposeState.afterSave(saved: MailWrite<MailDraft>) = when (saved) {
    is MailWrite.Done -> copy(savePhase = MailDraftSavePhase.SAVED)
    is MailWrite.Failed ->
        copy(savePhase = MailDraftSavePhase.FAILED, saveFailure = saved.failure, saveRefusal = saved.refusal)
}

private fun List<MailAccount>.toSenders(): List<MailSender> =
    mapNotNull { account -> account.primaryAddress?.let { MailSender(account.id, account.name, it) } }

internal fun MailReplyMode.toDraftMode() = when (this) {
    MailReplyMode.REPLY -> MailDraftMode.REPLY
    MailReplyMode.REPLY_ALL -> MailDraftMode.REPLY_ALL
    MailReplyMode.FORWARD -> MailDraftMode.FORWARD
}

private fun MailComposeState.ready(senders: List<MailSender>, draft: MailDraft?): MailComposeState {
    val known = senders.toMutableList()
    if (draft != null && known.none { it.mailboxId == draft.mailboxId }) {
        known += MailSender(draft.mailboxId, draft.from, draft.from)
    }
    return copy(
        phase = MailComposePhase.EDITING,
        failure = null,
        refusal = null,
        senders = known,
        senderId = draft?.mailboxId ?: known.firstOrNull()?.mailboxId,
        to = draft?.to.orEmpty().map { MailRecipient(it.name, it.address) },
        cc = draft?.cc.orEmpty().map { MailRecipient(it.name, it.address) },
        bcc = draft?.bcc.orEmpty().map { MailRecipient(it.name, it.address) },
        initialSubject = draft?.subject.orEmpty(),
        initialBody = draft?.body.orEmpty(),
    )
}
