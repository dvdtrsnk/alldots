package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.EditSempProjectAgent
import cz.alldots.app.domain.ListSempProjectRuns
import cz.alldots.app.domain.LoadSempProjectAgent
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDriftChoice
import cz.alldots.app.domain.SempDriftFinding
import cz.alldots.app.domain.SempGuidance
import cz.alldots.app.domain.SempGuidanceSave
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** What the page of a project's agent reads and writes. */
internal class SempProjectAgentCases(
    val load: LoadSempProjectAgent,
    val edit: EditSempProjectAgent,
    val runs: ListSempProjectRuns,
)

/**
 * The agent of one project: its instructions (saved as the person leaves a part, against the version they were read
 * at; a text that could not be saved is kept and shown), what Semp does that the instructions do not agree with, the
 * tools it may use, its automatic tasks and its latest runs. A switch is shown at once and put back when the server
 * refuses it.
 */
class SempProjectAgentViewModel internal constructor(
    private val projectId: String,
    private val cases: SempProjectAgentCases,
) : ScreenViewModel<SempProjectAgentState, SempProjectAgentAction, SempProjectAgentEffect>(SempProjectAgentState()) {
    private var loadJob: Job? = null
    private var saveJob: Job? = null
    private val instructions = SempInstructions()
    private var finding: SempDriftFinding? = null
    private var resolving = false

    init {
        load()
    }

    override fun onAction(action: SempProjectAgentAction) {
        if (isClosed) return
        when (action) {
            SempProjectAgentAction.Retry -> load()
            is SempProjectAgentAction.SaveSection -> save(action.section, action.text)
            SempProjectAgentAction.RetrySave -> startSaving()
            is SempProjectAgentAction.ResolveDrift -> resolve(action.answer)
            is SempProjectAgentAction.SetTool -> setTool(action.registrationId, action.granted)
            is SempProjectAgentAction.SetTask -> setTask(action.taskId, action.enabled)
            is SempProjectAgentAction.OpenTask ->
                state.value.tasks.firstOrNull { it.id == action.taskId }?.threadId
                    ?.let { emit(SempProjectAgentEffect.OpenThread(it)) }
            is SempProjectAgentAction.OpenRun ->
                state.value.runs.firstOrNull { it.id == action.rowId }
                    ?.let { emit(SempProjectAgentEffect.OpenRun(it.runId, it.messageId)) }
            SempProjectAgentAction.DismissFailure -> update { it.copy(changeFailed = false) }
        }
    }

    private fun load() {
        loadJob?.cancel()
        update { instructions.show(SempProjectAgentState()) }
        loadJob = viewModelScope.launch {
            val version = instructions.version
            val findingBefore = finding
            val guidance = guarded { cases.load.guidance(projectId) }
            val name = guarded { cases.load.projectName(projectId) }
            val drift = guarded { cases.load.drift(projectId) }
            val grants = guarded { cases.load.grants(projectId) }
            val tasks = guarded { cases.load.tasks(projectId) }
            val runs = guarded { cases.runs(projectId) }
            currentCoroutineContext().ensureActive()
            if (guidance !is RepositoryResult.Content) {
                val kind = (guidance as? RepositoryResult.Failure)?.kind
                update { it.copy(phase = SempAgentPhase.ERROR, failure = kind) }
                return@launch
            }
            // What a save or an answer left while this was read is newer than what was read.
            val isCurrent = saveJob?.isActive != true && instructions.version == version
            val clashes = isCurrent && instructions.take(guidance.value)
            if (!resolving && finding === findingBefore) {
                finding = (drift as? RepositoryResult.Content)?.value?.findings?.firstOrNull()
            }
            val optional = listOf(drift, grants, tasks, runs)
            update {
                val shown = it.copy(
                    phase = SempAgentPhase.READY,
                    projectName = (name as? RepositoryResult.Content)?.value,
                    saveState = when {
                        saveJob?.isActive == true -> SempSaveState.SAVING
                        instructions.unsaved != null -> SempSaveState.FAILED
                        clashes -> SempSaveState.CONFLICT
                        // How a save that ended during the read came out.
                        else -> it.saveState
                    },
                    finding = finding?.toFinding(),
                    servers = (grants as? RepositoryResult.Content)?.value.orEmpty().toServers(),
                    tasks = (tasks as? RepositoryResult.Content)?.value.orEmpty().map { task -> task.toRow() },
                    runs = (runs as? RepositoryResult.Content)?.value.orEmpty().map { run -> run.toRow() },
                    partialFailure = optional.any { result -> result !is RepositoryResult.Content },
                )
                instructions.show(shown)
            }
        }
    }

    private fun save(section: SempSection, text: String) {
        if (instructions.write(section, text)) startSaving() else update { instructions.show(it) }
    }

    private fun startSaving() {
        if (instructions.unsaved == null) return
        update { instructions.show(it.copy(saveState = SempSaveState.SAVING)) }
        if (saveJob?.isActive == true) return
        saveJob = viewModelScope.launch { saveUnsaved() }
    }

    private suspend fun saveUnsaved() {
        var pending = instructions.unsaved
        while (pending != null) {
            val sending: SempGuidance = pending
            val result = guarded { cases.edit.saveGuidance(projectId, sending, instructions.version) }
            currentCoroutineContext().ensureActive()
            pending = if (settle(sending, result)) instructions.unsaved else null
        }
    }

    /** Takes the answer of a save; `false` when saving has to stop. */
    private fun settle(sent: SempGuidance, result: RepositoryResult<SempGuidanceSave>?): Boolean {
        val content = (result as? RepositoryResult.Content)?.value
        val state = when (content) {
            is SempGuidanceSave.Saved -> {
                instructions.saved(sent, content.document)
                if (instructions.unsaved == null) SempSaveState.SAVED else SempSaveState.SAVING
            }
            is SempGuidanceSave.Conflict -> {
                instructions.refuse(content.current)
                SempSaveState.CONFLICT
            }
            null -> SempSaveState.FAILED
        }
        update { instructions.show(it.copy(saveState = state)) }
        return content is SempGuidanceSave.Saved && instructions.unsaved != null
    }

    /**
     * Answers the finding after the save under way, which would otherwise meet the line the answer adds as a newer
     * version. What the person wrote meanwhile, or could not save before, is saved after it.
     */
    private fun resolve(answer: SempDriftAnswer) {
        if (finding == null || resolving) return
        val choice = when (answer) {
            SempDriftAnswer.ALLOW -> SempDriftChoice.ALLOW
            SempDriftAnswer.FORBID -> SempDriftChoice.FORBID
            SempDriftAnswer.DISMISS -> SempDriftChoice.DISMISS
        }
        val running = saveJob
        resolving = true
        update { it.copy(saveState = SempSaveState.SAVING) }
        saveJob = viewModelScope.launch {
            running?.join()
            val answered = answer(choice)
            resolving = false
            update { instructions.show(it.copy(saveState = answered, finding = finding?.toFinding())) }
            if (instructions.unsaved == null) return@launch
            update { it.copy(saveState = SempSaveState.SAVING) }
            saveUnsaved()
            // The instructions went through, but the answer did not.
            if (state.value.saveState == SempSaveState.SAVED) update { it.copy(saveState = answered) }
        }
    }

    private suspend fun answer(choice: SempDriftChoice): SempSaveState {
        val current = finding ?: return SempSaveState.SAVED
        val result = guarded { cases.edit.resolveDrift(projectId, current, choice, instructions.version) }
        currentCoroutineContext().ensureActive()
        return when (val content = (result as? RepositoryResult.Content)?.value) {
            null -> SempSaveState.FAILED
            is SempGuidanceSave.Saved -> {
                finding = null
                if (instructions.take(content.document)) SempSaveState.CONFLICT else SempSaveState.SAVED
            }
            is SempGuidanceSave.Conflict -> {
                instructions.take(content.current)
                SempSaveState.CONFLICT
            }
        }
    }

    private fun setTool(registrationId: String, granted: Boolean) {
        update { it.copy(servers = it.servers.withTool(registrationId, granted)) }
        viewModelScope.launch {
            val result = guarded { cases.edit.setGrant(projectId, registrationId, granted) }
            currentCoroutineContext().ensureActive()
            if (result !is RepositoryResult.Content) {
                update { it.copy(servers = it.servers.withTool(registrationId, !granted), changeFailed = true) }
            }
        }
    }

    private fun setTask(taskId: String, enabled: Boolean) {
        update {
            it.copy(tasks = it.tasks.map { task -> if (task.id == taskId) task.copy(enabled = enabled) else task })
        }
        viewModelScope.launch {
            val result = guarded { cases.edit.setTaskEnabled(taskId, enabled) }
            currentCoroutineContext().ensureActive()
            if (result !is RepositoryResult.Content) {
                update {
                    it.copy(
                        tasks = it.tasks.map { task -> if (task.id == taskId) task.copy(enabled = !enabled) else task },
                        changeFailed = true,
                    )
                }
            }
        }
    }
}
