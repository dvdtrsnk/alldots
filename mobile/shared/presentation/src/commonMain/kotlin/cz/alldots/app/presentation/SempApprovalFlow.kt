package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.DecideSempApproval
import cz.alldots.app.domain.GetSempApproval
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive

/** What happened to a request while it was being decided. */
internal sealed interface SempApprovalUpdate {
    /** The decision is on its way. */
    data class Deciding(val approve: Boolean) : SempApprovalUpdate

    /** The device has taken the decision and sends it to the server behind. */
    data class Taken(val approve: Boolean) : SempApprovalUpdate

    /** The server answered with the request as it stands. */
    data class Answered(val item: SempApprovalItem) : SempApprovalUpdate

    /** The decision did not go through; [kind] is `null` for an unexpected failure. */
    data class Failed(val kind: FailureKind?) : SempApprovalUpdate
}

private const val SETTLE_POLL_MILLIS = 1_500L
private const val SETTLE_MAX_POLLS = 20

/** How often a rejection the device has taken is read again: it is final, unless the server refuses it. */
private const val REJECTED_POLLS = 3

/**
 * Decides one request and then watches it until it was carried out: an approved request is queued first, and the
 * server runs it a moment later, so the answer is read again until it is no longer queued (or a bounded number of
 * times). A decision the device has taken is read again too: until the server has it, a read shows it as taken, so one
 * that says "pending" means the server refused it. Every step is reported to [publish], so the screen shows "deciding",
 * "carrying out" and the result.
 */
internal class SempApprovalFlow(private val decide: DecideSempApproval, private val get: GetSempApproval) {

    suspend fun run(approvalId: String, approve: Boolean, publish: (SempApprovalUpdate) -> Unit) {
        publish(SempApprovalUpdate.Deciding(approve))
        val answer = guarded { decide(approvalId, approve) }
        currentCoroutineContext().ensureActive()
        val item = when (val result = answer) {
            is RepositoryResult.Content -> result.value?.toItem()
            is RepositoryResult.Failure -> return publish(SempApprovalUpdate.Failed(result.kind))
            null -> return publish(SempApprovalUpdate.Failed(null))
        }
        publish(item?.let(SempApprovalUpdate::Answered) ?: SempApprovalUpdate.Taken(approve))
        settle(approvalId, isTaken = item == null, item?.decision ?: takenAs(approve), publish)
    }

    private suspend fun settle(
        approvalId: String,
        isTaken: Boolean,
        from: SempDecisionState,
        publish: (SempApprovalUpdate) -> Unit,
    ) {
        var decision = from
        val limit = if (decision == SempDecisionState.REJECTED && isTaken) REJECTED_POLLS else SETTLE_MAX_POLLS
        var polls = 0
        while (polls < limit && (decision == SempDecisionState.QUEUED || limit == REJECTED_POLLS)) {
            delay(SETTLE_POLL_MILLIS)
            polls++
            val next = (guarded { get(approvalId) } as? RepositoryResult.Content)?.value?.toItem()
            currentCoroutineContext().ensureActive()
            when {
                next == null -> Unit
                next.decision == SempDecisionState.PENDING ->
                    return publish(SempApprovalUpdate.Failed(FailureKind.REJECTED))
                else -> {
                    decision = next.decision
                    publish(SempApprovalUpdate.Answered(next))
                }
            }
        }
    }
}

private fun takenAs(approve: Boolean) = if (approve) SempDecisionState.QUEUED else SempDecisionState.REJECTED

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

/** Applies [update] to [item]: a decision in flight, the answer of the server, or a failure back to pending. */
internal fun SempApprovalItem.after(update: SempApprovalUpdate): SempApprovalItem = when (update) {
    is SempApprovalUpdate.Deciding -> copy(
        decision = if (update.approve) SempDecisionState.APPROVING else SempDecisionState.REJECTING,
        decisionFailed = false,
        decisionFailure = null,
    )
    is SempApprovalUpdate.Taken -> copy(
        decision = takenAs(update.approve),
    )
    is SempApprovalUpdate.Answered -> update.item
    is SempApprovalUpdate.Failed -> copy(
        decision = SempDecisionState.PENDING,
        decisionFailed = true,
        decisionFailure = update.kind,
    )
}
