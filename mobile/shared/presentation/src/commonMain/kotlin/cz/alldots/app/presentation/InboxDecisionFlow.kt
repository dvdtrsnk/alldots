package cz.alldots.app.presentation

import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxDecided
import cz.alldots.app.domain.InboxOutcome
import cz.alldots.app.domain.InboxSpaceConfirmation
import cz.alldots.app.domain.InboxSpaceProject
import cz.alldots.app.domain.InboxSpaceReopening
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock

/**
 * The decisions on the top card: approve it, discard it, take the last decision back, and ask Semp to compute a card
 * again or to return it to its own proposal. A decision waits for the writes before it and then goes to the server on
 * the card they left; the card leaves the stack only when the server has taken the decision. An approval into a space
 * goes out only while the card still has the destination it was approved with, and why the server refused it is said on
 * the card, which stays.
 */
internal class InboxDecisionFlow(private val context: InboxFlowContext) {
    private val model = context.model

    fun handle(action: InboxAction) {
        when (action) {
            InboxAction.Approve -> decide(approve = true)
            InboxAction.Reject -> decide(approve = false)
            InboxAction.Undo -> undo()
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
        val top = model.cards.firstOrNull() ?: return
        if (context.host.state.busy) return
        val destination = model.destinations[top.id]
        if (approve && destination != null) {
            confirm(top.id, destination)
            return
        }
        start()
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

    private fun start() = context.render {
        it.copy(busy = true, problem = null, problemFailure = null, changedItem = null, kept = emptyList())
    }

    /** Approves the card [cardId] into [destination]. */
    private fun confirm(cardId: String, destination: InboxDestination) {
        model.confirming = cardId
        model.refusals.remove(cardId)
        model.picking = null
        start()
        context.host.scope.launch {
            model.lock.withLock {
                val card = model.card(cardId)
                val stands = model.confirming == cardId && model.destinations[cardId] == destination
                val project = InboxSpaceProject(destination.spaceId, destination.project.id)
                val answer = if (card == null || !stands) {
                    null
                } else {
                    answer { context.deps.spaces.confirm(card, model.answersOf(cardId), project) }
                }
                context.host.scope.ensureActive()
                model.confirming = null
                when (answer) {
                    null -> context.render { it.copy(busy = false) }
                    is Answer.Rejected -> context.failed(InboxProblem.DECISION, answer.kind)
                    is Answer.Done -> confirmed(cardId, answer.value)
                }
            }
        }
    }

    private fun confirmed(cardId: String, confirmation: InboxSpaceConfirmation) = when (confirmation) {
        is InboxSpaceConfirmation.Confirmed ->
            decided(cardId, approved = true, InboxDecided(confirmation.outcome), inSpace = true)
        is InboxSpaceConfirmation.Refused -> {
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
        context.render { it.copy(busy = false, result = shown?.toResult()) }
    }

    private fun InboxOutcome.toResult() = InboxResultState(
        label = label,
        databaseKey = databaseKey,
        itemId = itemId,
        spaceId = spaceId,
        spaceName = model.spaces.firstOrNull { it.id == spaceId }?.name,
    )

    private fun undo() {
        val last = model.decisions.lastOrNull() ?: return
        if (context.host.state.busy) return
        start()
        context.render { it.copy(result = null) }
        context.host.scope.launch {
            val answer = model.lock.withLock { answer { reopen(last) } }
            context.host.scope.ensureActive()
            when (answer) {
                is Answer.Rejected -> context.failed(InboxProblem.UNDO, answer.kind)
                is Answer.Done -> reopened(last, answer.value)
            }
        }
    }

    private suspend fun reopen(decision: InboxDecision): RepositoryResult<InboxSpaceReopening> =
        if (decision.inSpace) {
            context.deps.spaces.reopen(decision.cardId)
        } else {
            context.deps.decisions.reopen(decision.cardId).map { InboxSpaceReopening.Reopened(emptyList()) }
        }

    private fun reopened(decision: InboxDecision, reopening: InboxSpaceReopening) = when (reopening) {
        is InboxSpaceReopening.ItemChanged -> context.render {
            it.copy(busy = false, problem = InboxProblem.UNDO, changedItem = reopening.label)
        }
        is InboxSpaceReopening.Reopened -> {
            model.decisions.remove(decision)
            if (decision.approved) model.handled -= 1 else model.dropped -= 1
            context.render { it.copy(busy = false, kept = reopening.kept) }
            context.reload()
        }
    }

    private fun recompute(cardId: String) {
        val card = model.editable(cardId) ?: return
        context.host.scope.launch {
            val answer = model.lock.withLock { answer { context.deps.repository.recompute(card) } }
            context.host.scope.ensureActive()
            when (answer) {
                is Answer.Rejected -> context.failed(InboxProblem.RECOMPUTE, answer.kind)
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
                    is Answer.Rejected -> context.failed(InboxProblem.EDIT, answer.kind)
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
