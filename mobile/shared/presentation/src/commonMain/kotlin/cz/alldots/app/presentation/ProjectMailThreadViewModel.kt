package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SharedMailRef
import cz.alldots.app.domain.ProjectMailRepository
import cz.alldots.app.domain.ProjectMailThread
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt
import cz.alldots.app.domain.replySourceOf
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * One conversation of the mail of a shared project of the space [spaceId]. Nothing is marked read, moved, flagged or
 * synced: the member reads, saves an attachment, makes a task, takes the conversation out or answers from their own
 * account. It is read again on each of [changes]. A conversation the server does not have any more, taken out by the
 * person or by somebody else, and the loss of the space ([lost]) empty the state and close the screen.
 */
@Suppress("TooManyFunctions") // The one owner of the conversation: each way it changes is a function.
class ProjectMailThreadViewModel internal constructor(
    private val threadId: String,
    private val spaceId: String,
    private val mail: ProjectMailRepository,
    private val currentUserId: () -> String?,
    private val readOnly: () -> Boolean,
    private val showsHtml: Boolean = false,
    changes: Flow<Unit> = emptyFlow(),
    roles: Flow<Boolean> = emptyFlow(),
    lost: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<ProjectMailThreadState, ProjectMailThreadAction, ProjectMailThreadEffect>(
    ProjectMailThreadState(),
) {
    private var loadJob: Job? = null
    private var thread: ProjectMailThread? = null
    private var expanded: Set<String>? = null
    private val images = mutableMapOf<String, MailImagesFetch>()
    private val saves = mutableMapOf<String, MailAttachmentSave>()

    init {
        viewModelScope.launch { lost.collect { leave() } }
        viewModelScope.launch { roles.collect { show() } }
        reloadOnChanges(changes, reading = { loadJob }) { load(showWait = thread == null) }
        load(showWait = true)
    }

    @Suppress("CyclomaticComplexMethod") // One branch per action.
    override fun onAction(action: ProjectMailThreadAction) {
        if (isClosed) return
        when (action) {
            ProjectMailThreadAction.Retry -> load(showWait = true)
            ProjectMailThreadAction.Refresh -> load(showWait = thread == null)
            is ProjectMailThreadAction.ToggleMessage -> toggle(action.emailId)
            is ProjectMailThreadAction.ShowImages -> showImages(action.emailId)
            is ProjectMailThreadAction.Preview -> preview(action.emailId, action.attachmentId)
            is ProjectMailThreadAction.SaveAttachment -> save(action.emailId, action.attachmentId)
            is ProjectMailThreadAction.Open -> emit(ProjectMailThreadEffect.OpenFile(action.fileItemId, spaceId))
            ProjectMailThreadAction.AddTask -> addTask()
            is ProjectMailThreadAction.OpenTask -> emit(ProjectMailThreadEffect.OpenTask(action.taskId, spaceId))
            is ProjectMailThreadAction.Reply -> reply(action.mode)
            ProjectMailThreadAction.OpenOwn -> thread?.ownThreadId?.let {
                emit(ProjectMailThreadEffect.OpenOwnThread(it))
            }
            is ProjectMailThreadAction.TakeOut -> askTakeOut(action.projectId)
            ProjectMailThreadAction.ConfirmTakeOut -> takeOut()
            ProjectMailThreadAction.DismissTakeOut -> update { it.copy(question = null, takeOutFrom = emptyList()) }
            ProjectMailThreadAction.DismissFailure -> update { it.copy(actionFailed = false) }
        }
    }

    private fun load(showWait: Boolean) {
        loadJob?.cancel()
        update {
            if (showWait) ProjectMailThreadState() else it.copy(refreshing = true)
        }
        loadJob = viewModelScope.launch {
            val result = mailAttempt { mail.thread(threadId) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> {
                    thread = result.value
                    show()
                }
                is RepositoryResult.Failure -> failed(result.kind)
                null -> failed(null)
            }
        }
    }

    private fun failed(kind: FailureKind?) {
        when {
            kind == FailureKind.NOT_FOUND -> leave()
            thread != null -> update { it.copy(refreshing = false, actionFailed = true) }
            else -> update { ProjectMailThreadState(phase = ProjectMailThreadPhase.ERROR, failure = kind) }
        }
    }

    private fun leave() {
        loadJob?.cancel()
        thread = null
        images.clear()
        saves.clear()
        finish(ProjectMailThreadState(), ProjectMailThreadEffect.Close)
    }

    /** Lays what the screen asked for itself over the conversation that was read. */
    private fun show() {
        val shown = thread ?: return
        val open = expanded ?: shown.messages.lastOrNull()?.let { setOf(it.emailId) }.orEmpty()
        expanded = open
        val canEdit = !readOnly()
        val me = currentUserId()
        update { previous ->
            previous.copy(
                phase = ProjectMailThreadPhase.CONTENT,
                failure = null,
                refreshing = false,
                subject = shown.subject,
                projects = shown.projects.map { ProjectMailProject(it.id, it.name) },
                addedBy = shown.addedBy.map { it.displayName }.filter { it.isNotBlank() },
                messages = shown.messages.map { it.toItem(it.emailId in open, showsHtml, images[it.emailId], saves) },
                tasks = shown.tasks.map { it.toItem() },
                canEdit = canEdit,
                canRemove = canEdit && shown.canRemove,
                canReply = shown.messages.isNotEmpty(),
                hasOwn = shown.ownThreadId != null,
                question = previous.question?.takeIf { asked -> shown.projects.any { it.id == asked.projectId } }
                    ?.copy(others = shown.addedBy.any { it.userId != me }),
                sempTarget = shown.databaseId?.let { database ->
                    SempTarget(
                        kind = SempTargetKind.MAIL,
                        title = shown.subject,
                        meta = null,
                        itemId = shown.itemId,
                        databaseId = database,
                        mailThreadId = null,
                        runId = null,
                        spaceId = spaceId,
                    )
                },
            )
        }
    }

    private fun toggle(emailId: String) {
        val open = expanded.orEmpty()
        expanded = if (emailId in open) open - emailId else open + emailId
        show()
    }

    private fun showImages(emailId: String) {
        val message = thread?.messages?.firstOrNull { it.emailId == emailId }
        if (message == null || message.missing != null || images[emailId] == MailImagesFetch.Loading) return
        images[emailId] = MailImagesFetch.Loading
        show()
        viewModelScope.launch {
            val result = mailAttempt { mail.content(emailId, remoteImages = true) }
            ensureActive()
            images[emailId] = if (result is RepositoryResult.Content) {
                MailImagesFetch.Loaded(result.value.bodyHtml)
            } else {
                MailImagesFetch.Failed
            }
            show()
        }
    }

    private fun preview(emailId: String, attachmentId: String) {
        val attachment = attachment(emailId, attachmentId) ?: return
        viewModelScope.launch {
            val result = mailAttempt { mail.attachment(emailId, attachmentId) }
            ensureActive()
            if (result is RepositoryResult.Content) {
                emit(ProjectMailThreadEffect.Preview(attachment.filename, attachment.contentType, result.value))
            } else {
                update { it.copy(actionFailed = true) }
            }
        }
    }

    private fun save(emailId: String, attachmentId: String) {
        val skip = readOnly() || attachment(emailId, attachmentId) == null ||
            saves[attachmentId] == MailAttachmentSave.Saving
        if (skip) return
        saves[attachmentId] = MailAttachmentSave.Saving
        show()
        viewModelScope.launch {
            val result = mailAttempt { mail.saveAttachment(emailId, attachmentId) }
            ensureActive()
            saves[attachmentId] = if (result is RepositoryResult.Content) {
                MailAttachmentSave.Saved(result.value)
            } else {
                MailAttachmentSave.Failed((result as? RepositoryResult.Failure)?.kind, unavailable = null)
            }
            show()
        }
    }

    private fun attachment(emailId: String, attachmentId: String) = thread?.messages
        ?.firstOrNull { it.emailId == emailId }?.attachments?.firstOrNull { it.attachmentId == attachmentId }

    private fun addTask() {
        val shown = thread ?: return
        if (readOnly() || state.value.creatingTask) return
        update { it.copy(creatingTask = true, actionFailed = false) }
        viewModelScope.launch {
            val result = mailAttempt { mail.createTask(shown.threadId) }
            ensureActive()
            val failed = result !is RepositoryResult.Content
            update { it.copy(creatingTask = false, actionFailed = failed) }
            if (!failed) load(showWait = false)
        }
    }

    private fun reply(mode: MailReplyMode) {
        val shown = thread ?: return
        val source = replySourceOf(shown.messages) { it.own } ?: return
        val start = MailComposeStart.ProjectReply(SharedMailRef(spaceId, source.emailId), mode, shown.ownThreadId)
        emit(ProjectMailThreadEffect.Compose(start))
    }

    private fun askTakeOut(projectId: String?) {
        val shown = thread?.takeUnless { readOnly() || !it.canRemove || state.value.takingOut } ?: return
        val projects = state.value.projects
        val project = projects.firstOrNull { it.id == projectId } ?: projects.singleOrNull()
        if (project == null) {
            update { it.copy(takeOutFrom = projects, question = null) }
            return
        }
        val me = currentUserId()
        val question = ProjectMailTakeOut(project.id, project.name, shown.addedBy.any { it.userId != me })
        update { it.copy(takeOutFrom = emptyList(), question = question) }
    }

    private fun takeOut() {
        val shown = thread ?: return
        val question = state.value.question?.takeUnless { state.value.takingOut } ?: return
        update { it.copy(takingOut = true, question = null, actionFailed = false) }
        viewModelScope.launch {
            val result = mailAttempt { mail.takeOut(shown.threadId, question.projectId) }
            ensureActive()
            val failed = result !is RepositoryResult.Content
            update { it.copy(takingOut = false, actionFailed = failed) }
            if (failed) return@launch
            if (shown.projects.size == 1) leave() else load(showWait = false)
        }
    }
}
