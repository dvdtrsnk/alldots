package cz.alldots.app.presentation

import cz.alldots.app.domain.InboxOutcome
import cz.alldots.app.domain.SharedProject
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** The notice about what an approval wrote: found once the server has it, opened or dismissed. */
internal class InboxResultFlow(private val context: InboxFlowContext) {
    private val model = context.model

    fun handle(action: InboxResultAction) {
        when (action) {
            is InboxAction.FindResult -> find(action.cardId)
            InboxAction.OpenResult -> open()
            InboxAction.DismissResult -> context.render { it.copy(result = null) }
        }
    }

    private fun find(cardId: String) {
        fun isLast() = model.decisions.lastOrNull()?.let { it.cardId == cardId && it.approved } == true
        if (!isLast()) return
        context.host.scope.launch {
            val answer = answer { context.deps.decide.outcome(cardId) }
            context.host.scope.ensureActive()
            // Without an answer the approval stays what it was, taken; there is only nothing to show.
            val found = (answer as? Answer.Done)?.value
            // The server had confirmed the card into a space before this approval.
            if (found?.spaceId != null) model.wentIntoSpace(cardId)
            if (found != null && isLast() && !context.host.state.busy) {
                context.render { it.copy(result = found.toResult(model.owned)) }
            }
        }
    }

    private fun open() {
        val result = context.host.state.result
        result?.itemId?.let { context.host.emit(InboxEffect.OpenItem(result.databaseKey, it, result.spaceId)) }
        context.render { it.copy(result = null) }
    }
}

/** What the notice after an approval shows; [owned] name the shared project it went into. */
internal fun InboxOutcome.toResult(owned: List<SharedProject>) = InboxResultState(
    label = label,
    databaseKey = databaseKey,
    itemId = itemId,
    spaceId = spaceId,
    spaceName = owned.firstOrNull { it.space.id == spaceId }?.name,
)
