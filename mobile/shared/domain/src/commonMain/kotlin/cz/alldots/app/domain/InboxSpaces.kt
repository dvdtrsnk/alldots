package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.StoredSession

/**
 * That a card may go into a space: the labels of its values that would stay behind, `null` where none is known, and the
 * items it would create there as the server last planned them, the primary one first.
 */
data class InboxSpaceFit(val omitted: List<String?>, val created: List<InboxCreatedItem> = emptyList())

/**
 * An item a card would create in a space, with every value of it that the members read, its [name] among them.
 * [databaseName] is `null` for a database the schema does not have.
 */
data class InboxCreatedItem(
    val primary: Boolean,
    val databaseName: String?,
    val name: String?,
    val values: List<InboxCreatedValue>,
)

/**
 * The value the members read under [key]. [property] is `null` for one the schema does not have, and [value] for one the
 * app cannot read.
 */
data class InboxCreatedValue(val key: String, val property: CollectionProperty?, val value: FieldValue?)

/** The open project [projectId] of the space [spaceId], where a card goes in the place of the personal tenant. */
data class InboxSpaceProject(val spaceId: String, val projectId: String)

/**
 * How a confirmation into a space ended: [Confirmed], [Refused] for a reason the person can read, or [Unanswered] when
 * no answer that can be read arrived, so the server may have carried it out.
 */
sealed interface InboxSpaceConfirmation {
    data class Confirmed(val outcome: InboxOutcome?) : InboxSpaceConfirmation

    data class Refused(val refusal: InboxSpaceRefusal) : InboxSpaceConfirmation

    /** [kind] is the failure the person is told. */
    data class Unanswered(val kind: FailureKind) : InboxSpaceConfirmation
}

/**
 * How taking back a confirmation into a space ended: [Reopened], with the names of the items that stay in the space
 * ([Reopened.kept]), or [ItemChanged] when someone changed the item [ItemChanged.label] since, which leaves the card
 * confirmed.
 */
sealed interface InboxSpaceReopening {
    data class Reopened(val kept: List<String>) : InboxSpaceReopening

    data class ItemChanged(val label: String) : InboxSpaceReopening
}

/** The decisions that reach a space. Neither waits on the device: each needs the server's own answer. */
interface InboxSpaceDecisions {
    /**
     * Approves the proposal of [card] into [project] of a space the person owns, or into the personal tenant without
     * one. A card the server confirmed before is answered as it is, wherever it went.
     */
    suspend fun confirm(card: InboxCard, project: InboxSpaceProject?): RepositoryResult<InboxSpaceConfirmation>

    /** Discards [card] unless the server confirmed it before, which refuses it. */
    suspend fun reject(card: InboxCard): RepositoryResult<Unit>

    /** Returns the card [cardId], which was confirmed into a space, to the stack. */
    suspend fun reopen(cardId: String): RepositoryResult<InboxSpaceReopening>
}

/**
 * What the Inbox needs of the shared projects: the ones the person owns, and the [decisions] that reach their spaces.
 * The items a confirmation creates there are told to [tenants].
 */
class InboxSpaces(
    private val sharedProjects: SharedProjectsRepository,
    private val decisions: InboxSpaceDecisions,
    private val tenants: ItemTenants,
) {
    suspend fun owned(): RepositoryResult<List<SharedProject>> =
        sharedProjects.sharedProjects().map { all -> all.filter { it.space.role == SpaceRole.OWNER } }

    /**
     * Approves [card] into [project]; it has to be ready, as for [DecideInboxCard.approve]. A failure that leaves open
     * whether the server carried it out is [InboxSpaceConfirmation.Unanswered].
     */
    suspend fun confirm(
        card: InboxCard,
        answers: InboxAnswers,
        project: InboxSpaceProject?,
    ): RepositoryResult<InboxSpaceConfirmation> =
        if (card.readiness(answers) == InboxReadiness.READY) {
            val asked = tenants.asking()
            decisions.confirm(card, project).orUnanswered().also { learnItems(it, asked) }
        } else {
            RepositoryResult.Failure(FailureKind.REJECTED)
        }

    /** Discards [card], whose confirmation into a space may have been carried out, with the server's own answer. */
    suspend fun reject(card: InboxCard): RepositoryResult<Unit> = decisions.reject(card)

    suspend fun reopen(cardId: String): RepositoryResult<InboxSpaceReopening> = decisions.reopen(cardId)

    private fun learnItems(result: RepositoryResult<InboxSpaceConfirmation>, asked: StoredSession?) {
        val confirmed = (result as? RepositoryResult.Content)?.value as? InboxSpaceConfirmation.Confirmed
        val outcome = confirmed?.outcome ?: return
        val spaceId = outcome.spaceId ?: return
        tenants.learn(listOfNotNull(outcome.itemId), Tenant.Space(spaceId), asked)
    }
}

private fun RepositoryResult<InboxSpaceConfirmation>.orUnanswered(): RepositoryResult<InboxSpaceConfirmation> =
    when (this) {
        is RepositoryResult.Content -> this
        is RepositoryResult.Failure -> when (kind) {
            FailureKind.UNAVAILABLE, FailureKind.INVALID_DATA ->
                RepositoryResult.Content(InboxSpaceConfirmation.Unanswered(kind))
            FailureKind.UNAUTHORIZED, FailureKind.NOT_FOUND, FailureKind.REJECTED -> this
        }
    }
