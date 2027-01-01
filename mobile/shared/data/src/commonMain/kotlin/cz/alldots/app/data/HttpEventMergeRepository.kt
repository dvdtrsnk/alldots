package cz.alldots.app.data

import cz.alldots.app.core.EventMergeRefusal
import cz.alldots.app.domain.EventMergeOutcome
import cz.alldots.app.domain.EventMergeProposal
import cz.alldots.app.domain.EventMergeRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedEvent
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable

/** An accepted proposal answers `{ spaceId, eventId }`. */
@Serializable
internal data class SharedEventDto(val spaceId: String, val eventId: String)

/** One of the open proposals of `GET /api/events/:id/merge-proposals`. */
@Serializable
internal data class EventMergeProposalDto(
    val id: String,
    val spaceId: String,
    val spaceName: String,
    val spaceEventId: String,
    val spaceEventName: String,
)

/** The `details.reason` of a `409 event_not_mergeable`, as the server names it. */
private val NOT_MERGEABLE_REASONS = mapOf(
    "linkedContent" to EventMergeRefusal.LINKED_CONTENT,
    "spaceEventGone" to EventMergeRefusal.SPACE_EVENT_GONE,
    "notPairable" to EventMergeRefusal.NOT_PAIRABLE,
)

private const val NOT_FOUND_STATUS = 404
private const val NOT_MERGEABLE_CODE = "event_not_mergeable"

/**
 * The merge proposals of the person's own events, in the personal api. No write is queued: without a connection
 * dismissing one fails as unavailable, and accepting one goes out after every change that waits on the device and fails
 * without having been sent when they do not reach the server ([AuthenticatedApi.send]).
 */
class HttpEventMergeRepository(private val api: AuthenticatedApi) : EventMergeRepository {

    override suspend fun proposals(eventId: String): RepositoryResult<List<EventMergeProposal>> =
        api.send(HttpMethod.Get, "/api/events/$eventId/merge-proposals")
            .decode<List<EventMergeProposalDto>>()
            .map { proposals ->
                proposals.map {
                    EventMergeProposal(it.id, it.spaceId, it.spaceName, it.spaceEventId, it.spaceEventName)
                }
            }

    override suspend fun accept(proposalId: String): RepositoryResult<EventMergeOutcome> {
        val answer = api.send(HttpMethod.Post, "/api/calendar/merge-proposals/$proposalId/accept", goesLast = true)
        val refused = (answer as? ApiResponse.Failure)?.notAccepted()
        return if (refused == null) {
            // The answer names the space event the same way sharing an event into a space does.
            answer.decode<SharedEventDto>().map { EventMergeOutcome.Merged(SharedEvent(it.spaceId, it.eventId)) }
        } else {
            RepositoryResult.Content(refused)
        }
    }

    override suspend fun dismiss(proposalId: String): RepositoryResult<Unit> {
        val answer = api.send(HttpMethod.Post, "/api/calendar/merge-proposals/$proposalId/dismiss")
        return if ((answer as? ApiResponse.Failure)?.status == NOT_FOUND_STATUS) {
            RepositoryResult.Content(Unit)
        } else {
            answer.ignoreBody()
        }
    }
}

/** The outcome an error answer of accept stands for; `null` for any other failure, which keeps its kind. */
private fun ApiResponse.Failure.notAccepted(): EventMergeOutcome? = when {
    status == NOT_FOUND_STATUS -> EventMergeOutcome.Gone
    errorCode() == NOT_MERGEABLE_CODE ->
        detailsText("reason")?.let(NOT_MERGEABLE_REASONS::get)?.let(EventMergeOutcome::Refused)
    else -> null
}
