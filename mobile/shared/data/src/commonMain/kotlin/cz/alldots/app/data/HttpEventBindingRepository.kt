package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.EventBinding
import cz.alldots.app.domain.EventBindingRepository
import cz.alldots.app.domain.EventBindingRole
import cz.alldots.app.domain.EventBindingState
import cz.alldots.app.domain.EventBindings
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.serialization.Serializable

/** One of the bindings of `GET /api/events/:id/bindings`; [userId] is `null` once the member's account is gone. */
@Serializable
internal data class EventBindingDto(val role: String, val state: String, val userId: String? = null)

@Serializable
internal data class EventBindingsDto(
    val bindings: List<EventBindingDto>,
    val privateDetails: Boolean,
    val writeThrough: Boolean,
)

private const val NOT_FOUND_STATUS = 404

/** The calendar bindings of an event of a space, `GET /api/events/:id/bindings` of the space's api. */
class HttpEventBindingRepository(private val api: AuthenticatedApi) : EventBindingRepository {

    override suspend fun bindings(eventId: String): RepositoryResult<EventBindings> {
        val answer = api.send(HttpMethod.Get, "/api/events/$eventId/bindings")
        if ((answer as? ApiResponse.Failure)?.status == NOT_FOUND_STATUS) {
            return RepositoryResult.Content(EventBindings(emptyList(), privateDetails = false, writeThrough = false))
        }
        return answer.decode<EventBindingsDto>().then { dto ->
            val bindings = dto.bindings.map { it.toBinding() }
            if (null in bindings) return@then RepositoryResult.Failure(FailureKind.INVALID_DATA)
            RepositoryResult.Content(EventBindings(bindings.filterNotNull(), dto.privateDetails, dto.writeThrough))
        }
    }
}

private val bindingRoles = mapOf(
    "sourceOfTruth" to EventBindingRole.SOURCE_OF_TRUTH,
    "observer" to EventBindingRole.OBSERVER,
    "attendee" to EventBindingRole.ATTENDEE,
)

private val bindingStates = mapOf("active" to EventBindingState.ACTIVE, "ended" to EventBindingState.ENDED)

private fun EventBindingDto.toBinding(): EventBinding? = bindingRoles[role]?.let { bindingRole ->
    bindingStates[state]?.let { bindingState -> EventBinding(bindingRole, bindingState, userId) }
}
