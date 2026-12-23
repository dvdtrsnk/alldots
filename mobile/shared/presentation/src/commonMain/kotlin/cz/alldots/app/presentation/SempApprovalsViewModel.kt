package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CountSempApprovals
import cz.alldots.app.domain.ListSempApprovals
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApprovalsPage
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

enum class SempApprovalsPhase { LOADING, READY, ERROR }

enum class SempApprovalsTab { PENDING, DECIDED }

data class SempApprovalsState(
    val phase: SempApprovalsPhase = SempApprovalsPhase.LOADING,
    val failure: FailureKind? = null,
    val tab: SempApprovalsTab = SempApprovalsTab.PENDING,
    val items: List<SempApprovalItem> = emptyList(),
    val pendingCount: Int = 0,
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    val expanded: Set<String> = emptySet(),
)

sealed interface SempApprovalsAction {
    data object Retry : SempApprovalsAction

    /**
     * Reads the newest requests of the tab again behind the list, for a queue that comes back to the front. What was
     * decided here stays until the person leaves the tab, and the whole list stays when the read fails.
     */
    data object Refresh : SempApprovalsAction

    data class SetTab(val tab: SempApprovalsTab) : SempApprovalsAction

    data object LoadMore : SempApprovalsAction

    data class Decide(val approvalId: String, val approve: Boolean) : SempApprovalsAction

    data class ToggleDetails(val approvalId: String) : SempApprovalsAction

    data class OpenThread(val approvalId: String) : SempApprovalsAction

    data class OpenRun(val approvalId: String) : SempApprovalsAction
}

sealed interface SempApprovalsEffect {
    data class OpenThread(val threadId: String) : SempApprovalsEffect

    data class OpenRun(val runId: String) : SempApprovalsEffect
}

/**
 * The queue of approval requests: those that wait for a decision and those that were decided. A request is approved
 * or rejected here, and an approved one is followed until the server has carried it out. A decided request stays in
 * the waiting list, with how it came out, until the person leaves the tab. Each of [approvalChanges] reads the list
 * again.
 */
class SempApprovalsViewModel internal constructor(
    private val list: ListSempApprovals,
    count: CountSempApprovals,
    private val approvalFlow: SempApprovalFlow,
    approvalChanges: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<SempApprovalsState, SempApprovalsAction, SempApprovalsEffect>(SempApprovalsState()) {
    private val counts = SempApprovalCounts(count)
    private var loadJob: Job? = null
    private var moreJob: Job? = null
    private var cursor: String? = null

    /** A refresh asked for while the list was being read, which runs after it. */
    private var refreshesAgain = false
    private val decisions = mutableMapOf<String, Job>()

    /** How often a decision moved on; a page whose read began before it last did shows what was before the decision. */
    private var decisionSteps = 0

    init {
        load()
        reloadOnChanges(approvalChanges) {
            if (state.value.phase == SempApprovalsPhase.LOADING) refreshesAgain = true else refresh()
        }
    }

    override fun onAction(action: SempApprovalsAction) {
        if (isClosed) return
        when (action) {
            SempApprovalsAction.Retry -> load()
            SempApprovalsAction.Refresh -> refresh()
            is SempApprovalsAction.SetTab -> if (action.tab != state.value.tab) {
                update { it.copy(tab = action.tab, phase = SempApprovalsPhase.LOADING, items = emptyList()) }
                load()
            }
            SempApprovalsAction.LoadMore -> loadMore()
            is SempApprovalsAction.Decide -> decide(action.approvalId, action.approve)
            is SempApprovalsAction.ToggleDetails -> update {
                val open = action.approvalId in it.expanded
                it.copy(expanded = if (open) it.expanded - action.approvalId else it.expanded + action.approvalId)
            }
            is SempApprovalsAction.OpenThread ->
                item(action.approvalId)?.threadId?.let { emit(SempApprovalsEffect.OpenThread(it)) }
            is SempApprovalsAction.OpenRun ->
                item(action.approvalId)?.runId?.let { emit(SempApprovalsEffect.OpenRun(it)) }
        }
    }

    private fun item(id: String) = state.value.items.firstOrNull { it.id == id }

    private fun load() {
        loadJob?.cancel()
        moreJob?.cancel()
        update { it.copy(phase = SempApprovalsPhase.LOADING, failure = null, loadingMore = false) }
        loadJob = viewModelScope.launch {
            val (page, count) = readNewest()
            val pending = counts.take(count)
            when (page) {
                is RepositoryResult.Content -> {
                    cursor = page.value.nextCursor
                    update {
                        it.copy(
                            phase = SempApprovalsPhase.READY,
                            items = page.value.rows.map { row -> row.toItem() },
                            pendingCount = pending ?: it.pendingCount,
                            hasMore = cursor != null,
                        )
                    }
                }
                is RepositoryResult.Failure -> update { it.copy(phase = SempApprovalsPhase.ERROR, failure = page.kind) }
                null -> update { it.copy(phase = SempApprovalsPhase.ERROR, failure = null) }
            }
            readDone()
        }
    }

    /** The newest requests of the tab and how many wait, read again when a decision moved on during the read. */
    private suspend fun readNewest(): Pair<RepositoryResult<SempApprovalsPage>?, SempApprovalCount?> {
        while (true) {
            val before = decisionSteps
            val page = guarded { list(state.value.tab == SempApprovalsTab.PENDING, null) }
            val count = counts.read()
            currentCoroutineContext().ensureActive()
            if (before == decisionSteps) return page to count
        }
    }

    /** Runs the refresh that was asked for during the read that just ended. */
    private fun readDone() {
        loadJob = null
        if (refreshesAgain) refresh()
    }

    private fun refresh() {
        refreshesAgain = false
        if (state.value.phase != SempApprovalsPhase.READY) return load()
        if (loadJob?.isActive == true) {
            refreshesAgain = true
            return
        }
        moreJob?.cancel()
        update { it.copy(loadingMore = false) }
        loadJob = viewModelScope.launch {
            val (page, count) = readNewest()
            (page as? RepositoryResult.Content)?.value?.let(::adoptNewest)
            counts.take(count)?.let { pending -> update { it.copy(pendingCount = pending) } }
            readDone()
        }
    }

    /**
     * Puts [page], the newest requests, over the older pages and over what was decided here. The older pages follow it
     * only when it reaches a request shown already; otherwise there may be requests in between, and the list goes on
     * from [page].
     */
    private fun adoptNewest(page: SempApprovalsPage) {
        val shown = state.value.items.associateBy { it.id }
        val newest = page.rows.map { row -> row.toItem().readAfter(shown[row.id]) }
        val ids = newest.map { it.id }.toSet()
        val oldest = newest.lastOrNull()?.requestedAt
        val followsOn = page.nextCursor != null && ids.any { it in shown }
        val waits = state.value.tab == SempApprovalsTab.PENDING
        val kept = state.value.items.filter { item ->
            val isOlder = followsOn && oldest != null && item.requestedAt <= oldest
            item.id !in ids && (isOlder || waits && item.decision != SempDecisionState.PENDING)
        }
        // What is kept without the older pages was decided here, and the list goes on where [page] ends.
        if (!followsOn || kept.none { it.requestedAt <= oldest.orEmpty() }) cursor = page.nextCursor
        update {
            it.copy(items = (newest + kept).sortedByDescending { item -> item.requestedAt }, hasMore = cursor != null)
        }
    }

    /** Reads the page after the rows shown. A read of the list that still runs may move its end, so it comes first. */
    private fun loadMore() {
        if (cursor == null) return
        if (moreJob?.isActive == true || state.value.phase != SempApprovalsPhase.READY) return
        update { it.copy(loadingMore = true) }
        moreJob = viewModelScope.launch {
            loadJob?.join()
            val next = cursor.takeIf { state.value.phase == SempApprovalsPhase.READY }
            val result = next?.let { guarded { list(state.value.tab == SempApprovalsTab.PENDING, next) } }
            currentCoroutineContext().ensureActive()
            if (result is RepositoryResult.Content) {
                cursor = result.value.nextCursor
                val more = result.value.rows.map { row -> row.toItem() }
                update { it.copy(items = (it.items + more).distinctBy { item -> item.id }, hasMore = cursor != null) }
            }
            update { it.copy(loadingMore = false) }
        }
    }

    private fun decide(approvalId: String, approve: Boolean) {
        if (item(approvalId) == null || decisions[approvalId]?.isActive == true) return
        decisions[approvalId] = viewModelScope.launch {
            var last: SempApprovalUpdate? = null
            approvalFlow.run(approvalId, approve) { change ->
                update { current ->
                    current.copy(items = current.items.map { if (it.id == approvalId) it.after(change) else it })
                }
                if (change != last) decisionSteps += 1
                last = change
                // A decision changes at once how many wait.
                if (change !is SempApprovalUpdate.Deciding) {
                    launch { counts.newest()?.let { waiting -> update { it.copy(pendingCount = waiting) } } }
                }
            }
        }
    }
}
