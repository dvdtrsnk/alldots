package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.DecideInboxCard
import cz.alldots.app.domain.EditInboxCard
import cz.alldots.app.domain.InboxRepository
import cz.alldots.app.domain.InboxSpaces
import cz.alldots.app.domain.LoadInbox
import cz.alldots.app.domain.OpenInboxAttachment

/** What the Inbox needs from the domain; the factory of the ViewModel builds it. */
internal class InboxDependencies(
    val load: LoadInbox,
    val edit: EditInboxCard,
    val decide: DecideInboxCard,
    val repository: InboxRepository,
    val openAttachment: OpenInboxAttachment,
    val spaces: InboxSpaces,
)

/**
 * What the flows of the Inbox share: the host (state and effects of the ViewModel), the model, the dependencies, and
 * the two things a flow asks of the screen, to show the model again and to read the stack again.
 */
internal class InboxFlowContext(
    val host: FlowHost<InboxState, InboxEffect>,
    val model: InboxModel,
    val deps: InboxDependencies,
    val reload: () -> Unit,
) {
    /** Shows what the model holds; the rest of the state (phase, toast, problem) is the flows' to set. */
    fun render(change: (InboxState) -> InboxState = { it }) = host.update {
        change(
            it.copy(
                cards = model.cardStates(),
                picker = model.pickerState(),
                canUndo = model.decisions.isNotEmpty(),
                handled = model.handled,
                dropped = model.dropped,
                destinations = model.destinationPicker(),
            ),
        )
    }

    /** A decision goes out: the Inbox is busy, and what the one before it left to say goes away. */
    fun start() = render {
        it.copy(busy = true, problem = null, problemFailure = null, changedItem = null, kept = emptyList())
    }

    /**
     * A write failed: say so, and read the stack again, because the card may not be what the screen shows. The Inbox
     * stays busy with a confirmation into a space that still waits.
     */
    fun failed(problem: InboxProblem, kind: FailureKind?) {
        render {
            it.copy(
                problem = problem,
                problemFailure = kind,
                changedItem = null,
                busy = model.confirming != null,
            )
        }
        reload()
    }

    /**
     * A change of the card [cardId] failed, so the card is not what the person approved: a confirmation of it into a
     * space that waits behind the change is not sent.
     */
    fun changeFailed(cardId: String, problem: InboxProblem, kind: FailureKind?) {
        if (model.confirming == cardId) model.confirming = null
        failed(problem, kind)
    }
}
