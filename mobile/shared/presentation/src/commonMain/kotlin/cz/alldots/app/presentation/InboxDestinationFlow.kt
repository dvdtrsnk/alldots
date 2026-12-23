package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Where a card goes: the personal tenant, or an open project of a space the person owns. It reads those spaces and the
 * projects of the one being picked. A choice lives as long as the screen; [InboxModel.prune] takes it back from a card
 * that may not go there any more.
 */
internal class InboxDestinationFlow(private val context: InboxFlowContext) {
    private val model = context.model
    private var spacesJob: Job? = null
    private var projectsJob: Job? = null

    fun handle(action: InboxAction) {
        when (action) {
            is InboxAction.OpenDestinations -> open(action.cardId)
            is InboxAction.PickSpace -> if (action.spaceId == null) choose(null) else pickSpace(action.spaceId)
            is InboxAction.PickProject -> pickProject(action.projectId)
            InboxAction.CloseDestinations -> close()
            else -> Unit
        }
    }

    /** Reads the owned spaces again; a list that cannot be read keeps the one that is shown. */
    fun loadSpaces() {
        spacesJob?.cancel()
        spacesJob = context.host.scope.launch {
            val answer = answer { context.deps.spaces.owned() }
            ensureActive()
            if (answer is Answer.Done) {
                model.spaces = answer.value.map { ShareSpace(it.id, it.name) }
                model.prune()
                context.render()
            }
        }
    }

    /**
     * Ends everything that names the space [spaceId], which the person lost. A read of the spaces on its way may still
     * answer with it, so it starts again.
     */
    fun drop(spaceId: String) {
        model.spaces = model.spaces.filterNot { it.id == spaceId }
        model.prune()
        context.render()
        if (spacesJob?.isActive == true) loadSpaces()
    }

    /** Opens the choice at the space the card goes into, or at the only one the person owns. */
    private fun open(cardId: String) {
        val card = model.editable(cardId)
        if (card?.space == null || model.spaces.isEmpty() || context.host.state.busy) return
        model.picking = InboxDestinationsRef(cardId)
        context.render()
        val start = model.destinations[cardId]?.spaceId ?: model.spaces.singleOrNull()?.id
        start?.let(::pickSpace)
    }

    private fun pickSpace(spaceId: String) {
        val open = model.picking
        if (open == null || model.spaces.none { it.id == spaceId }) return
        model.picking = InboxDestinationsRef(open.cardId, spaceId, phase = ChoicesPhase.LOADING)
        context.render()
        projectsJob?.cancel()
        projectsJob = context.host.scope.launch {
            val answer = answer { context.deps.spaces.projects(spaceId) }
            ensureActive()
            val picking = model.picking?.takeIf { it.spaceId == spaceId } ?: return@launch
            model.picking = when (answer) {
                is Answer.Done -> picking.copy(projects = answer.value, phase = ChoicesPhase.READY)
                is Answer.Rejected -> picking.copy(phase = ChoicesPhase.ERROR)
            }
            context.render()
        }
    }

    private fun pickProject(projectId: String) {
        val open = model.picking
        val project: ProjectRef? = open?.projects?.firstOrNull { it.id == projectId }
        val spaceId = open?.spaceId
        if (project != null && spaceId != null) choose(InboxDestination(spaceId, project))
    }

    /** Sends the card of the open choice to [destination], the personal tenant when it is `null`, and closes it. */
    private fun choose(destination: InboxDestination?) {
        val card = model.picking?.let { model.editable(it.cardId) }
        if (card != null) {
            if (destination == null) model.destinations.remove(card.id) else model.destinations[card.id] = destination
            model.refusals.remove(card.id)
        }
        close()
    }

    private fun close() {
        projectsJob?.cancel()
        model.picking = null
        context.render()
    }
}
