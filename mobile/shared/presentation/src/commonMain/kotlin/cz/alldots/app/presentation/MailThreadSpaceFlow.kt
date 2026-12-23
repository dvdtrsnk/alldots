package cz.alldots.app.presentation

import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailSpaceTask
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

/** The longest name the server takes for a task made from a thread. */
private const val TASK_NAME_MAX_LENGTH = 500

/**
 * The link of a thread to a project of a space the person owns, and the task they make there. [link] reads the link
 * of the shown thread, [linked] runs with its new link once the server wrote it, and [reread] reads the thread and the
 * owned spaces again. A failure is state of the sheet it was asked from, or of the thread when that sheet is closed.
 */
@Suppress("TooManyFunctions") // The one owner of the thread's link: each way it changes is a function.
internal class MailThreadSpaceFlow(
    private val host: FlowHost<MailThreadState, MailThreadEffect>,
    private val threadId: String,
    private val sharing: MailSpaceSharing,
    private val link: () -> MailSpaceProject?,
    private val linked: (MailSpaceProject?) -> Unit,
    private val reread: () -> Unit,
) {
    private var spacesJob: Job? = null
    private var namesJob: Job? = null
    private var projectsJob: Job? = null
    private var linkJob: Job? = null
    private var taskJob: Job? = null

    /** The task that was sent last without a success, with the key a repetition of it carries again. */
    private var submission: Submission? = null

    private data class Submission(val project: MailSpaceProject, val name: String, val day: String?, val key: String)

    fun handle(action: MailThreadSpaceAction) {
        when (action) {
            MailThreadSpaceAction.OpenPicker -> openPicker()
            is MailThreadSpaceAction.ChooseSpace -> chooseSpace(action.spaceId)
            is MailThreadSpaceAction.Link -> link(action.projectId)
            MailThreadSpaceAction.ClosePicker -> change { it.copy(picker = null) }
            MailThreadSpaceAction.Unlink -> unlink()
            MailThreadSpaceAction.OpenTaskForm -> openTaskForm()
            is MailThreadSpaceAction.CreateTask -> createTask(action.name.trim(), action.day)
            MailThreadSpaceAction.CloseTaskForm -> change { it.copy(taskForm = null) }
        }
    }

    /** Reads the spaces the person owns again; a list that cannot be read keeps the one that is shown. */
    fun loadSpaces() {
        spacesJob?.cancel()
        spacesJob = host.scope.launch {
            val result = mailAttempt { sharing.ownedSpaces() }
            ensureActive()
            if (result is RepositoryResult.Content) {
                val owned = result.value.map { ShareSpace(it.id, it.name) }
                change { it.copy(spaces = owned) }
            }
        }
    }

    /** Shows [project] as the link of the thread and reads its names, keeping the shown ones until they are read. */
    fun show(project: MailSpaceProject?) {
        namesJob?.cancel()
        val shown = project?.toRef()?.let { ref ->
            host.state.space.link?.takeIf { it.project == ref } ?: MailSpaceProjectView(ref)
        }
        change { it.copy(link = shown, taskForm = it.taskForm.takeIf { shown != null }) }
        if (shown == null) return
        namesJob = host.scope.launch {
            val named = shown.named(sharing)
            ensureActive()
            change { it.copy(link = named) }
        }
    }

    /** Ends everything that shows the space [spaceId], which the person lost. */
    fun drop(spaceId: String) {
        change {
            it.copy(
                spaces = it.spaces.filterNot { space -> space.id == spaceId },
                picker = it.picker?.let { picker -> if (picker.spaceId == spaceId) MailSpacePicker() else picker },
                madeTask = it.madeTask?.takeIf { made -> made.item.spaceId != spaceId },
            )
        }
    }

    private fun openPicker() {
        val space = host.state.space
        if (space.spaces.isEmpty()) return
        loadSpaces()
        change { it.copy(picker = MailSpacePicker()) }
        val start = space.link?.project?.spaceId?.takeIf { id -> space.spaces.any { it.id == id } }
            ?: space.spaces.singleOrNull()?.id
        start?.let(::chooseSpace)
    }

    private fun chooseSpace(spaceId: String) {
        val space = host.state.space
        if (space.picker == null || space.spaces.none { it.id == spaceId }) return
        projectsJob?.cancel()
        change { it.copy(picker = MailSpacePicker(spaceId, projectsPhase = ChoicesPhase.LOADING)) }
        projectsJob = host.scope.launch {
            val result = mailAttempt { sharing.projects(spaceId) }
            ensureActive()
            changePicker { picker ->
                when {
                    picker.spaceId != spaceId -> picker
                    result is RepositoryResult.Content ->
                        picker.copy(projects = result.value, projectsPhase = ChoicesPhase.READY)
                    else -> picker.copy(projectsPhase = ChoicesPhase.ERROR)
                }
            }
        }
    }

    private fun link(projectId: String) {
        val picker = host.state.space.picker
        val spaceId = picker?.spaceId
        if (spaceId == null || picker.projects.none { it.id == projectId }) return
        val project = MailSpaceProject(spaceId, projectId)
        changePicker { it.copy(failure = null) }
        write({ sharing.link(threadId, project) }) { linked(project) }
    }

    private fun unlink() {
        if (link() != null) write({ sharing.unlink(threadId) }) { linked(null) }
    }

    /** Runs a write of the link, one at a time, and [done] when it went through. */
    private fun write(
        call: suspend () -> RepositoryResult<MailSpaceOutcome<Unit>>,
        done: () -> Unit,
    ) {
        if (linkJob?.isActive == true) return
        change { it.copy(writingLink = true) }
        linkJob = host.scope.launch {
            val result = mailSpaceWrite(call)
            ensureActive()
            change { it.copy(writingLink = false) }
            when (result) {
                is MailSpaceWrite.Done -> {
                    change { it.copy(picker = null) }
                    done()
                }
                is MailSpaceWrite.Failed -> {
                    if (host.state.space.picker == null) {
                        failed()
                    } else {
                        changePicker { it.copy(failure = result.failure) }
                    }
                    if (result.wasAnswered) reread()
                }
            }
        }
    }

    private fun openTaskForm() {
        if (link() == null) return
        change { it.copy(taskForm = MailSpaceTaskForm(host.state.subject.trim().take(TASK_NAME_MAX_LENGTH))) }
    }

    private fun createTask(name: String, day: String?) {
        val project = link()
        if (project == null || name.isEmpty() || taskJob?.isActive == true) return
        val sent = submission?.takeIf { it.project == project && it.name == name && it.day == day }
            ?: Submission(project, name, day, newKey())
        submission = sent
        change { it.copy(creatingTask = true, taskForm = it.taskForm?.copy(failure = null)) }
        taskJob = host.scope.launch {
            val result = mailSpaceWrite { sharing.createTask(threadId, project, MailSpaceTask(name, day, sent.key)) }
            ensureActive()
            change { it.copy(creatingTask = false) }
            when (result) {
                is MailSpaceWrite.Done -> {
                    submission = null
                    made(name, result.value)
                    reread()
                }
                is MailSpaceWrite.Failed -> {
                    if (host.state.space.taskForm == null) {
                        failed()
                    } else {
                        change { it.copy(taskForm = it.taskForm?.copy(failure = result.failure)) }
                    }
                    if (result.wasAnswered) reread()
                }
            }
        }
    }

    private fun made(name: String, task: MailSpaceItemRef) {
        change { space ->
            val item = MailSpaceItem(MailSpaceItemKind.TASK, task.spaceId, task.itemId)
            val spaceName = space.spaces.firstOrNull { it.id == task.spaceId }?.name ?: space.link?.spaceName
            space.copy(taskForm = null, madeTask = MailSpaceMadeTask(item, name, spaceName))
        }
    }

    /** A write whose sheet is closed, or that has none, failed. */
    private fun failed() = host.update { it.copy(actionFailed = true, actionRefusal = null) }

    private fun change(transform: (MailThreadSpaceState) -> MailThreadSpaceState) =
        host.update { it.copy(space = transform(it.space)) }

    private fun changePicker(transform: (MailSpacePicker) -> MailSpacePicker) =
        change { it.copy(picker = it.picker?.let(transform)) }
}

@OptIn(ExperimentalUuidApi::class)
private fun newKey(): String = Uuid.random().toString()
