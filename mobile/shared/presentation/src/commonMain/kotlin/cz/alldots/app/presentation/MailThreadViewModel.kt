package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailRefusal
import cz.alldots.app.domain.MailContentRepository
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.MailSentDraft
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailThreadDetail
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * One mail thread with the reply Semp prepared as a draft. Opening a thread that is unread marks it read. A flag, a move
 * or a task is a request to the server; its failure is state, and a thread that was archived or trashed closes the
 * screen. Sending the draft saves the text first when the person changed it; an agent only proposes a send, so this
 * is always the person's own send.
 *
 * A message the server holds only as an index entry has no body until it is fetched from the mail provider. The screen
 * fetches it when the message is open: the newest message, which the thread opens with, as soon as the thread is shown,
 * any other when the person opens it. A failed fetch is state of that message and is asked for again with
 * [MailThreadAction.LoadBody], by opening the message again or by a reload of the thread. Each message and each
 * attachment save keeps its own state, so one slow provider fetch holds up nothing else.
 *
 * A person who owns a space can link the thread to a project there and make a task or copy an attachment into it
 * ([MailThreadSpaceFlow], [MailThreadFetchFlow]). The thread and the owned spaces are read again after each of these
 * that the server carried out or gave a [cz.alldots.app.core.MailSpaceRefusal], and after every link that failed: the
 * server decides from its own link where a task or a copy goes, so until a read answers neither is sent
 * ([throughLink]). A space the person lost ([lostSpaces]) takes the link with it, and [changes] of what the device keeps
 * read the owned spaces and the names of the link again.
 */
@Suppress("TooManyFunctions") // The one owner of the thread: each way it changes is a function.
class MailThreadViewModel internal constructor(
    private val threadId: String,
    private val mail: MailRepository,
    private val drafts: MailDraftRepository,
    content: MailContentRepository,
    sharing: MailSpaceSharing,
    lostSpaces: Flow<String> = emptyFlow(),
    changes: Flow<Unit> = emptyFlow(),
    private val undo: MailUndo? = null,
) : ScreenViewModel<MailThreadState, MailThreadAction, MailThreadEffect>(MailThreadState()) {
    private var loadJob: Job? = null
    private var expanded: Set<String>? = null
    private var detail: MailThreadDetail? = null
    private var draft: MailDraft? = null

    /** A write of the link failed and the thread was not read since, so the server may have another link. */
    private var linkUnsure = false

    /** What the person asked for while the link was unsure, for the next read of the thread to run ([throughLink]). */
    private var waiting = emptyList<Waiting>()

    private class Waiting(val link: MailSpaceProject?, val forTask: Boolean, val run: () -> Unit)

    private val host =
        FlowHost<MailThreadState, MailThreadEffect>(viewModelScope, { state.value }, { update(it) }, { emit(it) })
    private val space = MailThreadSpaceFlow(
        host,
        threadId,
        sharing,
        link = { detail?.spaceProject },
        linked = ::linked,
        reread = { unsure ->
            linkUnsure = linkUnsure || unsure
            reread()
        },
    )
    private val fetching = MailThreadFetchFlow(host, content, sharing, { detail }, { expanded.orEmpty() }) { failure ->
        // The row of the copy leaves with the link the refusal is about, so the thread says why.
        failure?.let(space::failed)
        reread()
    }

    init {
        viewModelScope.launch { lostSpaces.collect(::dropSpace) }
        reloadOnChanges(changes, space::refresh)
        load(showWait = true)
    }

    @Suppress("CyclomaticComplexMethod") // One branch per action.
    override fun onAction(action: MailThreadAction) {
        if (isClosed) return
        when (action) {
            MailThreadAction.Retry -> load(showWait = true)
            MailThreadAction.Refresh -> load(showWait = state.value.phase != MailThreadPhase.CONTENT)
            is MailThreadAction.ToggleMessage -> toggleMessage(action.emailId)
            is MailThreadAction.LoadBody -> fetching.fetchBody(action.emailId)
            is MailThreadAction.SaveAttachment -> fetching.saveAttachment(action.emailId, action.attachmentId)
            is MailThreadAction.CopyAttachment -> throughLink(
                Waiting(detail?.spaceProject, forTask = false) {
                    fetching.copyAttachment(action.emailId, action.attachmentId)
                },
            )
            is MailThreadAction.Space -> handle(action.action)
            MailThreadAction.ToggleFlag -> toggleFlag()
            is MailThreadAction.Move -> move(action.to)
            is MailThreadAction.SendDraft -> sendDraft(action.body)
            is MailThreadAction.EditDraft -> editDraft(action.body)
            MailThreadAction.AddTask -> addTask()
            is MailThreadAction.Open -> open(action.target)
            MailThreadAction.DismissFailure -> update { it.withFailure(failed = false) }
        }
    }

    /** Reads the thread again after a write of its space, which said itself what failed: this read stays silent. */
    private fun reread() = load(showWait = false, silent = true)

    /**
     * Reads the thread, with [showWait] from an empty screen. A failure of a [silent] read leaves the shown thread
     * without a notice, unless something was [waiting] for it.
     */
    private fun load(showWait: Boolean, silent: Boolean = false) {
        loadJob?.cancel()
        update {
            if (showWait) {
                MailThreadState(sentFrom = it.sentFrom, space = it.space.copy(failure = null))
            } else {
                it.copy(refreshing = true)
            }
        }
        space.loadSpaces()
        loadJob = viewModelScope.launch {
            val result = mailAttempt { mail.thread(threadId) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> {
                    val sempDraft = result.value.messages.lastOrNull { it.isDraft() }
                        ?.let { drafts.readSempDraft(it.emailId) }
                    ensureActive()
                    show(result.value, sempDraft)
                    runWaiting()
                }
                is RepositoryResult.Failure -> failLoad(result.kind, silent)
                null -> failLoad(null, silent)
            }
        }
    }

    private fun failLoad(kind: FailureKind?, silent: Boolean) {
        val quiet = silent && waiting.isEmpty()
        waiting = emptyList()
        update { it.failedLoad(kind, quiet) }
    }

    private fun show(loaded: MailThreadDetail, sempDraft: MailDraft?) {
        detail = loaded
        linkUnsure = false
        draft = sempDraft
        val open = expanded ?: loaded.defaultExpanded()
        expanded = open
        space.show(loaded.spaceProject)
        update { loaded.toState(open, fetching.fetches, sempDraft?.toSempDraft(), it) }
        open.forEach(fetching::fetchBody)
        // Opening a thread reads it; when the server refuses, the thread stays unread, which the list shows.
        if (loaded.unread) viewModelScope.launch { mailWrite { mail.setRead(threadId, read = true) } }
    }

    /** The server wrote [link] as the thread's link, which is shown at once and read again with the thread. */
    private fun linked(link: MailSpaceProject?) {
        detail = detail?.copy(spaceProject = link)
        linkUnsure = false
        space.show(link)
        fetching.linkChanged()
        reread()
    }

    /** Writing a link or closing the form of a task takes back what still [waiting] was asked for through it. */
    private fun handle(action: MailThreadSpaceAction) {
        when (action) {
            MailThreadSpaceAction.OpenTaskForm, is MailThreadSpaceAction.CreateTask ->
                return throughLink(Waiting(detail?.spaceProject, forTask = true) { space.handle(action) })
            is MailThreadSpaceAction.Link, MailThreadSpaceAction.Unlink -> waiting = emptyList()
            MailThreadSpaceAction.CloseTaskForm -> waiting = waiting.filterNot { it.forTask }
            MailThreadSpaceAction.OpenPicker, is MailThreadSpaceAction.ChooseSpace,
            MailThreadSpaceAction.ClosePicker,
            -> Unit
        }
        space.handle(action)
    }

    /**
     * Runs [asked], a task or a copy, which goes to the project the server has for the thread, once the shown link is
     * that one: not while a link is written, and after one that failed only when a read of the thread answers the link
     * that is shown ([runWaiting]). Of what is asked for the task only the last one waits.
     */
    private fun throughLink(asked: Waiting) {
        when {
            state.value.space.writingLink -> Unit
            linkUnsure -> {
                waiting = waiting.filterNot { it.forTask && asked.forTask } + asked
                load(showWait = false)
            }
            else -> asked.run()
        }
    }

    /** Runs what waited for the read that just answered, as far as the link is still the one it was asked for. */
    private fun runWaiting() {
        val due = waiting.filter { it.link == detail?.spaceProject }
        waiting = emptyList()
        due.forEach { it.run() }
    }

    /** Takes the lost space [spaceId] off the screen; a read on its way may still answer with its link. */
    private fun dropSpace(spaceId: String) {
        space.drop(spaceId)
        val linked = detail?.spaceProject?.spaceId == spaceId
        if (linked) {
            detail = detail?.copy(spaceProject = null)
            space.show(null)
            fetching.linkChanged()
        }
        if (linked || loadJob?.isActive == true) load(showWait = state.value.phase != MailThreadPhase.CONTENT)
    }

    private fun open(target: MailThreadTarget) {
        val effect = when (target) {
            is MailThreadTarget.Reply -> detail?.replyEffect(target.mode)
            is MailThreadTarget.Task -> MailThreadEffect.OpenTask(target.taskId)
            is MailThreadTarget.File -> MailThreadEffect.OpenFile(target.fileItemId)
            is MailThreadTarget.InSpace -> MailThreadEffect.OpenInSpace(target.item)
        }
        if (effect != null) emit(effect)
    }

    private fun toggleMessage(emailId: String) {
        val open = expanded.orEmpty().let { if (emailId in it) it - emailId else it + emailId }
        expanded = open
        update { it.copy(messages = it.messages.map { m -> m.copy(expanded = m.emailId in open) }) }
        if (emailId in open) fetching.fetchBody(emailId)
    }

    private fun toggleFlag() {
        val flagged = state.value.flagged
        update { it.copy(flagged = !flagged) }
        viewModelScope.launch {
            val result = mailWrite { mail.setFlagged(threadId, flagged = !flagged) }
            ensureActive()
            when (result) {
                is MailWrite.Done -> {
                    update { it.copy(flagged = result.value) }
                    undo?.flagged(threadId, flagged = !flagged)
                }
                is MailWrite.Failed -> update {
                    it.copy(flagged = flagged).withFailure(failed = true, result.refusal)
                }
            }
        }
    }

    private fun move(to: MailThreadMove) {
        if (state.value.acting) return
        update { it.copy(acting = true) }
        viewModelScope.launch {
            val result = mailWrite {
                when (to) {
                    MailThreadMove.ARCHIVE -> mail.archive(threadId)
                    MailThreadMove.TRASH -> mail.trash(threadId)
                    MailThreadMove.RESTORE -> mail.restore(threadId)
                }
            }
            ensureActive()
            update {
                it.copy(acting = false)
                    .withFailure(result is MailWrite.Failed, (result as? MailWrite.Failed)?.refusal)
            }
            if (result is MailWrite.Done) {
                when (to) {
                    MailThreadMove.ARCHIVE -> undo?.archived(threadId)
                    MailThreadMove.TRASH -> undo?.trashed(threadId)
                    MailThreadMove.RESTORE -> Unit
                }
                if (to == MailThreadMove.RESTORE) load(showWait = false) else emit(MailThreadEffect.Close)
            }
        }
    }

    private fun addTask() {
        if (state.value.creatingTask) return
        update { it.copy(creatingTask = true) }
        viewModelScope.launch {
            val result = mailAttempt { mail.createTask(threadId) }
            ensureActive()
            update {
                it.copy(creatingTask = false).withFailure(result !is RepositoryResult.Content)
            }
            if (result is RepositoryResult.Content) load(showWait = false)
        }
    }

    private fun sendDraft(body: String) {
        val current = draft
        if (current == null || state.value.sendPhase == MailSendPhase.SENDING) return
        update { it.copy(sendPhase = MailSendPhase.SENDING, sendFailure = null, sendRefusal = null) }
        viewModelScope.launch {
            val saved = drafts.saveBody(current, body)
            val sent: MailWrite<MailSentDraft> = when (saved) {
                is MailWrite.Done -> {
                    draft = saved.value
                    mailWrite { drafts.send(saved.value.id) }
                }
                is MailWrite.Failed -> saved
            }
            ensureActive()
            afterSend(sent)
        }
    }

    private fun editDraft(body: String) {
        val current = draft
        if (current == null || state.value.sendPhase == MailSendPhase.SENDING) return
        if (body == current.body) {
            emit(MailThreadEffect.Compose(MailComposeStart.Draft(current.id)))
            return
        }
        update { it.copy(sendPhase = MailSendPhase.SENDING, sendFailure = null, sendRefusal = null) }
        viewModelScope.launch {
            val saved = drafts.saveBody(current, body)
            ensureActive()
            when (saved) {
                is MailWrite.Done -> {
                    draft = saved.value
                    update { it.copy(sendPhase = MailSendPhase.IDLE) }
                    emit(MailThreadEffect.Compose(MailComposeStart.Draft(saved.value.id)))
                }
                is MailWrite.Failed -> update {
                    it.copy(sendPhase = MailSendPhase.FAILED, sendFailure = saved.failure, sendRefusal = saved.refusal)
                }
            }
        }
    }

    private fun afterSend(sent: MailWrite<MailSentDraft>) {
        when (sent) {
            is MailWrite.Done -> {
                draft = null
                update {
                    it.copy(
                        sendPhase = MailSendPhase.SENT,
                        sentFrom = sent.value.mailboxName,
                        draft = null,
                    )
                }
                load(showWait = false)
            }
            is MailWrite.Failed -> update {
                it.copy(sendPhase = MailSendPhase.FAILED, sendFailure = sent.failure, sendRefusal = sent.refusal)
            }
        }
    }
}

/** The draft is Semp's only when an agent made it; the person's own drafts are not offered as a reply. */
private suspend fun MailDraftRepository.readSempDraft(emailId: String): MailDraft? =
    (mailAttempt { read(emailId) } as? RepositoryResult.Content)?.value?.takeIf { it.createdByAgent }

/** The stored draft when [body] is its text, else the draft saved with [body] against its version. */
private suspend fun MailDraftRepository.saveBody(current: MailDraft, body: String): MailWrite<MailDraft> =
    if (body == current.body) {
        MailWrite.Done(current)
    } else {
        mailWrite { update(current.id, current.version, current.fields(body)) }
    }

/** Sets or clears the notice of the thread; the reason of an earlier write of its space leaves with it. */
private fun MailThreadState.withFailure(failed: Boolean, refusal: MailRefusal? = null): MailThreadState =
    copy(actionFailed = failed, actionRefusal = refusal, space = space.copy(failure = null))

/** A failed first load is an error; a failed refresh leaves the thread as it was, with a notice unless [silent]. */
private fun MailThreadState.failedLoad(kind: FailureKind?, silent: Boolean): MailThreadState =
    if (phase == MailThreadPhase.CONTENT) {
        copy(refreshing = false).let { if (silent) it else it.withFailure(failed = true) }
    } else {
        copy(phase = MailThreadPhase.ERROR, failure = kind)
    }

private fun MailThreadDetail.replyEffect(mode: MailReplyMode): MailThreadEffect? {
    val source = replySource()
    val mailboxId = source?.mailboxId
    return if (source != null && mailboxId != null) {
        MailThreadEffect.Compose(MailComposeStart.Reply(source.emailId, mailboxId, mode))
    } else {
        null
    }
}
