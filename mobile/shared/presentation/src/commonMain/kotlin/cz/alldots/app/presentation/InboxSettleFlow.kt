package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.InboxAnswers
import cz.alldots.app.domain.InboxOutcome
import cz.alldots.app.domain.InboxSpaceConfirmation
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock

/** Finds out how the confirmations into a space ended whose answer did not arrive ([InboxModel.unanswered]). */
internal class InboxSettleFlow(private val context: InboxFlowContext) {
    private val model = context.model

    /**
     * Asks again about each confirmation into a space that got no answer and whose card the server lists no more. It
     * answers a card it confirmed as it is, so the person is told where the card went and can take it back.
     */
    fun settle() {
        val gone = model.unanswered.filterKeys { model.card(it) == null }
        model.unanswered.keys.removeAll(gone.keys)
        for ((cardId, sent) in gone) {
            context.host.scope.launch {
                val answer = model.lock.withLock {
                    answer { context.deps.spaces.confirm(sent.card, InboxAnswers(), sent.destination.target()) }
                }
                context.host.scope.ensureActive()
                when (answer) {
                    is Answer.Rejected -> if (answer.kind.leavesOpen()) model.unanswered[cardId] = sent
                    is Answer.Done ->
                        (answer.value as? InboxSpaceConfirmation.Confirmed)?.let { settled(cardId, it.outcome) }
                }
            }
        }
    }

    private fun settled(cardId: String, outcome: InboxOutcome?) {
        model.decisions.addLast(InboxDecision(cardId, approved = true, inSpace = true))
        model.handled += 1
        context.render {
            val told = if (it.problem == InboxProblem.DECISION) it.copy(problem = null, problemFailure = null) else it
            told.copy(result = outcome?.toResult(model.spaces))
        }
    }
}

/** Whether a decision that failed with this kind may still have been carried out: no answer that can be read came. */
internal fun FailureKind?.leavesOpen(): Boolean = when (this) {
    null, FailureKind.UNAVAILABLE, FailureKind.INVALID_DATA -> true
    FailureKind.UNAUTHORIZED, FailureKind.NOT_FOUND, FailureKind.REJECTED -> false
}
