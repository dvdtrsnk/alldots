package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.domain.InboxAttachment
import cz.alldots.app.domain.InboxCardStatus
import cz.alldots.app.domain.InboxContent
import cz.alldots.app.domain.InboxOrigin
import cz.alldots.app.domain.carrying
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * The Inbox: a stack of cards the person approves, edits or discards. The cards, their fields and what each field
 * allows come from the server and the domain; this decides what the screen shows and passes each action to the flow
 * that owns it. Expected failures are state, cancellation is not; a retry or a refresh supersedes the load before it.
 * While Semp computes a card the stack is read again every few seconds, so that its proposal appears by itself. The
 * spaces a card may go into are read with the stack, except by that repetition, and a space in [lostSpaces] leaves them.
 */
class InboxViewModel internal constructor(
    dependencies: InboxDependencies,
    changes: Flow<Unit> = emptyFlow(),
    lostSpaces: Flow<String> = emptyFlow(),
) : ScreenViewModel<InboxState, InboxAction, InboxEffect>(InboxState()) {
    private val model = InboxModel()
    private val deps = dependencies
    private val context = InboxFlowContext(
        host = FlowHost(viewModelScope, { state.value }, { transform -> update(transform) }, { emit(it) }),
        model = model,
        deps = deps,
        reload = { reload(showWait = false) },
    )
    private val edits = InboxEditFlow(context)
    private val decisions = InboxDecisionFlow(context)
    private val results = InboxResultFlow(context)
    private val proposals = InboxProposalFlow(context)
    private val undo = InboxUndoFlow(context)
    private val unanswered = InboxSettleFlow(context)
    private val options = InboxOptionsFlow(context)
    private val destinations = InboxDestinationFlow(context)
    private val previews = AttachmentPreviews(viewModelScope, deps.openAttachment) { preview ->
        update { it.copy(attachment = preview) }
    }
    private var loadJob: Job? = null
    private var pollJob: Job? = null

    init {
        reloadOnChanges(changes) { onAction(InboxAction.Refresh) }
        viewModelScope.launch { lostSpaces.collect { destinations.drop(it) } }
        reload(showWait = true)
    }

    override fun onAction(action: InboxAction) {
        if (isClosed) return
        when (action) {
            InboxAction.Retry -> reload(showWait = true)
            InboxAction.Refresh -> reload(showWait = state.value.phase != InboxPhase.CONTENT)
            is InboxAction.SetText, is InboxAction.SetFlag, is InboxAction.SetDate, is InboxAction.SetTime,
            is InboxAction.Pick, is InboxAction.Toggle, is InboxAction.SetSecret,
            -> edits.handle(action)
            is InboxAction.OpenPicker, InboxAction.ClosePicker -> options.handle(action)
            is InboxAction.Show -> model.shown = action.cardId
            InboxAction.Approve, InboxAction.Reject, is InboxAction.Decide, InboxAction.DismissProblem,
            InboxAction.DismissKept,
            -> decisions.handle(action)
            is InboxAction.FindResult, InboxAction.OpenResult, InboxAction.DismissResult -> results.handle(action)
            is InboxAction.Recompute, is InboxAction.Reset -> proposals.handle(action)
            InboxAction.Undo -> undo.undo()
            is InboxDestinationAction -> destinations.handle(action)
            is InboxAction.OpenAttachment -> previews.open(action.attachmentId, attachment(action))
            InboxAction.CloseAttachment -> previews.close()
        }
        options.prefetch()
    }

    /** The attachment of the source of a card of the stack. */
    private fun attachment(action: InboxAction.OpenAttachment): InboxAttachment? =
        (model.card(action.cardId)?.origin as? InboxOrigin.Capture)
            ?.attachments
            ?.firstOrNull { it.id == action.attachmentId }

    private fun reload(showWait: Boolean) {
        load(showWait)
        destinations.loadSpaces()
    }

    private fun load(showWait: Boolean) {
        loadJob?.cancel()
        update {
            if (showWait) InboxState(handled = it.handled, dropped = it.dropped) else it.copy(refreshing = true)
        }
        loadJob = viewModelScope.launch {
            val loaded = answer { deps.load() }
            ensureActive()
            when (loaded) {
                is Answer.Done -> show(loaded.value)
                is Answer.Rejected -> update { it.failedLoad(loaded.kind) }
            }
        }
    }

    private fun show(content: InboxContent) {
        val previous = model.cards.associateBy { it.id }
        model.list(content.stack.cards.map { it.carrying(previous[it.id]) })
        model.types = content.types
        // A card the server does not know any more has no place of its own to say why it was refused. When the server
        // did not know the space, the card lost its destination with it and stays.
        val gone = model.refusals.any { (id, refusal) ->
            refusal == InboxSpaceRefusal.NOT_FOUND && model.card(id) == null && id in model.destinations
        }
        model.prune()
        context.render {
            val shown = it.copy(phase = InboxPhase.CONTENT, failure = null, refreshing = false)
            if (gone) shown.copy(problem = InboxProblem.DECISION, problemFailure = FailureKind.NOT_FOUND) else shown
        }
        unanswered.settle()
        options.prefetch()
        pollWhileComputing()
    }

    /** A failed first load is an error; a failed refresh leaves the cards that are shown as they were. */
    private fun InboxState.failedLoad(kind: FailureKind?): InboxState =
        if (phase == InboxPhase.CONTENT) {
            copy(refreshing = false)
        } else {
            InboxState(phase = InboxPhase.ERROR, failure = kind)
        }

    private fun pollWhileComputing() {
        pollJob?.cancel()
        if (model.cards.none { it.status == InboxCardStatus.COMPUTING }) return
        pollJob = viewModelScope.launch {
            delay(POLL_MILLIS)
            if (loadJob?.isActive != true) load(showWait = false)
        }
    }

    private companion object {
        const val POLL_MILLIS = 3_000L
    }
}
