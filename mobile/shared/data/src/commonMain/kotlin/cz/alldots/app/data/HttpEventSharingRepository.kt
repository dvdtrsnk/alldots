package cz.alldots.app.data

import cz.alldots.app.core.EventShareRefusal
import cz.alldots.app.domain.EventShareOutcome
import cz.alldots.app.domain.EventSharingRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedEvent
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** `POST /api/events/:id/attach-to-space` answers `{ spaceId, eventId }`. */
@Serializable
internal data class SharedEventDto(val spaceId: String, val eventId: String)

/** The `details.reason` of a `409 event_not_attachable`, as the server names it. */
private val NOT_ATTACHABLE_REASONS = mapOf(
    "notAccountCalendar" to EventShareRefusal.NOT_ACCOUNT_CALENDAR,
    "readOnlyCalendar" to EventShareRefusal.READ_ONLY_CALENDAR,
    "invitation" to EventShareRefusal.INVITATION,
    "linkedContent" to EventShareRefusal.LINKED_CONTENT,
)

private const val NOT_FOUND_STATUS = 404
private const val NOT_ATTACHABLE_CODE = "event_not_attachable"
private const val VALIDATION_CODE = "validation_failed"
private const val PROJECT_FIELD = "projectId"

/**
 * Moving an event of the person's own tenant into a space, `POST /api/events/:id/attach-to-space` of the personal api.
 * It is not queued: it goes out after every change that waits on the device, and fails without having been sent when
 * they do not reach the server ([AuthenticatedApi.send]).
 */
class HttpEventSharingRepository(private val api: AuthenticatedApi) : EventSharingRepository {

    override suspend fun share(
        eventId: String,
        spaceId: String,
        projectId: String?,
        privateDetails: Boolean,
    ): RepositoryResult<EventShareOutcome> {
        val body = buildJsonObject {
            put("spaceId", spaceId)
            put("projectId", projectId)
            put("privateDetails", privateDetails)
        }
        val path = "/api/events/$eventId/attach-to-space"
        val answer = api.send(HttpMethod.Post, path, body = body.toString(), goesLast = true)
        val refusal = (answer as? ApiResponse.Failure)?.refusal()
        return if (refusal == null) {
            answer.decode<SharedEventDto>().map { EventShareOutcome.Shared(SharedEvent(it.spaceId, it.eventId)) }
        } else {
            RepositoryResult.Content(EventShareOutcome.Refused(refusal))
        }
    }
}

/** The refusal an error answer of the route stands for; `null` for any other failure, which keeps its kind. */
private fun ApiResponse.Failure.refusal(): EventShareRefusal? = when {
    status == NOT_FOUND_STATUS -> EventShareRefusal.NOT_FOUND
    errorCode() == SPACE_READ_ONLY_CODE -> EventShareRefusal.SPACE_READ_ONLY
    errorCode() == NOT_ATTACHABLE_CODE -> detailsText("reason")?.let(NOT_ATTACHABLE_REASONS::get)
    errorCode() == VALIDATION_CODE && detailsText("field") == PROJECT_FIELD -> EventShareRefusal.PROJECT_NOT_IN_SPACE
    else -> null
}
