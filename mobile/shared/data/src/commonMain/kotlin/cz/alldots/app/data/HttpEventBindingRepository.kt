package cz.alldots.app.data

import cz.alldots.app.core.EventLock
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
    val canChange: Boolean? = null,
    val lock: String? = null,
)

private const val NOT_FOUND_STATUS = 404

/** The calendar bindings of an event of a space, `GET /api/events/:id/bindings` of the space's api. */
class HttpEventBindingRepository(private val api: AuthenticatedApi) : EventBindingRepository {

    override suspend fun bindings(eventId: String): RepositoryResult<EventBindings> {
        val answer = api.send(HttpMethod.Get, "/api/events/$eventId/bindings")
        if ((answer as? ApiResponse.Failure)?.status == NOT_FOUND_STATUS) {
            return RepositoryResult.Content(UNBOUND)
        }
        return answer.decode<EventBindingsDto>().then { dto ->
            val bindings = dto.bindings.map { it.toBinding() }
            val lock = eventLockOf(dto.lock)
            if (null in bindings || (dto.lock != null && lock == null)) {
                return@then RepositoryResult.Failure(FailureKind.INVALID_DATA)
            }
            RepositoryResult.Content(
                EventBindings(bindings.filterNotNull(), dto.privateDetails, dto.writeThrough, dto.canChange, lock),
            )
        }
    }
}

/** What an event without a binding answers: nobody's calendar holds it. */
private val UNBOUND = EventBindings(
    emptyList(),
    privateDetails = false,
    writeThrough = false,
    canChange = true,
    lock = null,
)

private val eventLocks = mapOf(
    "organizedByOthers" to EventLock.ORGANIZED_BY_OTHERS,
    "readOnlyCalendar" to EventLock.READ_ONLY_CALENDAR,
    "guestsInvited" to EventLock.GUESTS_INVITED,
)

/** The lock the server names [wire], `null` for none and for a name the app does not know. */
internal fun eventLockOf(wire: String?): EventLock? = wire?.let(eventLocks::get)

private val bindingRoles = mapOf(
    "sourceOfTruth" to EventBindingRole.SOURCE_OF_TRUTH,
    "observer" to EventBindingRole.OBSERVER,
    "attendee" to EventBindingRole.ATTENDEE,
)

private val bindingStates = mapOf("active" to EventBindingState.ACTIVE, "ended" to EventBindingState.ENDED)

private fun EventBindingDto.toBinding(): EventBinding? = bindingRoles[role]?.let { bindingRole ->
    bindingStates[state]?.let { bindingState -> EventBinding(bindingRole, bindingState, userId) }
}
