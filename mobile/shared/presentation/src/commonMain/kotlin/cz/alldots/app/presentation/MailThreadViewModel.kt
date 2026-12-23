package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailContentRepository
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.MailThreadDetail
import cz.alldots.app.domain.MailWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt
import cz.alldots.app.domain.mailWrite
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * One mail thread with the reply Semp prepared as a draft. Opening a thread that is unread marks it read. A flag, a move
 * or a task is a request to the server; its failure is state, and a thread that was archived or trashed closes the
 * screen. Sending the draft saves the text first when the person changed it; an agent only proposes a send, so this
 * is always the person's own send.
 *
 * A flag shows as set before the server answers, so its one request ends also after [close], and what the server took is
 * recorded for undo. Everything else ends with the screen.
 *
 * A message the server holds only as an index entry has no body until it is fetched from the mail provider. The screen
 * fetches it when the message is open: the newest message, which the thread opens with, as soon as the thread is shown,
 * any other when the person opens it. A failed fetch is state of that message and is asked for again with
 * [MailThreadAction.LoadBody], by opening the message again or by a reload of the thread. Each message and each
 * attachment save keeps its own state, so one slow provider fetch holds up nothing else.
 */
@OptIn(FlowPreview::class)
class MailThreadViewModel internal constructor(
    private val threadId: String,
    private val mail: MailRepository,
    private val drafts: MailDraftRepository,
    content: MailContentRepository,
    private val undo: MailUndo? = null,
    showsHtml: Boolean = false,
    changes: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<MailThreadState, MailThreadAction, MailThreadEffect>(MailThreadState()) {
    private var loadJob: Job? = null
    private var expanded: Set<String>? = null
    private var detail: MailThreadDetail? = null

    /** The screen was told to close, which it is told once. */
    private var left = false
    private val host = FlowHost<MailThreadState, MailThreadEffect>(
        viewModelScope,
        { state.value },
        { update(it) },
        { emit(it) },
    )
    private val drafting = MailSempDraftFlow(host, threadId, drafts) { load(showWait = false) }
    private val fetching = MailThreadFetchFlow(
        host,
        content,
        showsHtml,
        { detail },
        { expanded.orEmpty() },
    )

    init {
        reloadOnChanges(changes.debounce(REMOTE_REFRESH_DELAY_MILLIS)) {
            if (!left && state.value.phase == MailThreadPhase.CONTENT) onAction(MailThreadAction.Reload)
        }
        load(showWait = true)
    }

    override fun onAction(action: MailThreadAction) {
        if (isClosed) return
        when (action) {
            MailThreadAction.Retry -> load(showWait = true)
            MailThreadAction.Refresh, MailThreadAction.Reload -> load(
                showWait = state.value.phase != MailThreadPhase.CONTENT,
                marksRead = action != MailThreadAction.Reload,
            )
            is MailThreadAction.ToggleMessage -> toggleMessage(action.emailId)
            is MailThreadAction.Fetch -> fetching.onAction(action)
            MailThreadAction.ToggleFlag -> toggleFlag()
            is MailThreadAction.PutAway -> putAway(action)
            is MailThreadAction.Drafting -> drafting.onAction(action)
            MailThreadAction.AddTask -> addTask()
            is MailThreadAction.Open -> open(action.target)
            MailThreadAction.DismissFailure -> update { it.copy(actionFailed = false, actionRefusal = null) }
        }
    }

    private fun load(showWait: Boolean, marksRead: Boolean = true) {
        loadJob?.cancel()
        update { if (showWait) MailThreadState(sentFrom = it.sentFrom) else it.copy(refreshing = true) }
        loadJob = viewModelScope.launch {
            val result = mailAttempt { mail.thread(threadId) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> {
                    val sempDraft = result.value.messages.lastOrNull { it.isDraft() }
                        ?.let { drafting.read(it.emailId) }
                    ensureActive()
                    show(result.value, sempDraft, marksRead)
                }
                is RepositoryResult.Failure -> loadFailed(result.kind, isQuiet = !marksRead)
                null -> loadFailed(null, isQuiet = !marksRead)
            }
        }
    }

    /** Nobody asked for a quiet load, so its failure is not told; a thread that is gone leaves the screen. */
    private fun loadFailed(kind: FailureKind?, isQuiet: Boolean) {
        val shown = state.value.phase == MailThreadPhase.CONTENT
        when {
            !isQuiet || !shown -> update { it.failedLoad(kind) }
            kind == FailureKind.NOT_FOUND -> leave()
            else -> update { it.copy(refreshing = false) }
        }
    }

    private fun leave() {
        if (left) return
        left = true
        emit(MailThreadEffect.Close)
    }

    private fun show(loaded: MailThreadDetail, sempDraft: MailDraft?, marksRead: Boolean) {
        detail = loaded
        val shown = drafting.show(sempDraft)
        val open = expanded ?: loaded.defaultExpanded()
        expanded = open
        update { loaded.toState(open, fetching.fetches, shown?.toSempDraft(), it) }
        open.forEach(fetching::fetchBody)
        // Opening a thread reads it; when the server refuses, the thread stays unread, which the list shows.
        if (loaded.unread && marksRead) viewModelScope.launch { mailWrite { mail.setRead(threadId, read = true) } }
    }

    private fun open(target: MailThreadTarget) {
        target.effect(detail)?.let(::emit)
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
            // The flag shows at once, so it is written also when the thread is closed right after.
            val result = withContext(NonCancellable) {
                val result = mailWrite { mail.setFlagged(threadId, flagged = !flagged) }
                if (result is MailWrite.Done) undo?.flagged(listOf(threadId), flagged = !flagged)
                result
            }
            ensureActive()
            when (result) {
                is MailWrite.Done -> update { it.copy(flagged = result.value) }
                is MailWrite.Failed -> update {
                    it.copy(flagged = flagged, actionFailed = true, actionRefusal = result.refusal)
                }
            }
        }
    }

    /** One at a time, because each of them is meant to end with the thread put away. */
    private fun putAway(action: MailThreadAction.PutAway) {
        if (state.value.acting) return
        update { it.copy(acting = true) }
        viewModelScope.launch {
            val write = when (action) {
                MailThreadAction.MarkUnread -> mailWrite { mail.setRead(threadId, read = false) }
                is MailThreadAction.Move -> mailWrite { mail.move(threadId, action.to) }
            }
            ensureActive()
            val failed = write as? MailWrite.Failed
            update { it.copy(acting = false, actionFailed = failed != null, actionRefusal = failed?.refusal) }
            if (failed != null) return@launch
            when (action) {
                MailThreadAction.MarkUnread -> undo?.read(listOf(threadId), read = false)
                is MailThreadAction.Move -> undo?.moved(listOf(threadId), action.to)
            }
            val restored = action == MailThreadAction.Move(MailThreadMove.RESTORE)
            if (restored) load(showWait = false) else leave()
        }
    }

    private fun addTask() {
        if (state.value.creatingTask) return
        update { it.copy(creatingTask = true) }
        viewModelScope.launch {
            val result = mailAttempt { mail.createTask(threadId) }
            ensureActive()
            update {
                it.copy(
                    creatingTask = false,
                    actionFailed = result !is RepositoryResult.Content,
                    actionRefusal = null,
                )
            }
            if (result is RepositoryResult.Content) load(showWait = false)
        }
    }
}

/** A failed first load is an error; a failed refresh leaves the thread that is shown as it was. */
private fun MailThreadState.failedLoad(kind: FailureKind?): MailThreadState =
    if (phase == MailThreadPhase.CONTENT) {
        copy(refreshing = false, actionFailed = true, actionRefusal = null)
    } else {
        copy(phase = MailThreadPhase.ERROR, failure = kind)
    }

/** What the app is asked to show for this target; a thread nobody can answer has no reply. */
private fun MailThreadTarget.effect(detail: MailThreadDetail?): MailThreadEffect? = when (this) {
    is MailThreadTarget.Reply -> detail?.replyEffect(mode)
    is MailThreadTarget.Task -> MailThreadEffect.OpenTask(taskId)
    is MailThreadTarget.File -> MailThreadEffect.OpenFile(fileItemId)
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
