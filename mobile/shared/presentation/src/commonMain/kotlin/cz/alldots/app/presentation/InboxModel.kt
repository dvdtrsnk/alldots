package cz.alldots.app.presentation

import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.InboxAnswers
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxCardStatus
import cz.alldots.app.domain.InboxChoice
import cz.alldots.app.domain.InboxField
import cz.alldots.app.domain.InboxFieldKeys
import cz.alldots.app.domain.InboxSpaceProject
import cz.alldots.app.domain.InboxType
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.idsOf
import kotlinx.coroutines.sync.Mutex

/** The picker that is open: the field [key] of the card [cardId]. */
internal data class InboxPickerRef(val cardId: String, val key: String)

/** The open shared project [project] of the space [spaceId], where the person sends a card. */
internal data class InboxDestination(val spaceId: String, val project: ProjectRef) {
    fun target() = InboxSpaceProject(spaceId, project.id)
}

/**
 * One decision on the card [cardId] that waits for the server's own answer: its approval into [destination], or without
 * one into the personal tenant, or without [approve] its discard. Each decision is an object of its own, so one that was
 * given up is never taken for the next one of the same card.
 */
internal class InboxConfirming(val cardId: String, val destination: InboxDestination?, val approve: Boolean)

/**
 * The confirmation of [card] into [destination], made with [answers], whose answer did not arrive, so the server may
 * have carried it out.
 */
internal data class InboxUnanswered(
    val card: InboxCard,
    val answers: InboxAnswers,
    val destination: InboxDestination,
)

/**
 * A decision the person made in this visit; [inSpace] when it created items of a space. Undo takes the last one back
 * unless it is [final]: the server carries a decided request of Semp out at once and has no way to reopen it.
 */
internal data class InboxDecision(
    val cardId: String,
    val approved: Boolean,
    val inSpace: Boolean,
    val final: Boolean = false,
)

/**
 * What the Inbox holds apart from its screen state: the cards as the domain knows them, the person's answers that no
 * card holds (the type of a clarified capture, the secret of a server, the shared project a card goes into), the
 * choices of the
 * pickers and what is being written. The flows of the screen change it; [InboxViewModel] shows it.
 */
@Suppress("TooManyFunctions") // One function for each question the flows ask about what the Inbox holds.
internal class InboxModel {
    var cards: List<InboxCard> = emptyList()
    var types: List<InboxType> = emptyList()
    var picker: InboxPickerRef? = null

    /** The card the person looks at when it need not be the top one. */
    var shown: String? = null
    var handled = 0
    var dropped = 0

    /** The shared projects the person owns. */
    var owned: List<SharedProject> = emptyList()

    /** The own project of each card as it was last looked at for a proposed shared one ([adoptProposals]). */
    private val looked = mutableMapOf<String, String?>()

    /** The decision that waits for the server's own answer; `null` also once a failed change gave it up. */
    var confirming: InboxConfirming? = null

    /** Where the person sends a card; a card without an entry goes to the personal tenant. */
    val destinations = mutableMapOf<String, InboxDestination>()

    /** Why the last confirmation of a card into a space was refused. */
    val refusals = mutableMapOf<String, InboxSpaceRefusal>()

    /** The confirmations into a space that got no answer, by their card. */
    val unanswered = mutableMapOf<String, InboxUnanswered>()

    val answers = mutableMapOf<String, InboxAnswers>()
    val choices = mutableMapOf<String, List<InboxChoice>>()
    val asked = mutableSetOf<String>()
    val failed = mutableSetOf<String>()
    val writing = mutableMapOf<String, Int>()
    val decisions = ArrayDeque<InboxDecision>()

    val canUndo: Boolean get() = decisions.lastOrNull()?.final == false

    /** Edits and decisions go one after the other, each on the card as the one before left it. */
    val lock = Mutex()

    fun card(id: String): InboxCard? = cards.firstOrNull { it.id == id }

    /** The card [id] unless a decision on it waits for the server ([confirming]), which reads it as it is. */
    fun editable(id: String): InboxCard? = card(id)?.takeIf { id != confirming?.cardId }

    /**
     * Whether the server may have confirmed [card] without telling ([unanswered]). It computes no confirmed card again,
     * so a card that became one of another kind meanwhile was not confirmed.
     */
    fun mayBeConfirmed(card: InboxCard): Boolean = unanswered[card.id]?.card?.kind == card.kind

    fun answersOf(id: String): InboxAnswers = answers[id] ?: InboxAnswers()

    fun replace(card: InboxCard) {
        cards = cards.map { if (it.id == card.id) card else it }
    }

    fun remove(id: String) {
        cards = cards.filterNot { it.id == id }
        answers.remove(id)
        writing.remove(id)
        unanswered.remove(id)
        prune()
    }

    /**
     * Takes the stack the server lists. A card with a decision that waits for the server ([confirming]) keeps its
     * place, listed or not, until the server answers.
     */
    fun list(stack: List<InboxCard>) {
        val place = cards.indexOfFirst { it.id == confirming?.cardId }
        if (place < 0) {
            cards = stack
            return
        }
        val waiting = stack.firstOrNull { it.id == cards[place].id } ?: cards[place]
        val others = stack.filterNot { it.id == waiting.id }
        cards = others.take(place) + waiting + others.drop(place)
    }

    /** The server wrote the items of the approval of [cardId] into a space, so its undo is the space's too. */
    fun wentIntoSpace(cardId: String) {
        val index = decisions.indexOfLast { it.cardId == cardId && it.approved }
        if (index >= 0) decisions[index] = decisions[index].copy(inSpace = true)
    }

    fun choicesKey(cardId: String, source: String) = "$cardId|$source"

    /**
     * Forgets what belongs to cards that are not in the stack any more, and the destination of a card that may not go
     * into a space or whose space the person does not own. A card Semp computes keeps it: whether the card may go is
     * known with the new proposal. Then takes the proposals that can be taken now ([adoptProposals]).
     */
    fun prune() {
        val ids = cards.map { it.id }.toSet()
        answers.keys.retainAll(ids)
        writing.keys.retainAll(ids)
        choices.keys.retainAll { key -> key.substringBefore('|') in ids }
        asked.retainAll { key -> key.substringBefore('|') in ids }
        failed.retainAll { key -> key.substringBefore('|') in ids }
        looked.keys.retainAll(ids)
        refusals.keys.retainAll(ids)
        val spaces = ownedSpaceIds()
        destinations.entries.retainAll { (id, destination) ->
            val card = card(id)
            val fits = card != null && (card.space != null || card.status == InboxCardStatus.COMPUTING)
            fits && destination.spaceId in spaces
        }
        picker = picker?.takeIf { ref ->
            card(ref.cardId)?.let { card -> fieldsOf(card).any { it.key == ref.key } } == true
        }
        adoptProposals()
    }

    fun ownedSpaceIds(): Set<String> = owned.map { it.space.id }.toSet()

    /**
     * A card proposed for a shared project holds its id as its own project: it starts with that destination when its
     * options are there. Each value of the own project is looked at once, so that a later choice of the person stands.
     * A new value ends the destination the earlier one gave at once, also before the options are read; a project the
     * person picked stays.
     */
    fun adoptProposals() {
        if (owned.isEmpty()) return
        val open = cards.filter { it.id != confirming?.cardId }
        open.forEach(::endEarlierProposal)
        open.filter { it.space != null }.forEach(::adoptProposal)
    }

    private fun endEarlierProposal(card: InboxCard) {
        if (card.id !in looked || looked[card.id] == card.idsOf(InboxFieldKeys.PROJECT).firstOrNull()) return
        if (destinations[card.id]?.project?.id == looked[card.id]) destinations.remove(card.id)
        looked.remove(card.id)
    }

    private fun adoptProposal(card: InboxCard) {
        val source = fieldsOf(card).firstOrNull { it.key == InboxFieldKeys.PROJECT }?.optionsSource
        val options = source?.let { choices[choicesKey(card.id, it)] }
        val proposed = card.idsOf(InboxFieldKeys.PROJECT).firstOrNull()
        if (options == null || card.id in looked && looked[card.id] == proposed) return
        looked[card.id] = proposed
        val spaces = ownedSpaceIds()
        val choice = options.firstOrNull { it.id == proposed && it.spaceId in spaces }
        choice?.let(::destinationOf)?.let { destinations.getOrPut(card.id) { it } }
    }

    /** The destination the option of a shared project stands for; `null` for any other choice. */
    fun destinationOf(choice: InboxChoice): InboxDestination? = choice.spaceId?.let { spaceId ->
        choice.id?.let { id ->
            val project = ProjectRef(id, choice.label, choice.color, spaceId = spaceId, isShared = isShared(id))
            InboxDestination(spaceId, project)
        }
    }

    /** Whether [id] is the root of a shared project the person owns. */
    fun isShared(id: String?): Boolean = owned.any { it.id == id }

    /**
     * The choices of [field] the person can pick. A shared project is one only in the project field of a card that may go
     * into its space, and only when they own it; the project field a card got beside its editor has, besides those, "none".
     */
    fun offeredChoices(card: InboxCard, field: InboxField): List<InboxChoice> {
        val all = choicesFor(card, field)
        val projectField = field.key == InboxFieldKeys.PROJECT
        val spaces = if (projectField && card.space != null) ownedSpaceIds() else emptySet()
        val added = projectField && !card.hasProjectField()
        return all.filter { if (it.spaceId == null) !added || it.none else it.spaceId in spaces }
    }

    /** The shared project the card goes into, as the one value of its project field; `null` for any other field. */
    fun chosenShared(card: InboxCard, field: InboxField): ProjectRef? =
        destinations[card.id]?.takeIf { field.key == InboxFieldKeys.PROJECT && card.space != null }?.project

    /** The owned shared project the card goes into; `null` for one that stays personal. */
    fun destinationTarget(card: InboxCard): InboxSpaceTarget? {
        val chosen = destinations[card.id]?.takeIf { card.space != null }
        return owned.firstOrNull { it.space.id == chosen?.spaceId }?.let { shared ->
            chosen?.let { InboxSpaceTarget(it.spaceId, shared.name, it.project) }
        }
    }

    /** Every field the card shows, in order. */
    fun fieldsOf(card: InboxCard): List<InboxField> = groupsOf(card).flatMap { it.fields }
}
