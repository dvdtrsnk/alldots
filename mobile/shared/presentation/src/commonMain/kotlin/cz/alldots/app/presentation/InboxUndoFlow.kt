package cz.alldots.app.presentation

import cz.alldots.app.domain.InboxSpaceReopening
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock

/**
 * The undo of the last decision, which returns its card to the stack. The items of an approval into a space are taken
 * back at the server; the ones that stay there and the one a member changed are named.
 */
internal class InboxUndoFlow(private val context: InboxFlowContext) {
    private val model = context.model

    /** Takes the last decision back, unless it is final. */
    fun undo() {
        val last = model.decisions.lastOrNull()?.takeIf { model.canUndo && !context.host.state.busy } ?: return
        context.start()
        context.render { it.copy(result = null) }
        context.host.scope.launch {
            model.lock.withLock {
                val answer = answer { reopen(last) }
                context.host.scope.ensureActive()
                when (answer) {
                    is Answer.Rejected -> context.failed(InboxProblem.UNDO, answer.kind)
                    is Answer.Done -> reopened(last, answer.value)
                }
            }
        }
    }

    private suspend fun reopen(decision: InboxDecision): RepositoryResult<InboxSpaceReopening> =
        if (decision.inSpace) {
            context.deps.spaces.reopen(decision.cardId)
        } else {
            context.deps.decide.reopen(decision.cardId).map { InboxSpaceReopening.Reopened(emptyList()) }
        }

    private fun reopened(decision: InboxDecision, reopening: InboxSpaceReopening) = when (reopening) {
        is InboxSpaceReopening.ItemChanged -> context.ended {
            it.copy(problem = InboxProblem.UNDO, changedItem = reopening.label)
        }
        is InboxSpaceReopening.Reopened -> {
            if (model.decisions.removeAll { it.cardId == decision.cardId }) {
                if (decision.approved) model.handled -= 1 else model.dropped -= 1
            }
            context.ended { it.copy(kept = reopening.kept) }
            context.reload()
        }
    }
}
