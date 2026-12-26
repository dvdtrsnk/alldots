package cz.alldots.app.presentation

import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxChoice
import cz.alldots.app.domain.InboxFieldKeys
import cz.alldots.app.domain.idsOf
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Where a card goes: the personal tenant, or a shared project the person owns, picked in the card's own field of the
 * project. It reads those shared projects and calls [offered] when they arrive, which asks for the options of a field
 * they add. A choice lives as long as the screen; [InboxModel.prune] takes it back from a card that may not go there
 * any more.
 */
internal class InboxDestinationFlow(private val context: InboxFlowContext, private val offered: () -> Unit) {
    private val model = context.model
    private var ownedJob: Job? = null

    /** Reads the owned shared projects again; a list that cannot be read keeps the one that is shown. */
    fun loadOwned() {
        ownedJob?.cancel()
        ownedJob = context.host.scope.launch {
            val answer = answer { context.deps.spaces.owned() }
            ensureActive()
            if (answer is Answer.Done) {
                model.owned = answer.value
                model.prune()
                offered()
                context.render()
            }
        }
    }

    /**
     * Ends everything that names the space [spaceId], which the person lost. A read of the shared projects on its way
     * may still answer with it, so it starts again.
     */
    fun drop(spaceId: String) {
        model.owned = model.owned.filterNot { it.space.id == spaceId }
        model.prune()
        context.render()
        if (ownedJob?.isActive == true) loadOwned()
    }

    /**
     * Takes a pick in the project field of [card]. A shared project becomes the destination; a choice of the person's
     * own tenant ends it. Answers whether that was all, or the card's own field still has to be written: not when the
     * card has no project field of its own, and, for a person who owns a shared project, not when it holds the choice.
     */
    fun pick(card: InboxCard, choice: InboxChoice): Boolean {
        val destination = model.destinationOf(choice)
        model.refusals.remove(card.id)
        if (destination != null) {
            model.destinations[card.id] = destination
            model.sawOwnProject(card)
        } else {
            model.destinations.remove(card.id)
        }
        val held = model.owned.isNotEmpty() && choice.id == card.idsOf(InboxFieldKeys.PROJECT).firstOrNull()
        return destination != null || !card.hasProjectField() || held
    }
}
