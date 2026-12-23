package cz.alldots.app.presentation

import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.InboxAnswers
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxCardStatus
import cz.alldots.app.domain.InboxChoice
import cz.alldots.app.domain.InboxSpaceProject
import cz.alldots.app.domain.InboxType
import kotlinx.coroutines.sync.Mutex

/** The picker that is open: the field [key] of the card [cardId]. */
internal data class InboxPickerRef(val cardId: String, val key: String)

/** The open project [project] of the space [spaceId], where the person sends a card. */
internal data class InboxDestination(val spaceId: String, val project: ProjectRef) {
    fun target() = InboxSpaceProject(spaceId, project.id)
}

/** The choice of a destination that is open over the card [cardId]. */
internal data class InboxDestinationsRef(
    val cardId: String,
    val spaceId: String? = null,
    val projects: List<ProjectRef> = emptyList(),
    val phase: ChoicesPhase = ChoicesPhase.IDLE,
)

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
 * card holds (the type of a clarified capture, the secret of a server, the space a card goes into), the choices of the
 * pickers and what is being written. The flows of the screen change it; [InboxViewModel] shows it.
 */
internal class InboxModel {
    var cards: List<InboxCard> = emptyList()
    var types: List<InboxType> = emptyList()
    var picker: InboxPickerRef? = null

    /** The card the person looks at when it need not be the top one. */
    var shown: String? = null
    var handled = 0
    var dropped = 0

    /** The spaces the person owns. */
    var spaces: List<ShareSpace> = emptyList()
    var picking: InboxDestinationsRef? = null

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
     * known with the new proposal.
     */
    fun prune() {
        val ids = cards.map { it.id }.toSet()
        answers.keys.retainAll(ids)
        writing.keys.retainAll(ids)
        choices.keys.retainAll { key -> key.substringBefore('|') in ids }
        asked.retainAll { key -> key.substringBefore('|') in ids }
        failed.retainAll { key -> key.substringBefore('|') in ids }
        if (picker?.cardId !in ids) picker = null
        refusals.keys.retainAll(ids)
        val owned = spaces.map { it.id }.toSet()
        destinations.entries.retainAll { (id, destination) ->
            val card = card(id)
            val fits = card != null && (card.space != null || card.status == InboxCardStatus.COMPUTING)
            fits && destination.spaceId in owned
        }
        val open = picking
        when {
            open == null -> Unit
            owned.isEmpty() || card(open.cardId)?.space == null -> picking = null
            open.spaceId != null && open.spaceId !in owned -> picking = InboxDestinationsRef(open.cardId)
        }
    }
}
