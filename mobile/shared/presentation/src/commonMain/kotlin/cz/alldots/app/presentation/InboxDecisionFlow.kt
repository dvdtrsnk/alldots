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
 * The decisions on the top card: approve it or discard it. A decision waits for the writes before it and then goes to
 * the server on the card they left; the card leaves the stack only when the decision was taken. An approval into a
 * space goes out only while the card still has the destination it was approved with, and why the server refused it is
 * said on the card, which stays. When its answer does not arrive the server may still have carried it out, so the next
 * decision on that card asks the server first, a personal approval and a discard included, and [InboxSettleFlow] asks
 * again once the card left the stack. A personal approval the server does not answer either is then taken like any
 * other, on the device when there is no connection: a server that had already confirmed the card answers it as it is.
 * It refuses to discard such a card, so a discard without its answer fails and the card stays.
 */
internal class InboxDecisionFlow(private val context: InboxFlowContext) {
    private val model = context.model

    fun handle(action: InboxAction) {
        when (action) {
            InboxAction.Approve -> decide(approve = true)
            InboxAction.Reject -> decide(approve = false)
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
        val destination = model.destinations[top.id].takeIf { approve }
        if (approve) model.refusals.remove(top.id)
        if (destination != null || model.mayBeConfirmed(top)) {
            askServer(InboxConfirming(top.id, destination, approve))
            return
        }
        context.start()
        context.host.scope.launch {
            model.lock.withLock {
                val card = model.card(top.id)
                if (card == null) context.ended() else take(card, approve)
            }
        }
    }

    /**
     * Takes the decision within the personal tenant, which a device without a connection keeps for later. It ends
     * [attempt], the approval the server did not answer; until then no reload takes the card off the stack.
     */
    private suspend fun take(card: InboxCard, approve: Boolean, attempt: InboxConfirming? = null) {
        val answer = answer { send(card, approve) }
        context.host.scope.ensureActive()
        if (attempt != null) model.confirming = null
        when (answer) {
            is Answer.Rejected -> context.failed(InboxProblem.DECISION, answer.kind)
            is Answer.Done -> decided(card.id, approve, answer.value)
        }
    }

    /** Takes the decision [attempt] at the server, once the changes before it are written. */
    private fun askServer(attempt: InboxConfirming) {
        model.confirming = attempt
        model.picking = null
        context.start()
        context.host.scope.launch {
            model.lock.withLock {
                val card = model.card(attempt.cardId)
                when {
                    model.confirming !== attempt -> Unit
                    card == null -> {
                        model.confirming = null
                        context.ended()
                    }
                    attempt.approve -> submit(card, attempt)
                    else -> discard(card)
                }
            }
        }
    }

    /** Discards a card the server may have confirmed: it refuses that, and the card then leaves with the next read. */
    private suspend fun discard(card: InboxCard) {
        val answer = answer { context.deps.spaces.reject(card) }
        context.host.scope.ensureActive()
        model.confirming = null
        when (answer) {
            is Answer.Rejected -> context.failed(InboxProblem.DECISION, answer.kind)
            is Answer.Done -> decided(card.id, approved = false, InboxDecided(null))
        }
    }

    /** Approves [card] into the destination of [attempt], or into the personal tenant without one. */
    private suspend fun submit(card: InboxCard, attempt: InboxConfirming) {
        val lost = model.lostDestination(card, attempt)
        if (lost != null) {
            model.confirming = null
            model.refusals[card.id] = lost
            context.ended()
            return
        }
        val answers = model.answersOf(card.id)
        val answer = answer { context.deps.spaces.confirm(card, answers, attempt.destination?.target()) }
        context.host.scope.ensureActive()
        if (attempt.destination == null && (answer as? Answer.Done)?.value is InboxSpaceConfirmation.Unanswered) {
            take(card, approve = true, attempt)
            return
        }
        model.confirming = null
        when (answer) {
            is Answer.Rejected -> context.failed(InboxProblem.DECISION, answer.kind)
            is Answer.Done -> when (val confirmation = answer.value) {
                is InboxSpaceConfirmation.Confirmed -> decided(
                    card.id,
                    approved = true,
                    InboxDecided(confirmation.outcome),
                    inSpace = attempt.destination != null,
                )
                is InboxSpaceConfirmation.Refused -> refused(card.id, confirmation.refusal)
                is InboxSpaceConfirmation.Unanswered -> {
                    attempt.destination?.let { model.unanswered[card.id] = InboxUnanswered(card, answers, it) }
                    context.failed(InboxProblem.DECISION, confirmation.kind)
                }
            }
        }
    }

    private fun refused(cardId: String, refusal: InboxSpaceRefusal) {
        model.unanswered.remove(cardId)
        model.refusals[cardId] = refusal
        context.ended()
        context.reload()
    }

    private suspend fun send(card: InboxCard, approve: Boolean) = if (approve) {
        context.deps.decide.approve(card, model.answersOf(card.id))
    } else {
        context.deps.decide.reject(card)
    }

    private fun decided(cardId: String, approved: Boolean, decided: InboxDecided, inSpace: Boolean = false) {
        if (!decided.removed) {
            // A capture was given its type: it stays, and Semp now computes its proposal.
            context.ended()
            context.reload()
            return
        }
        model.remove(cardId)
        model.decisions.addLast(InboxDecision(cardId, approved, inSpace || decided.outcome?.spaceId != null))
        if (approved) model.handled += 1 else model.dropped += 1
        val shown = decided.outcome?.takeIf { approved }
        context.ended { it.copy(result = shown?.toResult(model.spaces)) }
    }

    private fun openResult() {
        val result = context.host.state.result
        result?.itemId?.let { context.host.emit(InboxEffect.OpenItem(result.databaseKey, it, result.spaceId)) }
        context.render { it.copy(result = null) }
    }
}

/** Why [card] is not sent where [attempt] approved it to go: its destination was taken back meanwhile. */
private fun InboxModel.lostDestination(card: InboxCard, attempt: InboxConfirming): InboxSpaceRefusal? = when {
    destinations[card.id] == attempt.destination -> null
    card.space == null -> InboxSpaceRefusal.NOT_FOR_SPACE
    else -> InboxSpaceRefusal.NOT_FOUND
}

/** What the notice after an approval shows; [spaces] name the space it went into. */
internal fun InboxOutcome.toResult(spaces: List<ShareSpace>) = InboxResultState(
    label = label,
    databaseKey = databaseKey,
    itemId = itemId,
    spaceId = spaceId,
    spaceName = spaces.firstOrNull { it.id == spaceId }?.name,
)
