package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.EditSempProjectAgent
import cz.alldots.app.domain.ListSempProjectRuns
import cz.alldots.app.domain.LoadSempProjectAgent
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDriftChoice
import cz.alldots.app.domain.SempDriftFinding
import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempGuidanceDocument
import cz.alldots.app.domain.SempGuidanceSave
import cz.alldots.app.domain.SempProjectTaskRepository
import cz.alldots.app.domain.SempSpaceAgentRepository
import cz.alldots.app.domain.SpaceAccess
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** What the page of a project's agent reads and writes; [space] only for the project of a space. */
internal class SempProjectAgentCases(
    val load: LoadSempProjectAgent,
    val edit: EditSempProjectAgent,
    val tasks: SempProjectTaskRepository,
    val runs: ListSempProjectRuns,
    val space: SempSpaceAgentRepository?,
)

/**
 * The agent of one project: its instructions (saved as the person leaves a part, against the version they were read
 * at), what Semp does that the instructions do not agree with, the tools it may use, its automatic tasks and its
 * latest runs. A switch is shown at once and put back when the server refuses it.
 *
 * In a shared space ([access]) the page follows the member's role: a viewer only reads, an owner and an editor edit
 * the instructions and the automatic tasks, and the tools, the tool servers and the databases are the owner's. The role
 * is read before anything else, and what is the owner's is requested only for the owner. When the server refuses such a
 * request, the owner's sections leave the page and the role is read from the server; they return when it says so.
 */
class SempProjectAgentViewModel internal constructor(
    private val projectId: String,
    private val cases: SempProjectAgentCases,
    private val access: SpaceAccess? = null,
) : ScreenViewModel<SempProjectAgentState, SempProjectAgentAction, SempProjectAgentEffect>(
    SempProjectAgentState().allowedBy(access),
) {
    private var loadJob: Job? = null
    private var saveJob: Job? = null
    private var document: SempGuidanceDocument? = null
    private var unsaved: SempGuidance? = null
    private var finding: SempDriftFinding? = null

    /** The owner's sections were asked for since the person last became the owner. */
    private var managedAsked = false

    private val host = FlowHost(viewModelScope, { state.value }, ::update, ::emit)
    private val writes = WriteCount()
    private val tasks = SempAgentTasksFlow(projectId, cases.tasks, host, writes) { mayEdit }
    private val tools = SempAgentToolsFlow(projectId, cases, host, writes) { mayManage }

    private val mayEdit get() = access == null || !access.readOnly.value
    private val mayManage get() = access == null || access.owner.value

    override val lifelong: (SempProjectAgentState) -> SempProjectAgentState
        get() = { it.allowedBy(access) }

    init {
        followRole(access, ::roleChanged)
        load()
    }

    override fun onAction(action: SempProjectAgentAction) {
        if (isClosed) return
        when (action) {
            SempProjectAgentAction.Retry -> load()
            is SempProjectAgentAction.SaveSection -> save(action.section, action.text)
            is SempProjectAgentAction.Edit -> if (state.value.canEdit) edit(action)
            SempProjectAgentAction.CloseTaskForm -> tasks.close()
            is SempProjectAgentAction.Manage -> if (state.value.canManage) tools.onAction(action)
            is SempProjectAgentAction.OpenTask ->
                state.value.tasks.firstOrNull { it.id == action.taskId }?.threadId
                    ?.let { emit(SempProjectAgentEffect.OpenThread(it)) }
            is SempProjectAgentAction.OpenRun ->
                state.value.runs.firstOrNull { it.id == action.rowId }
                    ?.let { emit(SempProjectAgentEffect.OpenRun(it.runId, it.messageId)) }
            SempProjectAgentAction.DismissFailure -> update { it.copy(changeFailed = false) }
        }
    }

    private fun edit(action: SempProjectAgentAction.Edit) {
        when (action) {
            is SempProjectAgentAction.SaveSection -> save(action.section, action.text)
            SempProjectAgentAction.RetrySave -> startSaving()
            is SempProjectAgentAction.ResolveDrift -> resolve(action.answer)
            is SempProjectAgentAction.SetTask -> tasks.setEnabled(action.taskId, action.enabled)
            is SempProjectAgentAction.RunTask -> tasks.run(action.taskId)
            is SempProjectAgentAction.OpenTaskForm -> tasks.open(action.taskId)
            is SempProjectAgentAction.SaveTaskForm -> tasks.save(action.name, action.task, action.rule)
        }
    }

    private fun load() {
        loadJob?.cancel()
        update { SempProjectAgentState() }
        loadJob = viewModelScope.launch {
            access?.refresh()
            val before = document
            val guidance = guarded { cases.load.guidance(projectId) }
            val name = guarded { cases.load.projectName(projectId) }
            val runs = guarded { cases.runs(projectId) }
            managedAsked = mayManage
            val (drift, listed, managed) = writes.settled {
                Triple(
                    guarded { cases.load.drift(projectId) },
                    guarded { cases.tasks.tasks(projectId) },
                    if (managedAsked) tools.read() else null,
                )
            }
            if (guidance !is RepositoryResult.Content) {
                val kind = (guidance as? RepositoryResult.Failure)?.kind
                update { it.copy(phase = SempAgentPhase.ERROR, failure = kind) }
                return@launch
            }
            // Instructions that were not saved are saved against the version they were written over, and a version that
            // was saved while the page loaded is newer than the one read.
            val shown = document?.takeIf { unsaved != null || it !== before } ?: guidance.value
            document = shown
            finding = (drift as? RepositoryResult.Content)?.value?.findings?.firstOrNull()
            val optional = listOf(drift, listed, runs)
            update {
                it.copy(
                    phase = SempAgentPhase.READY,
                    projectName = (name as? RepositoryResult.Content)?.value,
                    sections = (unsaved ?: shown.guidance).toSections(),
                    saveState = when {
                        unsaved == null -> SempSaveState.IDLE
                        saveJob?.isActive == true -> SempSaveState.SAVING
                        else -> SempSaveState.FAILED
                    },
                    finding = finding?.toFinding(),
                    tasks = tasks.rows((listed as? RepositoryResult.Content)?.value.orEmpty()),
                    runs = (runs as? RepositoryResult.Content)?.value.orEmpty().map { run -> run.toRow() },
                    partialFailure = optional.any { result -> result !is RepositoryResult.Content },
                )
            }
            managed?.let(::showManaged)
            // The role may have changed while the parts were read.
            roleChanged()
        }
    }

    /** What the owner manages; a part refused because the person stopped being the owner is no failure of the page. */
    private fun showManaged(managed: SempManagedParts) {
        if (!mayManage) return
        update {
            it.copy(
                servers = managed.servers,
                databases = managed.databases,
                partialFailure = it.partialFailure || managed.failed,
            )
        }
    }

    /** Withdraws what the member may not do any more, and reads what they became the owner of. */
    private fun roleChanged() {
        update { it }
        if (!mayManage) managedAsked = false
        if (!mayManage || managedAsked || state.value.phase != SempAgentPhase.READY) return
        managedAsked = true
        viewModelScope.launch {
            showManaged(writes.settled(tools::read))
        }
    }

    /** Saves a part. One left by a member who may only read by now is not sent; it stays on the page as not saved. */
    private fun save(section: SempSection, text: String) {
        val base = unsaved ?: document?.guidance ?: return
        val changed = base.with(section, text)
        if (changed == base) return
        unsaved = changed
        if (mayEdit) startSaving() else saveFailed()
    }

    private fun saveFailed() {
        update { it.copy(saveState = SempSaveState.FAILED, sections = unsaved?.toSections() ?: it.sections) }
    }

    private fun startSaving() {
        if (unsaved == null || saveJob?.isActive == true) return
        update { it.copy(saveState = SempSaveState.SAVING) }
        saveJob = viewModelScope.launch {
            var pending = unsaved
            while (pending != null) {
                val sending: SempGuidance = pending
                val result = guarded { cases.edit.saveGuidance(projectId, sending, document?.updatedAt) }
                currentCoroutineContext().ensureActive()
                pending = if (settle(sending, result)) unsaved else null
            }
        }
    }

    /** Takes the answer of a save; `false` when saving has to stop. */
    private fun settle(sent: SempGuidance, result: RepositoryResult<SempGuidanceSave>?): Boolean {
        val content = (result as? RepositoryResult.Content)?.value
        when (content) {
            is SempGuidanceSave.Saved -> {
                document = content.document
                if (unsaved == sent) unsaved = null
                update {
                    if (unsaved == null) {
                        it.copy(saveState = SempSaveState.SAVED, sections = content.document.guidance.toSections())
                    } else {
                        it.copy(saveState = SempSaveState.SAVING)
                    }
                }
            }
            is SempGuidanceSave.Conflict -> {
                document = content.current
                unsaved = null
                update { it.copy(saveState = SempSaveState.CONFLICT, sections = content.current.guidance.toSections()) }
            }
            null -> saveFailed()
        }
        return content is SempGuidanceSave.Saved && unsaved != null
    }

    /**
     * Answers the finding. While instructions wait to be saved it is not answered, because an answer that adds its line
     * gives them a new version, which the waiting text was not written over.
     */
    private fun resolve(answer: SempDriftAnswer) {
        val current = finding?.takeIf { unsaved == null } ?: return
        val choice = when (answer) {
            SempDriftAnswer.ALLOW -> SempDriftChoice.ALLOW
            SempDriftAnswer.FORBID -> SempDriftChoice.FORBID
            SempDriftAnswer.DISMISS -> SempDriftChoice.DISMISS
        }
        update { it.copy(saveState = SempSaveState.SAVING) }
        viewModelScope.launch {
            val result = guarded { cases.edit.resolveDrift(projectId, current, choice, document?.updatedAt) }
            currentCoroutineContext().ensureActive()
            val content = (result as? RepositoryResult.Content)?.value
            if (content is SempGuidanceSave.Saved) finding = null
            writes.add()
            update { it.copy(finding = finding?.toFinding(), changeFailed = it.changeFailed || content == null) }
            // A part typed meanwhile is being saved against the version it was written over.
            if (unsaved == null) resolved(content)
        }
    }

    private fun resolved(content: SempGuidanceSave?) {
        document = content?.document() ?: document
        update {
            it.copy(
                saveState = when (content) {
                    is SempGuidanceSave.Saved -> SempSaveState.SAVED
                    is SempGuidanceSave.Conflict -> SempSaveState.CONFLICT
                    null -> SempSaveState.IDLE
                },
                sections = document?.guidance?.toSections() ?: it.sections,
            )
        }
    }
}

private fun SempGuidanceSave.document(): SempGuidanceDocument = when (this) {
    is SempGuidanceSave.Saved -> document
    is SempGuidanceSave.Conflict -> current
}
