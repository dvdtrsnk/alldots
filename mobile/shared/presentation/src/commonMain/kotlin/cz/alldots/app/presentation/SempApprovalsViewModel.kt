package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CountSempApprovals
import cz.alldots.app.domain.FindSempApproval
import cz.alldots.app.domain.ListSempApprovals
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApproval
import cz.alldots.app.domain.SempApprovalSpace
import cz.alldots.app.domain.SempApprovalsCursor
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

enum class SempApprovalsPhase { LOADING, READY, ERROR }

enum class SempApprovalsTab { PENDING, DECIDED }

/** [unavailableSpaces] names the spaces whose requests could not be read; the list is without them. */
data class SempApprovalsState(
    val phase: SempApprovalsPhase = SempApprovalsPhase.LOADING,
    val failure: FailureKind? = null,
    val tab: SempApprovalsTab = SempApprovalsTab.PENDING,
    val items: List<SempApprovalItem> = emptyList(),
    val pendingCount: Int = 0,
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    val expanded: Set<String> = emptySet(),
    val unavailableSpaces: List<String> = emptyList(),
)

sealed interface SempApprovalsAction {
    data object Retry : SempApprovalsAction

    data class SetTab(val tab: SempApprovalsTab) : SempApprovalsAction

    data object LoadMore : SempApprovalsAction

    data class Decide(val approvalId: String, val approve: Boolean) : SempApprovalsAction

    data class ToggleDetails(val approvalId: String) : SempApprovalsAction

    data class OpenThread(val approvalId: String) : SempApprovalsAction

    data class OpenRun(val approvalId: String) : SempApprovalsAction
}

sealed interface SempApprovalsEffect {
    data class OpenThread(val threadId: String) : SempApprovalsEffect

    /** The run [runId] of the space [spaceId], or one of the person's own. */
    data class OpenRun(val runId: String, val spaceId: String?) : SempApprovalsEffect
}

/** What the queue reads. */
internal class SempApprovalReads(
    val list: ListSempApprovals,
    val count: CountSempApprovals,
    val find: FindSempApproval,
)

/** The request a queue opens with, as a notification names it: its id and the space it belongs to, if any. */
internal data class SempApprovalOpening(val approvalId: String, val spaceId: String?)

/**
 * The queue of approval requests: those that wait for a decision and those that were decided, the person's own and
 * those of every space they own, newest first. A request is approved or rejected here, in the tenant it belongs to, and
 * an approved one is followed until the server has carried it out. A decided request stays in the waiting list, with
 * how it came out, until the person leaves the tab.
 *
 * A queue that opens with a request ([opening]) shows it above the others with its details open, whatever its status,
 * until the person leaves the tab; one that cannot be read is not shown. The requests of a space [lostSpaces] names
 * leave the list at once, their decisions are not followed any more, and the count is read again; the rest of the list
 * stays as it is.
 */
class SempApprovalsViewModel internal constructor(
    private val reads: SempApprovalReads,
    private val approvalFlow: SempApprovalFlow,
    private var opening: SempApprovalOpening? = null,
    lostSpaces: Flow<String> = emptyFlow(),
) : ScreenViewModel<SempApprovalsState, SempApprovalsAction, SempApprovalsEffect>(
    SempApprovalsState(expanded = setOfNotNull(opening?.approvalId)),
) {
    private var loadJob: Job? = null
    private var moreJob: Job? = null
    private var cursor: SempApprovalsCursor? = null
    private var countJob: Job? = null
    private var unavailable: List<SempApprovalSpace> = emptyList()
    private val decisions = SempDecisions(viewModelScope)

    init {
        viewModelScope.launch { lostSpaces.collect(::dropSpace) }
        load()
    }

    override fun onAction(action: SempApprovalsAction) {
        if (isClosed) return
        when (action) {
            SempApprovalsAction.Retry -> load()
            is SempApprovalsAction.SetTab -> if (action.tab != state.value.tab) {
                opening = null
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
                item(action.approvalId)?.let { emit(SempApprovalsEffect.OpenRun(it.runId, it.spaceId)) }
        }
    }

    private fun item(id: String) = state.value.items.firstOrNull { it.id == id }

    private fun load() {
        loadJob?.cancel()
        moreJob?.cancel()
        update { it.copy(phase = SempApprovalsPhase.LOADING, failure = null, loadingMore = false) }
        loadJob = viewModelScope.launch {
            val opened = opening?.let { async { guarded { reads.find(it.approvalId, it.spaceId) } } }
            val page = guarded { reads.list(state.value.tab == SempApprovalsTab.PENDING, null) }
            val pending = guarded { reads.count() }
            val first = (opened?.await() as? RepositoryResult.Content)?.value
            currentCoroutineContext().ensureActive()
            when (page) {
                is RepositoryResult.Content -> {
                    cursor = page.value.next
                    unavailable = page.value.unavailableSpaces
                    update {
                        it.copy(
                            phase = SempApprovalsPhase.READY,
                            items = (listOfNotNull(first) + page.value.rows).toItems(),
                            pendingCount = (pending as? RepositoryResult.Content)?.value ?: it.pendingCount,
                            hasMore = cursor != null,
                            unavailableSpaces = unavailable.map { space -> space.name },
                        )
                    }
                }
                is RepositoryResult.Failure -> update { it.copy(phase = SempApprovalsPhase.ERROR, failure = page.kind) }
                null -> update { it.copy(phase = SempApprovalsPhase.ERROR, failure = null) }
            }
        }
    }

    private fun loadMore() {
        val next = cursor ?: return
        if (moreJob?.isActive == true || state.value.phase != SempApprovalsPhase.READY) return
        update { it.copy(loadingMore = true) }
        moreJob = viewModelScope.launch {
            val result = guarded { reads.list(state.value.tab == SempApprovalsTab.PENDING, next) }
            currentCoroutineContext().ensureActive()
            if (result is RepositoryResult.Content) {
                cursor = result.value.next
                unavailable = (unavailable + result.value.unavailableSpaces).distinct()
                update {
                    it.copy(
                        items = (it.items + result.value.rows.toItems()).distinctBy { item -> item.id },
                        hasMore = cursor != null,
                        unavailableSpaces = unavailable.map { space -> space.name },
                    )
                }
            }
            update { it.copy(loadingMore = false) }
        }
    }

    /** A read under way may still bring the space, so it is made again; [ListSempApprovals] leaves a lost space out. */
    private fun dropSpace(spaceId: String) {
        if (opening?.spaceId == spaceId) opening = null
        decisions.stopOf(spaceId)
        unavailable = unavailable.filterNot { it.id == spaceId }
        update { current ->
            current.copy(
                items = current.items.filterNot { it.spaceId == spaceId },
                unavailableSpaces = unavailable.map { it.name },
            )
        }
        if (loadJob?.isActive == true) return load()
        val continues = moreJob?.isActive == true || state.value.items.isEmpty()
        moreJob?.cancel()
        if (continues) loadMore()
        countJob?.cancel()
        countJob = viewModelScope.launch { recount() }
    }

    private suspend fun recount() {
        val pending = guarded { reads.count() }
        currentCoroutineContext().ensureActive()
        (pending as? RepositoryResult.Content)?.let { result -> update { it.copy(pendingCount = result.value) } }
    }

    private fun decide(approvalId: String, approve: Boolean) {
        val item = item(approvalId) ?: return
        decisions.start(item) {
            approvalFlow.run(approvalId, item.spaceId, approve) { change ->
                update { current ->
                    current.copy(items = current.items.map { if (it.id == approvalId) it.after(change) else it })
                }
            }
            recount()
        }
    }
}

/** The requests as the list shows them; one that is there twice, because the list opened with it, is shown once. */
private fun List<SempApproval>.toItems(): List<SempApprovalItem> = distinctBy { it.id }.map { it.toItem() }
