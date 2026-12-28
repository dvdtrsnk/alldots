package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CountSempApprovals
import cz.alldots.app.domain.ListSempApprovals
import cz.alldots.app.domain.ListSempThreads
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApprovalList
import cz.alldots.app.domain.SempPreview
import cz.alldots.app.domain.SempThreadKind
import cz.alldots.app.domain.SempThreadRow
import cz.alldots.app.domain.SempThreadsPage
import cz.alldots.app.domain.SempThreadsQuery
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

enum class SempChatsPhase { LOADING, READY, ERROR }

/** Which threads the history lists: everything, the person's own chats (with the Inbox item threads), or the tasks. */
enum class SempChatsFilter { ALL, CHATS, TICKS }

/** One thread of the history. A chat the server has not titled yet has no [title]; the preview stands in for it. */
data class SempChatRow(
    val id: String,
    val type: SempThreadType,
    val title: String?,
    val previewText: String?,
    val previewSystemKey: String?,
    val lastActivityAt: String,
    val waiting: Boolean,
    val projectName: String?,
    val subjectInboxItemId: String?,
)

data class SempChatsState(
    val phase: SempChatsPhase = SempChatsPhase.LOADING,
    val failure: FailureKind? = null,
    val query: String = "",
    val filter: SempChatsFilter = SempChatsFilter.ALL,
    val rows: List<SempChatRow> = emptyList(),
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    val approvals: List<SempApprovalItem> = emptyList(),
    val approvalCount: Int = 0,
)

sealed interface SempChatsAction {
    data object Retry : SempChatsAction

    /**
     * Reads the newest chats and the waiting requests again behind the list, for a list that comes back to the front or
     * whose chat has moved on. The pages already read stay, and so does the whole list when the read fails.
     */
    data object Refresh : SempChatsAction

    data class SetQuery(val text: String) : SempChatsAction

    data class SetFilter(val filter: SempChatsFilter) : SempChatsAction

    data object LoadMore : SempChatsAction

    data class Decide(val approvalId: String, val approve: Boolean) : SempChatsAction

    data class OpenThread(val threadId: String) : SempChatsAction

    data object OpenApprovals : SempChatsAction

    data object OpenNewChat : SempChatsAction
}

sealed interface SempChatsEffect {
    data class OpenThread(val row: SempChatRow) : SempChatsEffect

    data object OpenApprovals : SempChatsEffect

    data object OpenNewChat : SempChatsEffect
}

private const val DEBOUNCE_MILLIS = 300L
private const val SHOWN_APPROVALS = 3

/** What the history reads. */
internal class SempChatsReads(
    val threads: ListSempThreads,
    val approvals: ListSempApprovals,
    val count: CountSempApprovals
)

/**
 * The history of chats and automatic-task threads, searched and filtered by the server, and the newest of the approval
 * requests that wait for a decision, the person's own and those of the spaces they own, which can be decided here and
 * are read again after each of [approvalChanges]. The requests of a space [lostSpaces] names leave the screen at once,
 * their decisions are not followed any more, and the screen is read again.
 */
@Suppress("TooManyFunctions") // The one owner of both lists: each way they are read and decided is a function.
class SempChatsViewModel internal constructor(
    private val reads: SempChatsReads,
    private val approvalFlow: SempApprovalFlow,
    lostSpaces: Flow<String> = emptyFlow(),
    approvalChanges: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<SempChatsState, SempChatsAction, SempChatsEffect>(SempChatsState()) {
    private val counts = SempApprovalCounts(reads.count)
    private var loadJob: Job? = null
    private var moreJob: Job? = null
    private var approvalsJob: Job? = null
    private var cursor: String? = null
    private val decisions = SempDecisions(viewModelScope)

    /** A refresh asked for while the list was being read, which runs after it. */
    private var refreshesAgain = false

    /** A read of the requests asked for while the list was being read, which runs after it. */
    private var approvalsAgain = false

    /** How often a decision moved on; requests whose read began before it last did are what was before the decision. */
    private var decisionSteps = 0

    init {
        viewModelScope.launch { lostSpaces.collect(::dropSpace) }
        load(wait = false)
        reloadOnChanges(approvalChanges) {
            if (loadJob?.isActive == true) approvalsAgain = true else readApprovals()
        }
    }

    override fun onAction(action: SempChatsAction) {
        if (isClosed) return
        when (action) {
            SempChatsAction.Retry -> load(wait = false)
            SempChatsAction.Refresh -> refresh()
            is SempChatsAction.SetQuery -> {
                update { it.copy(query = action.text) }
                load(wait = true)
            }
            is SempChatsAction.SetFilter -> {
                update { it.copy(filter = action.filter) }
                load(wait = false)
            }
            SempChatsAction.LoadMore -> loadMore()
            is SempChatsAction.Decide -> decide(action.approvalId, action.approve)
            is SempChatsAction.OpenThread ->
                state.value.rows.firstOrNull { it.id == action.threadId }?.let { emit(SempChatsEffect.OpenThread(it)) }
            SempChatsAction.OpenApprovals -> emit(SempChatsEffect.OpenApprovals)
            SempChatsAction.OpenNewChat -> emit(SempChatsEffect.OpenNewChat)
        }
    }

    private fun query(from: String?): SempThreadsQuery = SempThreadsQuery(
        kinds = when (state.value.filter) {
            SempChatsFilter.ALL -> setOf(SempThreadKind.CHAT, SempThreadKind.ITEM, SempThreadKind.TICK)
            SempChatsFilter.CHATS -> setOf(SempThreadKind.CHAT, SempThreadKind.ITEM)
            SempChatsFilter.TICKS -> setOf(SempThreadKind.TICK)
        },
        search = state.value.query,
        cursor = from,
    )

    private fun load(wait: Boolean) {
        loadJob?.cancel()
        moreJob?.cancel()
        approvalsJob?.cancel()
        update {
            it.copy(
                phase = if (it.phase == SempChatsPhase.READY) it.phase else SempChatsPhase.LOADING,
                failure = null,
                loadingMore = false,
            )
        }
        loadJob = viewModelScope.launch {
            if (wait) delay(DEBOUNCE_MILLIS)
            val threads = guarded { reads.threads(query(null)) }
            val waiting = readWaiting()
            when (threads) {
                is RepositoryResult.Content -> {
                    cursor = threads.value.nextCursor
                    update {
                        it.copy(
                            phase = SempChatsPhase.READY,
                            rows = threads.value.rows.map { row -> row.toChatRow() },
                            hasMore = cursor != null,
                        )
                    }
                    adopt(waiting)
                }
                is RepositoryResult.Failure -> update { it.copy(phase = SempChatsPhase.ERROR, failure = threads.kind) }
                null -> update { it.copy(phase = SempChatsPhase.ERROR, failure = null) }
            }
            readDone()
        }
    }

    /** Runs the refresh that was asked for during the read that just ended. */
    private fun readDone() {
        loadJob = null
        when {
            refreshesAgain -> refresh()
            approvalsAgain -> readApprovals()
        }
    }

    private fun refresh() {
        refreshesAgain = false
        if (state.value.phase != SempChatsPhase.READY) return load(wait = false)
        if (loadJob?.isActive == true) {
            refreshesAgain = true
            return
        }
        moreJob?.cancel()
        approvalsJob?.cancel()
        approvalsAgain = false
        update { it.copy(loadingMore = false) }
        loadJob = viewModelScope.launch {
            val threads = guarded { reads.threads(query(null)) }
            val waiting = readWaiting()
            (threads as? RepositoryResult.Content)?.value?.let(::adoptNewest)
            adopt(waiting)
            readDone()
        }
    }

    /** Reads the waiting requests again, without the chats. */
    private fun readApprovals() {
        approvalsAgain = false
        approvalsJob?.cancel()
        approvalsJob = viewModelScope.launch {
            val waiting = readWaiting()
            if (state.value.phase == SempChatsPhase.READY) adopt(waiting)
        }
    }

    /** The waiting requests and how many there are, read again when a decision moved on during the read. */
    private suspend fun readWaiting(): Pair<RepositoryResult<SempApprovalList>?, SempApprovalCount?> {
        while (true) {
            val before = decisionSteps
            val page = guarded { reads.approvals(true, null) }
            val count = counts.read()
            currentCoroutineContext().ensureActive()
            if (before == decisionSteps) return page to count
        }
    }

    /** Shows what was read of the requests; what could not be read stays as it is. */
    private fun adopt(waiting: Pair<RepositoryResult<SempApprovalList>?, SempApprovalCount?>) {
        val (read, count) = waiting
        val page = (read as? RepositoryResult.Content)?.value
        val decided = decisions.underWay
        val approvalCount = counts.take(count)
        update {
            it.copy(
                approvals = page?.waiting(it.approvals, decided) ?: it.approvals,
                approvalCount = approvalCount ?: it.approvalCount,
            )
        }
    }

    /**
     * Puts [page], the newest chats, over the older pages the list has read already. They follow it only when it reaches
     * a chat that has not moved since; otherwise there may be chats in between, and the list goes on from [page].
     */
    private fun adoptNewest(page: SempThreadsPage) {
        val newest = page.rows.map { row -> row.toChatRow() }
        val ids = newest.map { it.id }.toSet()
        val shown = state.value.rows.associate { it.id to it.lastActivityAt }
        val reachesShown = newest.any { shown[it.id] == it.lastActivityAt }
        val oldest = newest.lastOrNull()?.lastActivityAt
        val older = if (page.nextCursor == null || oldest == null || !reachesShown) {
            emptyList()
        } else {
            state.value.rows.filter { it.id !in ids && it.lastActivityAt <= oldest }
        }
        if (older.isEmpty()) cursor = page.nextCursor
        update { it.copy(rows = newest + older, hasMore = cursor != null) }
    }

    /** Reads the page after the rows shown. A read of the list that still runs may move its end, so it comes first. */
    private fun loadMore() {
        if (cursor == null) return
        if (moreJob?.isActive == true || state.value.phase != SempChatsPhase.READY) return
        update { it.copy(loadingMore = true) }
        moreJob = viewModelScope.launch {
            loadJob?.join()
            val next = cursor.takeIf { state.value.phase == SempChatsPhase.READY }
            val result = next?.let { guarded { reads.threads(query(next)) } }
            currentCoroutineContext().ensureActive()
            if (result is RepositoryResult.Content) {
                cursor = result.value.nextCursor
                val more = result.value.rows.map { row -> row.toChatRow() }
                update { it.copy(rows = (it.rows + more).distinctBy { row -> row.id }, hasMore = cursor != null) }
            }
            update { it.copy(loadingMore = false) }
        }
    }

    private fun dropSpace(spaceId: String) {
        decisions.stopOf(spaceId)
        update { current -> current.copy(approvals = current.approvals.filterNot { it.spaceId == spaceId }) }
        load(wait = false)
    }

    private fun decide(approvalId: String, approve: Boolean) {
        val item = state.value.approvals.firstOrNull { it.id == approvalId } ?: return
        decisions.start(item, ended = { decided(approvalId) }) {
            var last: SempApprovalUpdate? = null
            approvalFlow.run(approvalId, item.spaceId, approve) { change ->
                update { current ->
                    current.copy(
                        approvals = current.approvals.map { if (it.id == approvalId) it.after(change) else it },
                    )
                }
                if (change != last) decisionSteps += 1
                last = change
                // A decision changes at once how many wait.
                if (change !is SempApprovalUpdate.Deciding) {
                    viewModelScope.launch {
                        counts.newest()?.let { waiting -> update { it.copy(approvalCount = waiting) } }
                    }
                }
            }
        }
    }

    private fun decided(approvalId: String) {
        val settled = state.value.approvals.firstOrNull { it.id == approvalId }?.decision
        if (settled != SempDecisionState.PENDING) refresh()
    }
}

/**
 * The requests to show of [this] page, with the note of a decision the server refused, which [shown] have. Those of
 * [shown] being [decided] stay, because the page lists only what waits and how the decision ends is still to be told,
 * and so do those of a space that could not be read.
 */
private fun SempApprovalList.waiting(shown: List<SempApprovalItem>, decided: Set<String>): List<SempApprovalItem> {
    val before = shown.associateBy { it.id }
    val read = rows.map { row -> row.toItem().readAfter(before[row.id]) }
    val followed = shown.filter { it.id in decided }.map { item -> read.firstOrNull { it.id == item.id } ?: item }
    val unread = shown.filter { isUnread(it.spaceId) }
    val others = (read + unread).filter { row -> followed.none { it.id == row.id } }
        .sortedByDescending { it.requestedAt }
        .take(SHOWN_APPROVALS - followed.size)
    return (followed + others).sortedByDescending { it.requestedAt }
}

private fun SempThreadRow.toChatRow() = SempChatRow(
    id = id,
    type = kind.toType(),
    title = title,
    previewText = preview?.text,
    previewSystemKey = preview?.let(SempPreview::systemKey),
    lastActivityAt = lastActivityAt,
    waiting = hasPendingApproval,
    projectName = projectName,
    subjectInboxItemId = subjectInboxItemId,
)
