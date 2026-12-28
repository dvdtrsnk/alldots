package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.LoadSempRun
import cz.alldots.app.domain.LoadSempRunSteps
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.RetrySempRun
import cz.alldots.app.domain.SempRun
import cz.alldots.app.domain.SempRunStatus
import cz.alldots.app.domain.SempRunStep
import cz.alldots.app.domain.SempRunStepKind
import cz.alldots.app.domain.SempRunStepState
import cz.alldots.app.domain.SempRunTrigger
import cz.alldots.app.domain.SpaceAccess
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

enum class SempRunPhase { LOADING, READY, ERROR }

/** What a client shows as the state of a run; [WAITING_APPROVAL] is a run that asked for a decision. */
enum class SempRunDisplay { RUNNING, DONE, WAITING_APPROVAL, ERROR }

enum class SempRunTriggerKind { USER, TICK, MCP, SUPERVISOR }

enum class SempRunStepKindView { START, PLAN, TOOL, APPROVAL, ANSWER, END, ERROR }

/** What one model cost the run. */
data class SempUsageRow(
    val modelName: String,
    val calls: Int,
    val inputTokens: Long,
    val outputTokens: Long,
    val costUsd: Double,
)

/** A run as the page shows it. [result] is the text a run of a space ended with; [totalCostUsd] is `null` there. */
data class SempRunView(
    val id: String,
    val title: String,
    val display: SempRunDisplay,
    val trigger: SempRunTriggerKind,
    val threadId: String?,
    val projectName: String?,
    val startedAt: String,
    val durationMs: Long?,
    val approvalCount: Int,
    val pendingApprovalCount: Int,
    val errorSummary: String?,
    val result: String?,
    val canRetry: Boolean,
    val totalCostUsd: Double?,
    val costIsEstimate: Boolean,
    val usage: List<SempUsageRow>,
)

/** One step of the run; [title] and [summary] are the server's text in the person's language. */
data class SempRunStepRow(
    val id: String,
    val kind: SempRunStepKindView,
    val state: SempLineState,
    val title: String,
    val summary: String?,
    val at: String,
    val durationMs: Long?,
)

/**
 * One run. [inSpace] marks a run of a space: its approvals are not opened from here, and a member who is not the owner
 * sees no steps ([stepsPhase] is [SempStepsPhase.NONE]) and cannot retry it.
 */
data class SempRunState(
    val inSpace: Boolean = false,
    val phase: SempRunPhase = SempRunPhase.LOADING,
    val failure: FailureKind? = null,
    val run: SempRunView? = null,
    val stepsPhase: SempStepsPhase = SempStepsPhase.LOADING,
    val steps: List<SempRunStepRow> = emptyList(),
    val historyTruncated: Boolean = false,
    val retrying: Boolean = false,
    val retryFailed: Boolean = false,
)

sealed interface SempRunAction {
    data object Retry : SempRunAction

    data object RetryRun : SempRunAction

    data object OpenThread : SempRunAction

    data object OpenApprovals : SempRunAction
}

sealed interface SempRunEffect {
    data class OpenThread(val threadId: String) : SempRunEffect

    data object OpenApprovals : SempRunEffect
}

private const val RUNNING_POLL_MILLIS = 2_000L
private const val MAX_RUNNING_POLLS = 150

/**
 * One run of the agent: how it started and went (as the server wrote it), what it did step by step, and what it cost.
 * A run that is still going is read again until it ends. [messageId] narrows the run to one answer of a chat. In a
 * shared space ([access]) every member sees the run with its result, and only the owner its steps and the retry.
 */
class SempRunViewModel internal constructor(
    private val runId: String,
    private val messageId: String?,
    private val loadRun: LoadSempRun,
    private val loadSteps: LoadSempRunSteps,
    private val retryRun: RetrySempRun,
    private val access: SpaceAccess? = null,
) : ScreenViewModel<SempRunState, SempRunAction, SempRunEffect>(SempRunState().allowedBy(access)) {
    private var loadJob: Job? = null

    private val mayManage get() = access == null || access.owner.value

    override val lifelong: (SempRunState) -> SempRunState
        get() = { it.allowedBy(access) }

    init {
        followRole(access, ::roleChanged)
        load(initial = true)
    }

    override fun onAction(action: SempRunAction) {
        if (isClosed) return
        when (action) {
            SempRunAction.Retry -> load(initial = true)
            SempRunAction.RetryRun -> retry()
            SempRunAction.OpenThread -> state.value.run?.threadId?.let { emit(SempRunEffect.OpenThread(it)) }
            SempRunAction.OpenApprovals -> if (access == null) emit(SempRunEffect.OpenApprovals)
        }
    }

    /** Withdraws the steps from a member who is no owner any more, and reads them for one who became the owner. */
    private fun roleChanged() {
        update { it }
        val stepsMissing = state.value.phase == SempRunPhase.READY && state.value.stepsPhase == SempStepsPhase.NONE
        if (mayManage && stepsMissing && loadJob?.isActive != true) load(initial = false)
    }

    private fun load(initial: Boolean) {
        loadJob?.cancel()
        if (initial) update { SempRunState() }
        loadJob = viewModelScope.launch {
            access?.refresh()
            var polls = 0
            do {
                val run = read()
                if (run?.status == SempRunStatus.RUNNING) delay(RUNNING_POLL_MILLIS)
                polls++
            } while (run?.status == SempRunStatus.RUNNING && polls < MAX_RUNNING_POLLS)
        }
    }

    /**
     * Reads the run once, with its steps for the person who may see them, and shows them; answers the run, or `null`
     * when it could not be read.
     */
    private suspend fun read(): SempRun? {
        val run = guarded { loadRun(runId, messageId) }
        currentCoroutineContext().ensureActive()
        when (run) {
            is RepositoryResult.Content -> update {
                it.copy(phase = SempRunPhase.READY, failure = null, run = run.value.toView(inSpace = access != null))
            }
            is RepositoryResult.Failure -> update { it.copy(phase = SempRunPhase.ERROR, failure = run.kind) }
            null -> update { it.copy(phase = SempRunPhase.ERROR, failure = null) }
        }
        if (mayManage) readSteps()
        return (run as? RepositoryResult.Content)?.value
    }

    private suspend fun readSteps() {
        update { if (it.stepsPhase == SempStepsPhase.NONE) it.copy(stepsPhase = SempStepsPhase.LOADING) else it }
        val steps = guarded { loadSteps(runId, messageId) }
        currentCoroutineContext().ensureActive()
        update {
            when (steps) {
                is RepositoryResult.Content -> it.copy(
                    stepsPhase = SempStepsPhase.READY,
                    steps = steps.value.steps.map { step -> step.toRow() },
                    historyTruncated = steps.value.truncatedHistory,
                )
                else -> it.copy(stepsPhase = SempStepsPhase.ERROR)
            }
        }
    }

    private fun retry() {
        if (state.value.retrying || state.value.run?.canRetry != true) return
        update { it.copy(retrying = true, retryFailed = false) }
        viewModelScope.launch {
            val result = guarded { retryRun(runId) }
            currentCoroutineContext().ensureActive()
            update { it.copy(retrying = false, retryFailed = result !is RepositoryResult.Content) }
            if (result is RepositoryResult.Content) load(initial = false)
        }
    }
}

/** This state for the member of the space of [access], or for the person's own run without one. */
private fun SempRunState.allowedBy(access: SpaceAccess?): SempRunState {
    val inSpace = access != null
    if (access == null || access.owner.value) return copy(inSpace = inSpace)
    return copy(
        inSpace = inSpace,
        run = run?.copy(canRetry = false),
        stepsPhase = SempStepsPhase.NONE,
        steps = emptyList(),
        historyTruncated = false,
    )
}

/** The page of a run; one [inSpace] offers no thread and shows the text it ended with. */
private fun SempRun.toView(inSpace: Boolean) = SempRunView(
    id = id,
    title = title,
    display = when (status) {
        SempRunStatus.RUNNING -> SempRunDisplay.RUNNING
        SempRunStatus.DONE -> SempRunDisplay.DONE
        SempRunStatus.WAITING_APPROVAL -> SempRunDisplay.WAITING_APPROVAL
        SempRunStatus.ERROR -> SempRunDisplay.ERROR
    },
    trigger = when (trigger) {
        SempRunTrigger.USER -> SempRunTriggerKind.USER
        SempRunTrigger.TICK -> SempRunTriggerKind.TICK
        SempRunTrigger.MCP -> SempRunTriggerKind.MCP
        SempRunTrigger.SUPERVISOR -> SempRunTriggerKind.SUPERVISOR
    },
    threadId = threadId.takeUnless { inSpace },
    projectName = projectName,
    startedAt = startedAt,
    durationMs = durationMs,
    approvalCount = approvalCount,
    pendingApprovalCount = pendingApprovalCount,
    errorSummary = errorSummary,
    result = result.takeIf { inSpace },
    canRetry = trigger == SempRunTrigger.TICK && status == SempRunStatus.ERROR && retriedByRunId == null,
    totalCostUsd = totalCostUsd,
    costIsEstimate = costIsEstimate,
    usage = usage.map { SempUsageRow(it.modelName, it.calls, it.inputTokens, it.outputTokens, it.costUsd) },
)

private fun SempRunStep.toRow() = SempRunStepRow(
    id = id,
    kind = when (kind) {
        SempRunStepKind.START -> SempRunStepKindView.START
        SempRunStepKind.PLAN -> SempRunStepKindView.PLAN
        SempRunStepKind.TOOL -> SempRunStepKindView.TOOL
        SempRunStepKind.APPROVAL -> SempRunStepKindView.APPROVAL
        SempRunStepKind.ANSWER -> SempRunStepKindView.ANSWER
        SempRunStepKind.END -> SempRunStepKindView.END
        SempRunStepKind.ERROR -> SempRunStepKindView.ERROR
    },
    state = when (state) {
        SempRunStepState.RUNNING -> SempLineState.RUNNING
        SempRunStepState.OK -> SempLineState.OK
        SempRunStepState.ERROR -> SempLineState.ERROR
        SempRunStepState.WAITING_APPROVAL -> SempLineState.WAITING_APPROVAL
    },
    title = title,
    summary = summary ?: targetName,
    at = at,
    durationMs = durationMs,
)
