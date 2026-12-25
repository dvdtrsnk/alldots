package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.EditSempProjectAgent
import cz.alldots.app.domain.ListSempProjectRuns
import cz.alldots.app.domain.LoadSempProjectAgent
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempProjectTaskRepository
import cz.alldots.app.domain.SempSpaceAgentRepository
import cz.alldots.app.domain.SpaceAccess
import kotlinx.coroutines.Job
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
 * at; a text that could not be saved is kept and shown), what Semp does that the instructions do not agree with, the
 * tools it may use, its automatic tasks and its latest runs. A switch is shown at once and put back when the server
 * refuses it.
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
    private var managedJob: Job? = null

    /** The owner's sections were asked for and the person has been the owner ever since. */
    private var managedAsked = false

    private val host = FlowHost(viewModelScope, { state.value }, ::update, ::emit)
    private val writes = WriteCount()
    private val instructions = SempAgentGuidanceFlow(
        projectId,
        cases.edit,
        host,
        writes,
        mayEdit = { mayEdit },
        inSpace = access != null,
        read = { cases.load.guidance(projectId) },
    )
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
            is SempProjectAgentAction.SaveSection -> instructions.save(action.section, action.from, action.text)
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
            is SempProjectAgentAction.SaveSection -> instructions.save(action.section, action.from, action.text)
            SempProjectAgentAction.RetrySave -> instructions.retry()
            SempProjectAgentAction.AcceptProposal -> instructions.answerProposal(accept = true)
            SempProjectAgentAction.DiscardProposal -> instructions.answerProposal(accept = false)
            is SempProjectAgentAction.ResolveDrift -> instructions.resolve(action.answer)
            is SempProjectAgentAction.SetTask -> tasks.setEnabled(action.taskId, action.enabled)
            is SempProjectAgentAction.RunTask -> tasks.run(action.taskId)
            is SempProjectAgentAction.OpenTaskForm -> tasks.open(action.taskId)
            is SempProjectAgentAction.SaveTaskForm -> tasks.save(action.name, action.task, action.rule)
        }
    }

    private fun load() {
        loadJob?.cancel()
        managedJob?.cancel()
        instructions.loading()
        update { instructions.shownIn(SempProjectAgentState()) }
        loadJob = viewModelScope.launch {
            access?.refresh()
            val before = instructions.document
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
            val findings = (drift as? RepositoryResult.Content)?.value?.findings
            instructions.loaded(guidance.value, before, findings?.firstOrNull())
            val optional = listOf(drift, listed, runs)
            update {
                instructions.shownIn(it.copy(phase = SempAgentPhase.READY)).copy(
                    projectName = (name as? RepositoryResult.Content)?.value,
                    tasks = tasks.rows((listed as? RepositoryResult.Content)?.value.orEmpty()),
                    runs = (runs as? RepositoryResult.Content)?.value.orEmpty().map { run -> run.toRow() },
                    partialFailure = optional.any { result -> result !is RepositoryResult.Content },
                )
            }
            // Not what was read for an ownership that ended meanwhile.
            managed?.takeIf { managedAsked }?.let(::showManaged)
            // The role may have changed while the parts were read.
            roleChanged()
        }
    }

    /** What the owner manages; a part refused because the person stopped being the owner is no failure of the page. */
    private fun showManaged(managed: SempManagedParts) {
        if (!mayManage) return
        update {
            it.copy(
                servers = (managed.servers as? RepositoryResult.Content)?.value.orEmpty(),
                databases = (managed.databases as? RepositoryResult.Content)?.value.orEmpty(),
                partialFailure = it.partialFailure || managed.failed,
            )
        }
    }

    /** Withdraws what the member may not do any more, and reads what they became the owner of. */
    private fun roleChanged() {
        update { it }
        if (!mayManage) {
            managedAsked = false
            managedJob?.cancel()
        }
        if (!mayManage || managedAsked || state.value.phase != SempAgentPhase.READY) return
        managedAsked = true
        managedJob = viewModelScope.launch {
            showManaged(writes.settled(tools::read))
        }
    }
}
