package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CountSempApprovals
import cz.alldots.app.domain.FindSempApproval
import cz.alldots.app.domain.ListSempApprovals
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApproval
import cz.alldots.app.domain.SempApprovalList
import cz.alldots.app.domain.SempApprovalSpace
import cz.alldots.app.domain.SempApprovalsCursor
import cz.alldots.app.domain.listedAt
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

enum class SempApprovalsPhase { LOADING, READY, ERROR }

enum class SempApprovalsTab { PENDING, DECIDED }

/**
 * [unavailableSpaces] names the spaces whose requests could not be read; the list is without them, but for what it
 * showed of them before.
 */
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
 * how it came out, until the person leaves the tab. Each of [approvalChanges] reads the list again.
 *
 * A queue that opens with a request ([opening]) shows it above the others with its details open, whatever its status,
 * until the person leaves the tab; one that cannot be read is not shown. The requests of a space [lostSpaces] names
 * leave the list at once, their decisions are not followed any more, and the count is read again; the rest of the list
 * stays as it is.
 */
@Suppress("TooManyFunctions") // The one owner of the list: each way it is read, decided and kept is a function.
class SempApprovalsViewModel internal constructor(
    private val reads: SempApprovalReads,
    private val approvalFlow: SempApprovalFlow,
    private var opening: SempApprovalOpening? = null,
    lostSpaces: Flow<String> = emptyFlow(),
    approvalChanges: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<SempApprovalsState, SempApprovalsAction, SempApprovalsEffect>(
    SempApprovalsState(expanded = setOfNotNull(opening?.approvalId)),
) {
    private val counts = SempApprovalCounts(reads.count)
    private var loadJob: Job? = null
    private var moreJob: Job? = null
    private var cursor: SempApprovalsCursor? = null
    private var countJob: Job? = null
    private var unavailable: List<SempApprovalSpace> = emptyList()

    /** The spaces whose requests the shown list has without a gap: it goes on with them at [cursor] or has them all. */
    private var listedSpaces: Set<String> = emptySet()
    private val decisions = SempDecisions(viewModelScope)

    /** When each shown request took its place in the list, which orders it; not on [SempApprovalItem]. */
    private val listedAt = mutableMapOf<String, String>()

    /** A refresh asked for while the list was being read, which runs after it. */
    private var refreshesAgain = false

    /** How often a decision moved on; a page whose read began before it last did shows what was before the decision. */
    private var decisionSteps = 0

    init {
        viewModelScope.launch { lostSpaces.collect(::dropSpace) }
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
        recount()
        loadJob = viewModelScope.launch {
            val (page, first) = readNewest()
            when (page) {
                is RepositoryResult.Content -> {
                    cursor = page.value.next
                    unavailable = page.value.unavailableSpaces
                    listedSpaces = page.value.readSpaces.orEmpty()
                    update {
                        it.copy(
                            phase = SempApprovalsPhase.READY,
                            items = (listOfNotNull(first) + page.value.rows).toItems(),
                            hasMore = cursor != null,
                            unavailableSpaces = unavailable.map { space -> space.name },
                        )
                    }
                }
                is RepositoryResult.Failure -> update { it.copy(phase = SempApprovalsPhase.ERROR, failure = page.kind) }
                null -> update { it.copy(phase = SempApprovalsPhase.ERROR, failure = null) }
            }
            readDone()
        }
    }

    /**
     * The newest requests of the tab and the one the queue opened with, read again when a decision moved on during the
     * read.
     */
    private suspend fun readNewest(): Pair<RepositoryResult<SempApprovalList>?, SempApproval?> {
        val before = decisionSteps
        val read = coroutineScope {
            val opened = opening?.let { async { guarded { reads.find(it.approvalId, it.spaceId) } } }
            val page = guarded { reads.list(state.value.tab == SempApprovalsTab.PENDING, null) }
            page to (opened?.await() as? RepositoryResult.Content)?.value
        }
        currentCoroutineContext().ensureActive()
        return if (before == decisionSteps) read else readNewest()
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
        recount()
        loadJob = viewModelScope.launch {
            val (page, first) = readNewest()
            (page as? RepositoryResult.Content)?.value?.let { adoptNewest(it, first) }
            readDone()
        }
    }

    /**
     * Puts [page], the newest requests, over the older pages and over what was decided here. The older pages follow it
     * only when it reaches a request shown already and brings no space they were read without; otherwise there may be
     * requests in between, and the list goes on from [page]. The request the queue opened with stays the first, as
     * [opened] when it was read again, and what is shown of a space that could not be read this time stays. The older
     * requests of a space the person owns no more go.
     */
    private fun adoptNewest(page: SempApprovalList, opened: SempApproval?) {
        val shown = state.value.items.associateBy { it.id }
        val firstId = opening?.approvalId
        val rows = (listOfNotNull(opened) + page.rows).toItems().map { it.readAfter(shown[it.id]) }
        val ids = rows.map { it.id }.toSet()
        val listed = page.rows.filter { it.id != firstId }
        val oldest = page.rows.lastOrNull()?.listedAt
        val isWhole = page.readSpaces.orEmpty().all { it in listedSpaces }
        val followsOn = page.next != null && isWhole && listed.any { it.id in shown }
        val waits = state.value.tab == SempApprovalsTab.PENDING
        fun SempApprovalItem.isOlder() = followsOn && oldest != null && place() <= oldest && page.covers(spaceId)
        val kept = state.value.items.filter { item ->
            val decidedHere = waits && item.decision != SempDecisionState.PENDING
            item.id !in ids && (item.isOlder() || decidedHere || item.id == firstId || page.isUnread(item.spaceId))
        }
        // What is kept without the older pages was decided here, and the list goes on where [page] ends.
        if (kept.none { it.id != firstId && it.isOlder() }) {
            cursor = page.next
            listedSpaces = page.readSpaces.orEmpty()
        } else {
            // A space this page does not have may have newer requests, which the older pages would never bring.
            listedSpaces = listedSpaces intersect page.readSpaces.orEmpty()
        }
        unavailable = page.unavailableSpaces
        update {
            it.copy(
                items = (rows + kept).inOrder(),
                hasMore = cursor != null,
                unavailableSpaces = unavailable.map { space -> space.name },
            )
        }
    }

    /** The request the queue opened with, and below it the others, newest first. */
    private fun List<SempApprovalItem>.inOrder(): List<SempApprovalItem> {
        val (first, others) = partition { it.id == opening?.approvalId }
        return first + others.sortedByDescending { it.place() }
    }

    private fun SempApprovalItem.place(): String = listedAt[id] ?: requestedAt

    /** The requests as the list shows them; one that is there twice, because the list opened with it, is shown once. */
    private fun List<SempApproval>.toItems(): List<SempApprovalItem> = distinctBy { it.id }.map { row ->
        listedAt[row.id] = row.listedAt
        row.toItem()
    }

    /** Reads the page after the rows shown. A read of the list that still runs may move its end, so it comes first. */
    private fun loadMore() {
        if (cursor == null) return
        if (moreJob?.isActive == true || state.value.phase != SempApprovalsPhase.READY) return
        update { it.copy(loadingMore = true) }
        moreJob = viewModelScope.launch {
            loadJob?.join()
            val next = cursor.takeIf { state.value.phase == SempApprovalsPhase.READY }
            val result = next?.let { guarded { reads.list(state.value.tab == SempApprovalsTab.PENDING, it) } }
            currentCoroutineContext().ensureActive()
            if (result is RepositoryResult.Content) {
                cursor = result.value.next
                unavailable = (unavailable + result.value.unavailableSpaces).distinct()
                listedSpaces -= result.value.unavailableSpaces.map { it.id }.toSet()
                update {
                    it.copy(
                        items = (it.items + result.value.rows.toItems()).distinctBy { item -> item.id }.inOrder(),
                        hasMore = cursor != null,
                        unavailableSpaces = unavailable.map { space -> space.name },
                    )
                }
            }
            update { it.copy(loadingMore = false) }
        }
    }

    /**
     * A read under way may still bring the space, so it is made again; [ListSempApprovals] leaves a lost space out. A
     * list that is shown already stays meanwhile.
     */
    private fun dropSpace(spaceId: String) {
        if (opening?.spaceId == spaceId) opening = null
        decisions.stopOf(spaceId)
        unavailable = unavailable.filterNot { it.id == spaceId }
        listedSpaces -= spaceId
        update { current ->
            current.copy(
                items = current.items.filterNot { it.spaceId == spaceId },
                unavailableSpaces = unavailable.map { it.name },
            )
        }
        if (loadJob?.isActive == true) {
            loadJob?.cancel()
            loadJob = null
            return refresh()
        }
        val continues = moreJob?.isActive == true || state.value.items.isEmpty()
        moreJob?.cancel()
        if (continues) loadMore()
        recount()
    }

    /** Reads the number of waiting requests; a count under way is older and is not shown any more. */
    private fun recount() {
        countJob?.cancel()
        countJob = viewModelScope.launch {
            counts.newest()?.let { waiting -> update { it.copy(pendingCount = waiting) } }
        }
    }

    private fun decide(approvalId: String, approve: Boolean) {
        val item = item(approvalId) ?: return
        decisions.start(item) {
            var last: SempApprovalUpdate? = null
            approvalFlow.run(approvalId, item.spaceId, approve) { change ->
                update { current ->
                    current.copy(items = current.items.map { if (it.id == approvalId) it.after(change) else it })
                }
                if (change != last) decisionSteps += 1
                last = change
                // A decision changes at once how many wait.
                if (change !is SempApprovalUpdate.Deciding) recount()
            }
        }
    }
}
