package cz.alldots.app.presentation

import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock

/** Asks Semp to compute a card again, or returns the card to Semp's own proposal. */
internal class InboxProposalFlow(private val context: InboxFlowContext) {
    private val model = context.model

    fun handle(action: InboxProposalAction) {
        when (action) {
            is InboxAction.Recompute -> recompute(action.cardId)
            is InboxAction.Reset -> reset(action.cardId)
        }
    }

    private fun recompute(cardId: String) {
        val card = model.editable(cardId) ?: return
        context.host.scope.launch {
            model.lock.withLock {
                val answer = answer { context.deps.repository.recompute(card) }
                context.host.scope.ensureActive()
                when (answer) {
                    is Answer.Rejected -> context.changeFailed(cardId, InboxProblem.RECOMPUTE, answer.kind)
                    is Answer.Done -> context.reload()
                }
            }
        }
    }

    private fun reset(cardId: String) {
        val card = model.editable(cardId) ?: return
        context.host.scope.launch {
            model.lock.withLock {
                val current = model.card(cardId) ?: card
                val answer = answer { context.deps.repository.reset(current) }
                context.host.scope.ensureActive()
                when (answer) {
                    is Answer.Rejected -> context.changeFailed(cardId, InboxProblem.EDIT, answer.kind)
                    is Answer.Done -> {
                        model.replace(answer.value)
                        // The card returns to Semp's proposal, whatever the person picked since.
                        model.destinations.remove(cardId)
                        model.refusals.remove(cardId)
                        model.lookAgain(cardId)
                        model.adoptProposals()
                        context.render()
                    }
                }
            }
        }
    }
}
