package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailRefusal
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.domain.MailContentRepository
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftReaders
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailThreadDetail
import cz.alldots.app.domain.MailWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.isDraft
import cz.alldots.app.domain.mailAttempt
import cz.alldots.app.domain.mailWrite
import cz.alldots.app.domain.replySource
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
 *
 * A person who owns or edits a shared project can add the thread to several of them, each after a confirmation, and
 * make a task or copy an attachment into one it is linked to ([MailThreadSpaceFlow], [MailThreadFetchFlow]). The thread
 * and the shared projects the person may edit are read again after each of these that the server carried out or gave a
 * [cz.alldots.app.core.MailSpaceRefusal], and after every link that failed: a task and a copy name a shown link, which
 * the server refuses when the thread has it no longer, so until a read answers neither is sent ([throughLink]). A space
 * the person lost ([lostSpaces]) takes its own links, suggestion and question with it, and [changes] of what the device
 * keeps read the shared projects and the names of the links again. Each of [mailChanges] reads the thread itself again,
 * quietly.
 */
@Suppress("TooManyFunctions") // The one owner of the thread: each way it changes is a function.
@OptIn(FlowPreview::class)
class MailThreadViewModel internal constructor(
    private val threadId: String,
    private val mail: MailRepository,
    private val drafts: MailDraftRepository,
    content: MailContentRepository,
    sharing: MailSpaceSharing,
    lostSpaces: Flow<String> = emptyFlow(),
    changes: Flow<Unit> = emptyFlow(),
    private val undo: MailUndo? = null,
    showsHtml: Boolean = false,
    mailChanges: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<MailThreadState, MailThreadAction, MailThreadEffect>(MailThreadState()) {
    private var loadJob: Job? = null
    private var expanded: Set<String>? = null
    private var detail: MailThreadDetail? = null
    /** The screen was told to close, which it is told once. */
    private var left = false

    /** A write of the link failed and the thread was not read since, so the server may have another link. */
    private var linkUnsure = false

    /** What the person asked for while the link was unsure, for the next read of the thread to run ([throughLink]). */
    private var waiting = emptyList<Waiting>()

    private class Waiting(val project: MailSpaceProject, val forTask: Boolean, val run: () -> Unit)

    private val host =
        FlowHost<MailThreadState, MailThreadEffect>(viewModelScope, { state.value }, { update(it) }, { emit(it) })
    private val drafting = MailSempDraftFlow(
        host,
        threadId,
        drafts,
        MailDraftReaders(mail, drafts, sharing),
        { detail?.spaceProjects.orEmpty() },
    ) { load(showWait = false) }
    private val space = MailThreadSpaceFlow(
        host,
        threadId,
        sharing,
        thread = { detail },
        wrote = ::wrote,
        reread = { unsure ->
            linkUnsure = linkUnsure || unsure
            reread()
        },
    )
    private val fetching = MailThreadFetchFlow(
        host,
        content,
        sharing,
        showsHtml,
        { detail },
        { expanded.orEmpty() },
    ) { failure ->
        // The row of the copy leaves with the link the refusal is about, so the thread says why.
        failure?.let(space::failed)
        reread()
    }

    init {
        viewModelScope.launch { lostSpaces.collect(::dropSpace) }
        reloadOnChanges(changes, reload = space::refresh)
        reloadOnChanges(mailChanges.debounce(REMOTE_REFRESH_DELAY_MILLIS), reading = { loadJob }) {
            if (!left && state.value.phase == MailThreadPhase.CONTENT) onAction(MailThreadAction.Reload)
        }
        load(showWait = true)
    }

    @Suppress("CyclomaticComplexMethod") // One branch per action.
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
            is MailThreadAction.CopyAttachment -> {
                val project = action.project.toDomain()
                throughLink(
                    Waiting(project, forTask = false) {
                        fetching.copyAttachment(action.emailId, action.attachmentId, project)
                    },
                )
            }
            is MailThreadAction.Space -> handle(action.action)
            MailThreadAction.ToggleFlag -> toggleFlag()
            is MailThreadAction.PutAway -> putAway(action)
            is MailThreadAction.Drafting -> drafting.onAction(action)
            MailThreadAction.AddTask -> addTask()
            is MailThreadAction.Open -> open(action.target)
            MailThreadAction.DismissFailure -> update { it.withFailure(failed = false) }
        }
    }

    /** Reads the thread again after a write of its space, which said itself what failed: this read stays silent. */
    private fun reread() = load(showWait = false, silent = true)

    /**
     * Reads the thread, with [showWait] from an empty screen. A failure of a [silent] read, or of one nobody asked for
     * (without [marksRead]), leaves the shown thread without a notice, unless something was [waiting] for it.
     */
    private fun load(showWait: Boolean, marksRead: Boolean = true, silent: Boolean = false) {
        loadJob?.cancel()
        update {
            if (showWait) {
                MailThreadState(sentFrom = it.sentFrom, space = it.space.copy(failure = null))
            } else {
                it.copy(refreshing = true)
            }
        }
        space.loadSpaces()
        val asOf = drafting.changes
        loadJob = viewModelScope.launch {
            val result = mailAttempt { mail.thread(threadId) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> {
                    val sempDraft = result.value.messages.lastOrNull { it.isDraft() }
                        ?.let { drafting.read(it.emailId) }
                    ensureActive()
                    val seenIn = drafting.seenIn(drafting.upcoming(sempDraft), result.value.spaceProjects)
                    ensureActive()
                    show(result.value, sempDraft, asOf, seenIn, marksRead)
                    runWaiting()
                }
                is RepositoryResult.Failure -> loadFailed(result.kind, marksRead, silent)
                null -> loadFailed(null, marksRead, silent)
            }
        }
    }

    /** A failed read; nobody asked for one without [marksRead], and there a thread that is gone leaves the screen. */
    private fun loadFailed(kind: FailureKind?, marksRead: Boolean, silent: Boolean) {
        val shown = state.value.phase == MailThreadPhase.CONTENT
        val told = waiting.isNotEmpty() || (marksRead && !silent)
        waiting = emptyList()
        when {
            shown && !marksRead && kind == FailureKind.NOT_FOUND -> leave()
            shown && !told -> update { it.copy(refreshing = false) }
            else -> update { it.failedLoad(kind) }
        }
    }

    private fun leave() {
        if (left) return
        left = true
        emit(MailThreadEffect.Close)
    }

    private fun show(
        loaded: MailThreadDetail,
        sempDraft: MailDraft?,
        asOf: Int,
        seenIn: List<String>,
        marksRead: Boolean,
    ) {
        detail = loaded
        linkUnsure = false
        // The readers of a draft that is out of date by now are not those of the one shown.
        val readers = if (drafting.isCurrent(asOf)) seenIn else state.value.seenIn
        val shown = drafting.show(sempDraft, asOf)
        val open = expanded ?: loaded.defaultExpanded()
        expanded = open
        space.show(loaded.spaceProjects, awaitsTask = waiting.any { it.forTask })
        update { loaded.toState(open, fetching.fetches, shown?.toSempDraft(), it).copy(seenIn = readers) }
        open.forEach(fetching::fetchBody)
        // Opening a thread reads it; when the server refuses, the thread stays unread, which the list shows.
        if (loaded.unread && marksRead) viewModelScope.launch { mailWrite { mail.setRead(threadId, read = true) } }
    }

    /**
     * The server wrote a link to [project], or took it away: that is shown at once and read again with the thread,
     * which alone says what the other links are now.
     */
    private fun wrote(project: MailSpaceProject, linked: Boolean) {
        detail = detail?.let { shown ->
            val others = shown.spaceProjects - project
            shown.copy(spaceProjects = if (linked) others + project else others)
        }
        linkUnsure = false
        space.show(detail?.spaceProjects.orEmpty())
        fetching.linkChanged()
        reread()
    }

    /** Taking a link away or closing the form of a task takes back what still [waiting] was asked for through it. */
    private fun handle(action: MailThreadSpaceAction) {
        when (action) {
            is MailThreadSpaceAction.OpenTaskForm ->
                throughLink(Waiting(action.project.toDomain(), forTask = true) { space.handle(action) })
            is MailThreadSpaceAction.CreateTask -> createTask(action)
            is MailThreadSpaceAction.Unlink -> {
                waiting = waiting.filterNot { it.project == action.project.toDomain() }
                space.handle(action)
            }
            MailThreadSpaceAction.CloseTaskForm -> {
                waiting = waiting.filterNot { it.forTask }
                space.handle(action)
            }
            MailThreadSpaceAction.OpenPicker, MailThreadSpaceAction.RetryProjects, is MailThreadSpaceAction.Link,
            MailThreadSpaceAction.ConfirmLink, MailThreadSpaceAction.DismissLink, MailThreadSpaceAction.ClosePicker,
            -> space.handle(action)
        }
    }

    private fun createTask(action: MailThreadSpaceAction.CreateTask) {
        val project = state.value.space.taskForm?.project?.project?.toDomain() ?: return
        throughLink(Waiting(project, forTask = true) { space.handle(action) })
    }

    /**
     * Runs [asked], a task or a copy, which names a link that is shown, once the server is known to have that one:
     * not while a link is written, and after one that failed only when a read of the thread still answers that link
     * ([runWaiting]). Of what is asked for the task only the last one waits.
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

    /** Runs what waited for the read that just answered; what was asked through a link that is gone is refused. */
    private fun runWaiting() {
        val (due, gone) = waiting.partition { it.project in detail?.spaceProjects.orEmpty() }
        waiting = emptyList()
        due.forEach { it.run() }
        if (gone.isNotEmpty()) {
            val refusal = MailSpaceFailure(FailureKind.REJECTED, refusal = MailSpaceRefusal.LINK_CHANGED)
            if (gone.any { it.forTask }) space.refuseTask(refusal) else space.failed(refusal)
        }
    }

    /** Takes the lost space [spaceId] off the screen; a read on its way may still answer with its links. */
    private fun dropSpace(spaceId: String) {
        val had = detail?.spaceProjects.orEmpty().any { it.spaceId == spaceId }
        detail = detail?.let { shown ->
            shown.copy(
                spaceProjects = shown.spaceProjects.filterNot { it.spaceId == spaceId },
                suggestedProject = shown.suggestedProject?.takeIf { it.spaceId != spaceId },
            )
        }
        space.drop(spaceId)
        if (had) {
            space.show(detail?.spaceProjects.orEmpty())
            fetching.linkChanged()
        }
        val isFirst = state.value.phase != MailThreadPhase.CONTENT
        // The person did not ask for this read: what came to a thread they have open meanwhile stays unread.
        if (had || loadJob?.isActive == true) load(showWait = isFirst, marksRead = isFirst)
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
                    it.copy(flagged = flagged).withFailure(failed = true, result.refusal)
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
            update { it.copy(acting = false).withFailure(failed != null, failed?.refusal) }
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
                it.copy(creatingTask = false).withFailure(result !is RepositoryResult.Content)
            }
            if (result is RepositoryResult.Content) load(showWait = false)
        }
    }
}

/** Sets or clears the notice of the thread; the reason of an earlier write of its space leaves with it. */
private fun MailThreadState.withFailure(failed: Boolean, refusal: MailRefusal? = null): MailThreadState =
    copy(actionFailed = failed, actionRefusal = refusal, space = space.copy(failure = null))

/** A failed first load is an error; a failed refresh leaves the thread that is shown as it was, with a notice. */
private fun MailThreadState.failedLoad(kind: FailureKind?): MailThreadState =
    if (phase == MailThreadPhase.CONTENT) {
        copy(refreshing = false).withFailure(failed = true)
    } else {
        copy(phase = MailThreadPhase.ERROR, failure = kind)
    }

/** What the app is asked to show for this target; a thread nobody can answer has no reply. */
private fun MailThreadTarget.effect(detail: MailThreadDetail?): MailThreadEffect? = when (this) {
    is MailThreadTarget.Reply -> detail?.replyEffect(mode)
    is MailThreadTarget.Task -> MailThreadEffect.OpenTask(taskId)
    is MailThreadTarget.File -> MailThreadEffect.OpenFile(fileItemId)
    is MailThreadTarget.InSpace -> MailThreadEffect.OpenInSpace(item)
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
