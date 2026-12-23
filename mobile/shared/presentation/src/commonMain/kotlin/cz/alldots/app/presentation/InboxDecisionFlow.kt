package cz.alldots.app.presentation

import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxDecided
import cz.alldots.app.domain.InboxOutcome
import cz.alldots.app.domain.InboxSpaceConfirmation
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock

/**
 * The decisions on the top card: approve it, discard it, and ask Semp to compute a card again or to return it to its
 * own proposal. A decision waits for the writes before it and then goes to the server on
 * the card they left; the card leaves the stack only when the server has taken the decision. An approval into a space
 * goes out only while the card still has the destination it was approved with, and why the server refused it is said on
 * the card, which stays. When its answer does not arrive the server may still have carried it out, so the next approval
 * of that card waits for the server's answer too, a personal one included, and [InboxSettleFlow] asks again once the
 * card left the stack.
 */
internal class InboxDecisionFlow(private val context: InboxFlowContext) {
    private val model = context.model

    fun handle(action: InboxAction) {
        when (action) {
            InboxAction.Approve -> decide(approve = true)
            InboxAction.Reject -> decide(approve = false)
            is InboxAction.Recompute -> recompute(action.cardId)
            is InboxAction.Reset -> reset(action.cardId)
            InboxAction.OpenResult -> openResult()
            InboxAction.DismissResult -> context.render { it.copy(result = null) }
            InboxAction.DismissProblem ->
                context.render { it.copy(problem = null, problemFailure = null, changedItem = null) }
            InboxAction.DismissKept -> context.render { it.copy(kept = emptyList()) }
            else -> Unit
        }
    }

    private fun decide(approve: Boolean) {
        val top = model.cards.firstOrNull()?.takeUnless { context.host.state.busy } ?: return
        val destination = model.destinations[top.id]
        if (approve) model.refusals.remove(top.id)
        if (approve && (destination != null || top.id in model.unanswered)) {
            confirm(top.id, destination)
            return
        }
        context.start()
        context.host.scope.launch {
            model.lock.withLock {
                val card = model.card(top.id)
                val answer = if (card == null) null else answer { send(card, approve) }
                context.host.scope.ensureActive()
                when (answer) {
                    null -> context.render { it.copy(busy = false) }
                    is Answer.Rejected -> context.failed(InboxProblem.DECISION, answer.kind)
                    is Answer.Done -> decided(top.id, approve, answer.value)
                }
            }
        }
    }

    /** Approves the card [cardId] into [destination], or into the personal tenant without one, at the server. */
    private fun confirm(cardId: String, destination: InboxDestination?) {
        model.confirming = cardId
        model.picking = null
        context.start()
        context.host.scope.launch {
            model.lock.withLock {
                val card = model.card(cardId)
                val answer = when {
                    card == null || model.confirming != cardId -> null
                    model.destinations[cardId] != destination ->
                        Answer.Done(InboxSpaceConfirmation.Refused(InboxSpaceRefusal.NOT_FOUND))
                    else -> answer { context.deps.spaces.confirm(card, model.answersOf(cardId), destination?.target()) }
                }
                context.host.scope.ensureActive()
                model.confirming = null
                when (answer) {
                    null -> context.render { it.copy(busy = false) }
                    is Answer.Rejected -> {
                        if (card != null && destination != null && answer.kind.leavesOpen()) {
                            model.unanswered[cardId] = InboxUnanswered(card, destination)
                        }
                        context.failed(InboxProblem.DECISION, answer.kind)
                    }
                    is Answer.Done -> confirmed(cardId, answer.value, inSpace = destination != null)
                }
            }
        }
    }

    private fun confirmed(cardId: String, confirmation: InboxSpaceConfirmation, inSpace: Boolean) =
        when (confirmation) {
            is InboxSpaceConfirmation.Confirmed ->
                decided(cardId, approved = true, InboxDecided(confirmation.outcome), inSpace)
            is InboxSpaceConfirmation.Refused -> {
                model.unanswered.remove(cardId)
                model.refusals[cardId] = confirmation.refusal
                context.render { it.copy(busy = false) }
                context.reload()
            }
        }

    private suspend fun send(card: InboxCard, approve: Boolean) = if (approve) {
        context.deps.decide.approve(card, model.answersOf(card.id))
    } else {
        context.deps.decide.reject(card)
    }

    private fun decided(cardId: String, approved: Boolean, decided: InboxDecided, inSpace: Boolean = false) {
        if (!decided.removed) {
            // A capture was given its type: it stays, and Semp now computes its proposal.
            context.render { it.copy(busy = false) }
            context.reload()
            return
        }
        model.remove(cardId)
        model.decisions.addLast(InboxDecision(cardId, approved, inSpace || decided.outcome?.spaceId != null))
        if (approved) model.handled += 1 else model.dropped += 1
        val shown = decided.outcome?.takeIf { approved }
        context.render { it.copy(busy = false, result = shown?.toResult(model.spaces)) }
    }

    private fun recompute(cardId: String) {
        val card = model.editable(cardId) ?: return
        context.host.scope.launch {
            val answer = model.lock.withLock { answer { context.deps.repository.recompute(card) } }
            context.host.scope.ensureActive()
            when (answer) {
                is Answer.Rejected -> context.changeFailed(cardId, InboxProblem.RECOMPUTE, answer.kind)
                is Answer.Done -> context.reload()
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
                        context.render()
                    }
                }
            }
        }
    }

    private fun openResult() {
        val result = context.host.state.result
        result?.itemId?.let { context.host.emit(InboxEffect.OpenItem(result.databaseKey, it, result.spaceId)) }
        context.render { it.copy(result = null) }
    }
}

/** What the notice after an approval shows; [spaces] name the space it went into. */
internal fun InboxOutcome.toResult(spaces: List<ShareSpace>) = InboxResultState(
    label = label,
    databaseKey = databaseKey,
    itemId = itemId,
    spaceId = spaceId,
    spaceName = spaces.firstOrNull { it.id == spaceId }?.name,
)
