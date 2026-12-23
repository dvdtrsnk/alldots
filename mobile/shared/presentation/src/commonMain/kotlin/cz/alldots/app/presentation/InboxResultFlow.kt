package cz.alldots.app.presentation

import cz.alldots.app.domain.InboxOutcome
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** The notice about what an approval wrote: found once the server has it, opened or dismissed. */
internal class InboxResultFlow(private val context: InboxFlowContext) {
    private val model = context.model

    fun handle(action: InboxAction) {
        when (action) {
            is InboxAction.FindResult -> find(action.cardId)
            InboxAction.OpenResult -> open()
            InboxAction.DismissResult -> context.render { it.copy(result = null) }
            else -> Unit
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
            if (found != null && isLast() && !context.host.state.busy) {
                // The server had confirmed the card into a space before this approval, so Undo is the space's too.
                if (found.spaceId != null) model.decisions.addLast(model.decisions.removeLast().copy(inSpace = true))
                context.render { it.copy(result = found.toResult(model.spaces)) }
            }
        }
    }

    private fun open() {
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
