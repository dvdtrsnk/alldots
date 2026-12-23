package cz.alldots.app.presentation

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
     * answers a card it confirmed as it is, so the person is told where the card went and can take it back. Only that or
     * a refusal ends the question: any other failure may have come before the server decided, such as a refused change
     * of something else that waited on the device, so the next read of the stack asks again.
     */
    fun settle() {
        val gone = model.unanswered.filterKeys { model.card(it) == null }
        model.unanswered.keys.removeAll(gone.keys)
        for (sent in gone.values) context.host.scope.launch { model.lock.withLock { ask(sent) } }
    }

    private suspend fun ask(sent: InboxUnanswered) {
        val answer = answer { context.deps.spaces.confirm(sent.card, sent.answers, sent.destination.target()) }
        context.host.scope.ensureActive()
        when (val said = (answer as? Answer.Done)?.value) {
            is InboxSpaceConfirmation.Confirmed -> settled(sent.card.id, said.outcome)
            is InboxSpaceConfirmation.Refused -> Unit
            is InboxSpaceConfirmation.Unanswered, null -> model.unanswered[sent.card.id] = sent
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
