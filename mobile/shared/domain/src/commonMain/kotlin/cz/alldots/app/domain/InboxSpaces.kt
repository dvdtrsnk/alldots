package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole

/** A value of a card that stays behind when the card goes into a space; [label] is `null` when nothing names it. */
data class InboxOmittedValue(val key: String, val label: String?)

/** That a card may go into a space, and the values of it that would stay behind. */
data class InboxSpaceFit(val omitted: List<InboxOmittedValue>)

/** The open project [projectId] of the space [spaceId], where a card goes in the place of the personal tenant. */
data class InboxSpaceProject(val spaceId: String, val projectId: String)

/** How a confirmation into a space ended: [Confirmed], or [Refused] for a reason the person can read. */
sealed interface InboxSpaceConfirmation {
    data class Confirmed(val outcome: InboxOutcome?) : InboxSpaceConfirmation

    data class Refused(val refusal: InboxSpaceRefusal) : InboxSpaceConfirmation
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
    /** Approves the proposal of [card] into [project] of a space the person owns. */
    suspend fun confirm(card: InboxCard, project: InboxSpaceProject): RepositoryResult<InboxSpaceConfirmation>

    /** Returns the card [cardId], which was confirmed into a space, to the stack. */
    suspend fun reopen(cardId: String): RepositoryResult<InboxSpaceReopening>
}

/**
 * What the Inbox needs of the spaces: the ones the person owns, the projects of one of them ([catalogOf] reads the
 * catalog bound to that space), and the [decisions] that reach one.
 */
class InboxSpaces(
    private val spaces: SpacesRepository,
    private val decisions: InboxSpaceDecisions,
    private val catalogOf: (String) -> CatalogRepository,
) {
    suspend fun owned(): RepositoryResult<List<Space>> =
        spaces.spaces().map { all -> all.filter { it.role == SpaceRole.OWNER } }

    /** The open projects of the space [spaceId]. */
    suspend fun projects(spaceId: String): RepositoryResult<List<ProjectRef>> = catalogOf(spaceId).projects()

    /** Approves [card] into [project]; it has to be ready, as for [DecideInboxCard.approve]. */
    suspend fun confirm(
        card: InboxCard,
        answers: InboxAnswers,
        project: InboxSpaceProject,
    ): RepositoryResult<InboxSpaceConfirmation> =
        if (card.readiness(answers) == InboxReadiness.READY) {
            decisions.confirm(card, project)
        } else {
            RepositoryResult.Failure(FailureKind.REJECTED)
        }

    suspend fun reopen(cardId: String): RepositoryResult<InboxSpaceReopening> = decisions.reopen(cardId)
}
