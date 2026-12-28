package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailSpaceTask
import cz.alldots.app.domain.MailThreadDetail
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.mailAttempt
import cz.alldots.app.domain.mailSpaceTaskName
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

/**
 * The links of a thread to shared projects, and the task the person makes there. [thread] reads the shown thread;
 * [wrote] runs once the server wrote a link or took one away, and the thread is read again. [reread] reads the thread
 * again, with `true` after the write of a link failed, which the server may have carried out all the same. A failure
 * is state of the sheet it was asked from, or of the thread when that is closed.
 */
@Suppress("TooManyFunctions") // The one owner of the thread's links: each way they change is a function.
internal class MailThreadSpaceFlow(
    private val host: FlowHost<MailThreadState, MailThreadEffect>,
    private val threadId: String,
    private val sharing: MailSpaceSharing,
    private val thread: () -> MailThreadDetail?,
    private val wrote: (MailSpaceProject, linked: Boolean) -> Unit,
    private val reread: (linkUnsure: Boolean) -> Unit,
) {
    private var writableJob: Job? = null
    private var namesJob: Job? = null
    private var suggestionJob: Job? = null
    private var projectsJob: Job? = null
    private var previewJob: Job? = null
    private var linkJob: Job? = null
    private var taskJob: Job? = null

    /** The shared projects the person may edit, as last read. */
    private var writable: List<SharedProject> = emptyList()

    private fun links(): List<MailSpaceProject> = thread()?.spaceProjects.orEmpty()

    /** The task that was sent last without a success, with the key a repetition of it carries again. */
    private var submission: Submission? = null

    private data class Submission(val project: MailSpaceProject, val name: String, val day: String?, val key: String)

    fun handle(action: MailThreadSpaceAction) {
        when (action) {
            MailThreadSpaceAction.OpenPicker -> openPicker()
            MailThreadSpaceAction.RetryProjects -> retryProjects()
            is MailThreadSpaceAction.Link -> ask(MailSpaceProject(action.spaceId, action.projectId))
            MailThreadSpaceAction.ConfirmLink -> confirm()
            MailThreadSpaceAction.DismissLink -> dismiss()
            MailThreadSpaceAction.ClosePicker -> change { it.copy(picker = null) }
            is MailThreadSpaceAction.Unlink -> unlink(action.project.toDomain())
            is MailThreadSpaceAction.OpenTaskForm -> openTaskForm(action.project)
            // The right to edit can be lost with the form open: it keeps what was typed and says why nothing is sent.
            is MailThreadSpaceAction.CreateTask ->
                if (host.state.space.canLink) {
                    createTask(action.name, action.day)
                } else {
                    refuseTask(MailSpaceFailure(FailureKind.REJECTED))
                }
            MailThreadSpaceAction.CloseTaskForm -> change { it.copy(taskForm = null) }
        }
    }

    /** Reads the shared projects again; a list that cannot be read keeps what is shown. */
    fun loadSpaces() = loadWritable { }

    /** [loadSpaces], which reads the thread again when the person may no longer edit a project it is linked to. */
    private fun followSpaces() {
        val before = links().filter { writes(it.spaceId) }
        loadWritable { if (before.any { !writes(it.spaceId) }) reread(false) }
    }

    private fun writes(spaceId: String) = writable.any { it.space.id == spaceId }

    private fun loadWritable(then: () -> Unit) {
        writableJob?.cancel()
        writableJob = host.scope.launch {
            val result = mailAttempt { sharing.writable() }
            ensureActive()
            if (result is RepositoryResult.Content) {
                writable = result.value
                change { it.copy(canLink = writable.isNotEmpty()) }
                suggest()
                then()
            }
        }
    }

    /**
     * Reads what the device keeps of the spaces again: the shared projects, the names of the links and the projects of
     * an open choice.
     */
    fun refresh() {
        followSpaces()
        show(links())
        if (host.state.space.picker != null) readProjects()
    }

    /**
     * Shows [linkedTo] as the links of the thread and reads their names, keeping the shown ones until they are read. A
     * form of a task leaves with a link that cannot take the task, unless it is being made, says why it was not, or
     * [awaitsTask]: a task waits for this read and its form is where a refusal is said.
     */
    fun show(linkedTo: List<MailSpaceProject>, awaitsTask: Boolean = false) {
        namesJob?.cancel()
        val shown = linkedTo.map { project ->
            val ref = project.toRef()
            host.state.space.links.firstOrNull { it.project == ref } ?: MailSpaceProjectView(ref)
        }
        change { it.linkedTo(shown, awaitsTask) }
        suggest()
        if (shown.isEmpty()) return
        namesJob = host.scope.launch {
            shown.forEach { view ->
                val named = view.named(sharing)
                ensureActive()
                change { state ->
                    val links = state.links.map { if (it.project == named.project) named else it }
                    state.linkedTo(links, awaitsTask)
                }
            }
        }
    }

    /**
     * Offers the suggestion of the server while the person can link it: it is among their projects and not linked. One
     * that cannot be named is left out.
     */
    private fun suggest() {
        suggestionJob?.cancel()
        val project = thread()?.suggestedProject?.takeIf { writes(it.spaceId) && it !in links() }
        change { it.copy(suggested = it.suggested?.takeIf { shown -> shown.project == project?.toRef() }) }
        if (project == null) return
        suggestionJob = host.scope.launch {
            val offered = mailAttempt { sharing.projects() }
            ensureActive()
            val listed = (offered as? RepositoryResult.Content)?.value
                ?.any { it.id == project.projectId && it.spaceId == project.spaceId } == true
            val named = if (listed) MailSpaceProjectView(project.toRef()).named(sharing) else null
            ensureActive()
            change { it.copy(suggested = named?.takeIf { view -> view.phase == MailSpaceProjectPhase.READY }) }
        }
    }

    /**
     * Ends everything that shows the space [spaceId], which the person lost. A read of the shared projects on its way
     * may still answer with it, so it starts again.
     */
    fun drop(spaceId: String) {
        writable = writable.filterNot { it.space.id == spaceId }
        if (host.state.space.question?.project?.project?.spaceId == spaceId) previewJob?.cancel()
        change {
            it.copy(
                canLink = writable.isNotEmpty(),
                suggested = it.suggested?.takeIf { view -> view.project.spaceId != spaceId },
                question = it.question?.takeIf { asked -> asked.project.project.spaceId != spaceId },
                picker = it.picker?.let { picker ->
                    picker.copy(projects = picker.projects.filterNot { project -> project.spaceId == spaceId })
                },
                madeTask = it.madeTask?.takeIf { made -> made.item.spaceId != spaceId },
            )
        }
        suggest()
        if (projectsJob?.isActive == true && host.state.space.picker != null) readProjects()
        if (writableJob?.isActive == true) followSpaces()
    }

    private fun openPicker() {
        if (!host.state.space.canLink) return
        followSpaces()
        change { it.copy(picker = MailSpacePicker(projectsPhase = ChoicesPhase.LOADING)) }
        readProjects()
    }

    private fun retryProjects() {
        if (host.state.space.picker?.projectsPhase != ChoicesPhase.ERROR) return
        changePicker { it.copy(projectsPhase = ChoicesPhase.LOADING) }
        readProjects()
    }

    /** Reads the open projects into the open choice, which keeps the ones it has when that fails. */
    private fun readProjects() {
        projectsJob?.cancel()
        projectsJob = host.scope.launch {
            val result = mailAttempt { sharing.projects() }
            ensureActive()
            changePicker { picker ->
                when {
                    result is RepositoryResult.Content ->
                        picker.copy(projects = result.value, projectsPhase = ChoicesPhase.READY)
                    picker.projectsPhase == ChoicesPhase.READY -> picker
                    else -> picker.copy(projectsPhase = ChoicesPhase.ERROR)
                }
            }
        }
    }

    /**
     * Asks about a project of the open choice, or the suggested one, and reads what its members would see. A project
     * already linked is not asked about.
     */
    private fun ask(project: MailSpaceProject) {
        val space = host.state.space
        if (project in links() || !space.canLink) return
        val view = space.suggested?.takeIf { it.project == project.toRef() } ?: space.picker?.projects
            ?.firstOrNull { it.id == project.projectId && it.spaceId == project.spaceId }
            ?.let { listed ->
                MailSpaceProjectView(
                    project.toRef(),
                    MailSpaceProjectPhase.READY,
                    listed.title,
                    writable.firstOrNull { it.space.id == project.spaceId }?.name,
                )
            }
            ?: return
        previewJob?.cancel()
        change { it.copy(picker = null, question = MailShareQuestion(view)) }
        previewJob = host.scope.launch {
            val result = mailAttempt { sharing.preview(threadId, project) }
            ensureActive()
            if (result is RepositoryResult.Content) {
                change { it.copy(question = it.question?.copy(preview = result.value)) }
            }
        }
    }

    private fun confirm() {
        val project = host.state.space.question?.project?.project?.toDomain()
        if (project == null || linkJob?.isActive == true) return
        dismiss()
        write({ sharing.link(threadId, project) }) { wrote(project, true) }
    }

    private fun dismiss() {
        previewJob?.cancel()
        change { it.copy(question = null) }
    }

    private fun unlink(project: MailSpaceProject) {
        if (project in links()) write({ sharing.unlink(threadId, project) }) { wrote(project, false) }
    }

    /** Runs a write of a link, one at a time, and [done] when it went through. */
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
                is MailSpaceWrite.Done -> done()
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

    private fun usable(project: MailSpaceProjectRef) =
        host.state.space.links.firstOrNull { it.project == project && it.usable }

    private fun openTaskForm(project: MailSpaceProjectRef) {
        val link = host.state.space.targets.firstOrNull { it.project == project } ?: return
        change { it.copy(taskForm = MailSpaceTaskForm(link, mailSpaceTaskName(host.state.subject).orEmpty())) }
    }

    private fun createTask(text: String, day: String?) {
        // A form still open for an unavailable project shows why its task was refused, and keeps showing it.
        val form = host.state.space.taskForm ?: return
        val project = usable(form.project.project)?.project?.toDomain()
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
                    made(name, project, result.value)
                    reread(false)
                }
                is MailSpaceWrite.Failed -> {
                    refuseTask(result.failure)
                    if (result.wasAnswered) reread(false)
                }
            }
        }
    }

    /** Says in the open form why the task was not made, or on the thread without one. */
    fun refuseTask(failure: MailSpaceFailure) {
        if (host.state.space.taskForm == null) {
            failed(failure)
        } else {
            change { it.copy(taskForm = it.taskForm?.copy(failure = failure)) }
        }
    }

    private fun made(name: String, project: MailSpaceProject, task: MailSpaceItemRef) {
        change { space ->
            val item = MailSpaceItem(MailSpaceItemKind.TASK, task.spaceId, task.itemId)
            val spaceName = writable.firstOrNull { it.space.id == task.spaceId }?.name
                ?: space.links.firstOrNull { it.project == project.toRef() }?.spaceName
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

private fun MailThreadSpaceState.linkedTo(
    projects: List<MailSpaceProjectView>,
    awaitsTask: Boolean,
): MailThreadSpaceState {
    val form = taskForm?.let { form ->
        val link = projects.firstOrNull { it.project == form.project.project }
        val keeps = link?.usable == true || creatingTask || form.failure != null || awaitsTask
        form.copy(project = link ?: form.project).takeIf { keeps }
    }
    return copy(links = projects, taskForm = form)
}

@OptIn(ExperimentalUuidApi::class)
private fun newKey(): String = Uuid.random().toString()
