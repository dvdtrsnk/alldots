package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.DecideSempApproval
import cz.alldots.app.domain.GetSempApproval
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** What happened to a request while it was being decided. */
internal sealed interface SempApprovalUpdate {
    /** The decision is on its way. */
    data class Deciding(val approve: Boolean) : SempApprovalUpdate

    /** The server answered with the request as it stands. */
    data class Answered(val item: SempApprovalItem) : SempApprovalUpdate

    /** The decision did not go through; [kind] is `null` for an unexpected failure. */
    data class Failed(val kind: FailureKind?) : SempApprovalUpdate
}

private const val SETTLE_POLL_MILLIS = 1_500L
private const val SETTLE_MAX_POLLS = 20

/**
 * Decides one request and then watches it until it was carried out: an approved request is queued first, and the
 * server runs it a moment later, so the answer is read again until it is no longer queued (or a bounded number of
 * times). Every step is reported to [publish], so the screen shows "deciding", "carrying out" and the result.
 */
internal class SempApprovalFlow(private val decide: DecideSempApproval, private val get: GetSempApproval) {

    /** [spaceId] is the space the request belongs to, `null` for a personal one; every request goes to that tenant. */
    suspend fun run(approvalId: String, spaceId: String?, approve: Boolean, publish: (SempApprovalUpdate) -> Unit) {
        publish(SempApprovalUpdate.Deciding(approve))
        val answer = guarded { decide(approvalId, approve, spaceId) }
        currentCoroutineContext().ensureActive()
        var item = when (val result = answer) {
            is RepositoryResult.Content -> result.value.toItem()
            is RepositoryResult.Failure -> return publish(SempApprovalUpdate.Failed(result.kind))
            null -> return publish(SempApprovalUpdate.Failed(null))
        }
        publish(SempApprovalUpdate.Answered(item))
        var polls = 0
        while (item.decision == SempDecisionState.QUEUED && polls < SETTLE_MAX_POLLS) {
            delay(SETTLE_POLL_MILLIS)
            polls++
            val next = (guarded { get.current(approvalId, spaceId) } as? RepositoryResult.Content)?.value?.toItem()
            currentCoroutineContext().ensureActive()
            if (next != null) {
                item = next
                publish(SempApprovalUpdate.Answered(item))
            }
        }
    }
}

/**
 * The decisions under way on one screen, run in [scope]: one at a time for a request, each with the space its request
 * belongs to, so that the decisions of a space the person lost are not followed any more.
 */
internal class SempDecisions(private val scope: CoroutineScope) {
    private class Running(val spaceId: String?, val job: Job)

    private val running = mutableMapOf<String, Running>()

    /** The requests whose decision is still under way. */
    val underWay: Set<String> get() = running.filterValues { it.job.isActive }.keys

    /**
     * Runs [work] for [item], unless a decision of it is still under way, and [ended] once it is not any more, unless
     * the decision was stopped.
     */
    fun start(item: SempApprovalItem, ended: () -> Unit = {}, work: suspend () -> Unit) {
        if (item.id in underWay) return
        running[item.id] = Running(
            item.spaceId,
            scope.launch {
                work()
                running.remove(item.id)
                ended()
            },
        )
    }

    fun stopOf(spaceId: String) = running.values.filter { it.spaceId == spaceId }.forEach { it.job.cancel() }
}

/**
 * The request as it was read again, next to [previous], how the screen showed it: one that still waits keeps the note
 * that the last decision on it failed, one that is being decided stays as it is, and one that was decided and waits
 * again was refused by the server.
 */
internal fun SempApprovalItem.readAfter(previous: SempApprovalItem?): SempApprovalItem = when {
    previous == null || decision != SempDecisionState.PENDING -> this
    previous.decision == SempDecisionState.PENDING ->
        copy(decisionFailed = previous.decisionFailed, decisionFailure = previous.decisionFailure)
    previous.decision == SempDecisionState.APPROVING || previous.decision == SempDecisionState.REJECTING -> previous
    else -> copy(decisionFailed = true, decisionFailure = FailureKind.REJECTED)
}

/**
 * Applies [update] to the request: a decision in flight, the answer of the server, or a failure back to pending. The
 * answer names no space, so the request keeps the one it is shown with.
 */
internal fun SempApprovalItem.after(update: SempApprovalUpdate): SempApprovalItem = when (update) {
    is SempApprovalUpdate.Deciding -> copy(
        decision = if (update.approve) SempDecisionState.APPROVING else SempDecisionState.REJECTING,
        decisionFailed = false,
        decisionFailure = null,
    )
    is SempApprovalUpdate.Answered -> update.item.copy(spaceId = spaceId, spaceName = spaceName)
    is SempApprovalUpdate.Failed -> copy(
        decision = SempDecisionState.PENDING,
        decisionFailed = true,
        decisionFailure = update.kind,
    )
}
