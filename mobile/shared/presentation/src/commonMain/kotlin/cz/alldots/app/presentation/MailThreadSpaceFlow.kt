package cz.alldots.app.presentation

import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailSpaceTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt
import cz.alldots.app.domain.mailSpaceTaskName
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

/**
 * The link of a thread to a project of a space the person owns, and the task they make there. [link] reads the link
 * of the shown thread and [linked] runs with its new link once the server wrote it. [reread] reads the thread and the
 * owned spaces again, with `true` after the write of a link failed, which the server may have carried out all the same.
 * A failure is state of the sheet it was asked from, or of the thread when that sheet is closed.
 */
@Suppress("TooManyFunctions") // The one owner of the thread's link: each way it changes is a function.
internal class MailThreadSpaceFlow(
    private val host: FlowHost<MailThreadState, MailThreadEffect>,
    private val threadId: String,
    private val sharing: MailSpaceSharing,
    private val link: () -> MailSpaceProject?,
    private val linked: (MailSpaceProject?) -> Unit,
    private val reread: (linkUnsure: Boolean) -> Unit,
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
            is MailThreadSpaceAction.CreateTask -> createTask(action.name, action.day)
            MailThreadSpaceAction.CloseTaskForm -> change { it.copy(taskForm = null) }
        }
    }

    /** Reads the spaces the person owns again; a list that cannot be read keeps the one that is shown. */
    fun loadSpaces() = loadSpaces { }

    /** [loadSpaces], which reads the thread again when the person stopped owning the space it is linked to. */
    private fun followSpaces() {
        val linked = link()?.spaceId
        val owned = host.state.space.spaces.any { it.id == linked }
        loadSpaces { if (owned && host.state.space.spaces.none { it.id == linked }) reread(false) }
    }

    private fun loadSpaces(then: () -> Unit) {
        spacesJob?.cancel()
        spacesJob = host.scope.launch {
            val result = mailAttempt { sharing.ownedSpaces() }
            ensureActive()
            if (result is RepositoryResult.Content) {
                val owned = result.value.map { ShareSpace(it.id, it.name) }
                change { it.copy(spaces = owned) }
                then()
            }
        }
    }

    /**
     * Reads what the device keeps of the spaces again: the owned ones, the names of the link and the projects of an open
     * choice.
     */
    fun refresh() {
        followSpaces()
        link()?.let(::show)
        host.state.space.picker?.spaceId?.let(::readProjects)
    }

    /**
     * Shows [project] as the link of the thread and reads its names, keeping the shown ones until they are read. A form
     * of a task leaves with a link that cannot take the task, unless it is being made or says why it was not.
     */
    fun show(project: MailSpaceProject?) {
        namesJob?.cancel()
        val shown = project?.toRef()?.let { ref ->
            host.state.space.link?.takeIf { it.project == ref } ?: MailSpaceProjectView(ref)
        }
        change { it.linkedTo(shown) }
        if (shown == null) return
        namesJob = host.scope.launch {
            val named = shown.named(sharing)
            ensureActive()
            change { it.linkedTo(named) }
        }
    }

    /**
     * Ends everything that shows the space [spaceId], which the person lost. A read of the spaces on its way may still
     * answer with it, so it starts again.
     */
    fun drop(spaceId: String) {
        change {
            it.copy(
                spaces = it.spaces.filterNot { space -> space.id == spaceId },
                picker = it.picker?.let { picker -> if (picker.spaceId == spaceId) MailSpacePicker() else picker },
                madeTask = it.madeTask?.takeIf { made -> made.item.spaceId != spaceId },
            )
        }
        if (spacesJob?.isActive == true) followSpaces()
    }

    private fun openPicker() {
        val space = host.state.space
        if (space.spaces.isEmpty()) return
        followSpaces()
        change { it.copy(picker = MailSpacePicker()) }
        val start = space.link?.project?.spaceId?.takeIf { id -> space.spaces.any { it.id == id } }
            ?: space.spaces.singleOrNull()?.id
        start?.let(::chooseSpace)
    }

    private fun chooseSpace(spaceId: String) {
        val space = host.state.space
        if (space.picker == null || space.spaces.none { it.id == spaceId }) return
        change { it.copy(picker = MailSpacePicker(spaceId, projectsPhase = ChoicesPhase.LOADING)) }
        readProjects(spaceId)
    }

    /** Reads the open projects of [spaceId] into the open choice, which keeps the ones it has when that fails. */
    private fun readProjects(spaceId: String) {
        projectsJob?.cancel()
        projectsJob = host.scope.launch {
            val result = mailAttempt { sharing.projects(spaceId) }
            ensureActive()
            changePicker { picker ->
                when {
                    picker.spaceId != spaceId -> picker
                    result is RepositoryResult.Content ->
                        picker.copy(projects = result.value, projectsPhase = ChoicesPhase.READY)
                    picker.projectsPhase == ChoicesPhase.READY -> picker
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
                        failed(result.failure)
                    } else {
                        changePicker { it.copy(failure = result.failure) }
                    }
                    reread(true)
                }
            }
        }
    }

    private fun openTaskForm() {
        if (host.state.space.link?.usable != true) return
        change { it.copy(taskForm = MailSpaceTaskForm(mailSpaceTaskName(host.state.subject).orEmpty())) }
    }

    private fun createTask(text: String, day: String?) {
        // A form still open for an unavailable project shows why its task was refused, and keeps showing it.
        val project = link()?.takeIf { host.state.space.link?.usable == true }
        val name = mailSpaceTaskName(text)
        if (project == null || name == null || taskJob?.isActive == true) return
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
                    reread(false)
                }
                is MailSpaceWrite.Failed -> {
                    if (host.state.space.taskForm == null) {
                        failed(result.failure)
                    } else {
                        change { it.copy(taskForm = it.taskForm?.copy(failure = result.failure)) }
                    }
                    if (result.wasAnswered) reread(false)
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
    fun failed(failure: MailSpaceFailure) = host.update {
        it.copy(actionFailed = true, actionRefusal = null, space = it.space.copy(failure = failure))
    }

    private fun change(transform: (MailThreadSpaceState) -> MailThreadSpaceState) =
        host.update { it.copy(space = transform(it.space)) }

    private fun changePicker(transform: (MailSpacePicker) -> MailSpacePicker) =
        change { it.copy(picker = it.picker?.let(transform)) }
}

private fun MailThreadSpaceState.linkedTo(project: MailSpaceProjectView?): MailThreadSpaceState {
    val keepsForm = project?.usable == true || creatingTask || taskForm?.failure != null
    return copy(link = project, taskForm = taskForm.takeIf { keepsForm })
}

@OptIn(ExperimentalUuidApi::class)
private fun newKey(): String = Uuid.random().toString()
