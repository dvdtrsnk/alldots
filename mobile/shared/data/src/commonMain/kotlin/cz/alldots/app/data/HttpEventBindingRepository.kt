package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.EventBinding
import cz.alldots.app.domain.EventBindingRepository
import cz.alldots.app.domain.EventBindingState
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable

/** `GET /api/events/:id/binding`: [state] is `active` or `ended`; [userId] is `null` once the member's account is gone. */
@Serializable
internal data class EventBindingDto(
    val state: String,
    val userId: String? = null,
    val privateDetails: Boolean,
    val writeThrough: Boolean,
)

private const val NOT_FOUND_STATUS = 404

/** The calendar binding of an event of a space, `GET /api/events/:id/binding` of the space's api. */
class HttpEventBindingRepository(private val api: AuthenticatedApi) : EventBindingRepository {

    override suspend fun binding(eventId: String): RepositoryResult<EventBinding?> {
        val answer = api.send(HttpMethod.Get, "/api/events/$eventId/binding")
        if ((answer as? ApiResponse.Failure)?.status == NOT_FOUND_STATUS) return RepositoryResult.Content(null)
        return answer.decode<EventBindingDto>().then { dto ->
            val state = when (dto.state) {
                "active" -> EventBindingState.ACTIVE
                "ended" -> EventBindingState.ENDED
                else -> return@then RepositoryResult.Failure(FailureKind.INVALID_DATA)
            }
            RepositoryResult.Content(EventBinding(state, dto.userId, dto.privateDetails, dto.writeThrough))
        }
    }
}
