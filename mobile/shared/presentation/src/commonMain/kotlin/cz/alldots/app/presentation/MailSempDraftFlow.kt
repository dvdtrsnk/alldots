package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftReaders
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailSentDraft
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt
import cz.alldots.app.domain.mailWrite
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The reply Semp prepared in the thread [threadId]: the text the person sees, sending it and opening it in the editor.
 * The draft held here is the one the state shows, and both change at once: what waits for an answer is read before
 * the draft is taken over, and a read of the thread changes nothing while a write of the draft runs. [reload] reads the
 * thread again once the reply is in it.
 */
@Suppress("TooManyFunctions") // The one owner of the draft: each way it changes is a function.
internal class MailSempDraftFlow(
    private val host: FlowHost<MailThreadState, MailThreadEffect>,
    private val threadId: String,
    private val drafts: MailDraftRepository,
    private val readers: MailDraftReaders,
    private val linked: () -> List<MailSpaceProject>,
    private val reload: () -> Unit,
) {
    private var draft: MailDraft? = null

    /** Whether the draft came with [MailThreadAction.ShowDraft], so that a load of the thread without one keeps it. */
    private var isGiven = false

    /** How often the draft was replaced or written here: what was read before the last time is older than it. */
    var changes = 0
        private set
    private var givenJob: Job? = null

    /**
     * The names of those who will read [shown] in a conversation linked to [links]. One that cannot be read now stays
     * as it is shown: the send reads it again.
     */
    suspend fun seenIn(shown: MailDraft?, links: List<MailSpaceProject>): List<String> {
        if (shown == null) return emptyList()
        val names = mailAttempt { readers.names(shown, links) }
        return (names as? RepositoryResult.Content)?.value ?: host.state.seenIn
    }

    fun onAction(action: MailThreadAction.Drafting) = when (action) {
        is MailThreadAction.ShowDraft -> showGiven(action.draftId)
        is MailThreadAction.SendDraft -> send(action.body)
        is MailThreadAction.EditDraft -> edit(action.body)
    }

    /**
     * The draft [emailId] of the thread if an agent made it; the person's own drafts are not offered as a reply. One
     * that could not be read is the draft that is shown already, over which the person may be typing.
     */
    suspend fun read(emailId: String): MailDraft? {
        val before = changes
        val answer = mailAttempt { drafts.read(emailId) }
        return when {
            before != changes -> draft
            answer is RepositoryResult.Content -> answer.value.takeIf { it.isOfferable() }
            answer.isGone() -> null
            else -> draft
        }
    }

    /** The draft that [show] of [loaded] answers. */
    fun upcoming(loaded: MailDraft?): MailDraft? = if (loaded == null && isGiven) draft else loaded

    /**
     * Whether what was read after [asOf] changes still says what the draft is: it was neither replaced nor written
     * since, and no write of it runs.
     */
    fun isCurrent(asOf: Int) = asOf == changes && host.state.sendPhase != MailSendPhase.SENDING

    /**
     * Takes the draft a load of the thread found and answers the one to show. It read the draft after [asOf] changes;
     * one that is not current any more ([isCurrent]) is kept.
     */
    fun show(loaded: MailDraft?, asOf: Int): MailDraft? {
        if (!isCurrent(asOf) || loaded == draft) return draft
        changes += 1
        if (loaded != null || !isGiven) {
            draft = loaded
            isGiven = false
        }
        return draft
    }

    private fun showGiven(draftId: String) {
        if (host.state.sendPhase == MailSendPhase.SENDING) return
        givenJob?.cancel()
        givenJob = host.scope.launch {
            val before = changes
            val answer = mailAttempt { drafts.read(draftId) }
            ensureActive()
            // A load of the thread, which reads its drafts too, brought another version of it meanwhile.
            if (before != changes && draft?.id == draftId) return@launch
            changes += 1
            val given = (answer as? RepositoryResult.Content)?.value
            if (given != null && given.isOfferable() && given.threadId == threadId) {
                // The names are read first: until they are here, Send and Edit act on the draft that is shown.
                val readAt = changes
                val names = seenIn(given, linked())
                ensureActive()
                // A load of the thread brought another version of it while the readers were read.
                if (readAt != changes && draft != null) return@launch
                draft = given
                isGiven = true
                host.update { it.copy(draft = given.toSempDraft(), seenIn = names) }
            } else if ((answer.isGone() || given?.isSent == true) && draft?.id == draftId) {
                draft = null
                isGiven = false
                host.update { it.copy(draft = null, seenIn = emptyList()) }
            }
        }
    }

    private fun send(body: String) = changing { current ->
        val seen = mailAttempt { readers.again(current) }
        currentCoroutineContext().ensureActive()
        if (seen !is RepositoryResult.Content) {
            failed(MailWrite.Failed((seen as? RepositoryResult.Failure)?.kind))
            return@changing
        }
        val isNews = !host.state.seenIn.containsAll(seen.value)
        host.update { it.copy(seenIn = seen.value) }
        if (isNews) {
            host.update { it.copy(sendPhase = MailSendPhase.IDLE) }
            return@changing
        }
        val sent: MailWrite<MailSentDraft> = when (val saved = drafts.saveBody(current, body)) {
            is MailWrite.Done -> {
                saved(saved.value)
                mailWrite { drafts.send(saved.value.id) }
            }
            is MailWrite.Failed -> saved
        }
        currentCoroutineContext().ensureActive()
        when (sent) {
            is MailWrite.Done -> {
                draft = null
                isGiven = false
                val done = MailSendPhase.SENT
                val from = sent.value.mailboxName
                host.update { it.copy(sendPhase = done, sentFrom = from, draft = null, seenIn = emptyList()) }
                reload()
            }
            is MailWrite.Failed -> failed(sent)
        }
    }

    private fun edit(body: String) {
        val current = shown() ?: return
        if (body == current.body && host.state.sendPhase != MailSendPhase.SENDING) {
            host.emit(MailThreadEffect.Compose(MailComposeStart.Draft(current.id)))
            return
        }
        changing {
            val saved = drafts.saveBody(it, body)
            currentCoroutineContext().ensureActive()
            when (saved) {
                is MailWrite.Done -> {
                    saved(saved.value)
                    host.update { state -> state.copy(sendPhase = MailSendPhase.IDLE) }
                    host.emit(MailThreadEffect.Compose(MailComposeStart.Draft(saved.value.id)))
                }
                is MailWrite.Failed -> failed(saved)
            }
        }
    }

    /** Runs one write of the draft at a time; it publishes nothing once the screen is closed. */
    private fun changing(write: suspend (MailDraft) -> Unit) {
        val current = shown()
        if (current == null || host.state.sendPhase == MailSendPhase.SENDING) return
        host.update { it.copy(sendPhase = MailSendPhase.SENDING, sendFailure = null, sendRefusal = null) }
        givenJob?.cancel()
        changes += 1
        host.scope.launch {
            write(current)
            changes += 1
        }
    }

    /** The draft the person sees; none while the thread is read from an empty screen, which keeps it unshown. */
    private fun shown() = draft?.takeIf { host.state.draft != null }

    /** Takes over the draft as it was just stored. */
    private suspend fun saved(stored: MailDraft) {
        currentCoroutineContext().ensureActive()
        draft = stored
        host.update { it.copy(draft = stored.toSempDraft()) }
    }

    private fun failed(write: MailWrite.Failed) = host.update {
        it.copy(sendPhase = MailSendPhase.FAILED, sendFailure = write.failure, sendRefusal = write.refusal)
    }
}

private fun MailDraft.isOfferable() = createdByAgent && !isSent

/** Whether the server has the draft no more: it was discarded, here or elsewhere. */
private fun RepositoryResult<MailDraft>?.isGone() =
    this is RepositoryResult.Failure && (kind == FailureKind.NOT_FOUND || kind == FailureKind.REJECTED)

/** The stored draft when [body] is its text, else the draft saved with [body] against its version. */
private suspend fun MailDraftRepository.saveBody(current: MailDraft, body: String): MailWrite<MailDraft> =
    if (body == current.body) {
        MailWrite.Done(current)
    } else {
        mailWrite { update(current.id, current.version, current.fields(body)) }
    }
