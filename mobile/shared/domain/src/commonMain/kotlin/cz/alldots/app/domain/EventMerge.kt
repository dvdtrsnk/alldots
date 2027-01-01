package cz.alldots.app.domain

import cz.alldots.app.core.EventMergeRefusal

/** The event a space holds once a personal event was merged into it: its [eventId] in the space [spaceId]. */
data class SharedEvent(val spaceId: String, val eventId: String)

/**
 * An open proposal to merge a personal event into the event [spaceEventId] of the space [spaceId], which looks like it.
 */
data class EventMergeProposal(
    val id: String,
    val spaceId: String,
    val spaceName: String,
    val spaceEventId: String,
    val spaceEventName: String,
)

/** How accepting a merge proposal ended. */
sealed interface EventMergeOutcome {
    data class Merged(val event: SharedEvent) : EventMergeOutcome

    data class Refused(val refusal: EventMergeRefusal) : EventMergeOutcome

    /** The proposal is not open any more, or the person left its space: there is nothing to accept. */
    data object Gone : EventMergeOutcome
}

/** The proposals to merge a personal event into a space event. Nothing merges until the person accepts one. */
interface EventMergeRepository {
    /** The open proposals of the personal event [eventId] (the series for a repeating one). */
    suspend fun proposals(eventId: String): RepositoryResult<List<EventMergeProposal>>

    /** Merges the personal event of the proposal [proposalId] into its space event. */
    suspend fun accept(proposalId: String): RepositoryResult<EventMergeOutcome>

    /** Keeps the two events of the proposal [proposalId] apart; a proposal that is not open counts as kept apart. */
    suspend fun dismiss(proposalId: String): RepositoryResult<Unit>
}

/**
 * [merges] with the proposals into an event of a shared project naming the project instead of its space. When the
 * names of the projects cannot be read, the proposals are answered as they came.
 */
class NamedEventMerges(
    private val merges: EventMergeRepository,
    private val shared: SharedProjectsRepository,
) : EventMergeRepository by merges {
    override suspend fun proposals(eventId: String): RepositoryResult<List<EventMergeProposal>> =
        merges.proposals(eventId).map { proposals ->
            if (proposals.isEmpty()) return@map proposals
            val names = (shared.sharedProjects() as? RepositoryResult.Content)?.value.orEmpty()
                .associate { it.space.id to it.name }
            proposals.map { proposal -> names[proposal.spaceId]?.let { proposal.copy(spaceName = it) } ?: proposal }
        }
}
