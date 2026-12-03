package cz.alldots.app.data

import cz.alldots.app.domain.AttendanceAnswer
import cz.alldots.app.domain.AttendanceStatus
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventAttendanceRepository
import cz.alldots.app.domain.EventAttendee
import cz.alldots.app.domain.EventOrganizer
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

/**
 * A synced Event's attendance: `GET /api/calendar/events/:id/attendance` reads the organizer and the attendees the
 * provider holds, and `POST /api/calendar/events/:id/attendance/respond` answers the meeting. The answer is a queued
 * route ([QueuedRoute.EVENT_ATTENDANCE_ANSWER]): without a connection it waits on the device and answers as done.
 * The provider applies an answer later, so a read right after it may still hold the earlier one.
 */
class HttpEventAttendanceRepository(private val api: AuthenticatedApi) : EventAttendanceRepository {
    override suspend fun attendance(eventId: String): RepositoryResult<EventAttendance> =
        api.send(HttpMethod.Get, attendancePath(eventId)).decode<EventAttendanceDto>().map { it.toAttendance() }

    override suspend fun respond(
        eventId: String,
        answer: AttendanceAnswer,
        onlyOccurrence: Boolean,
    ): RepositoryResult<Unit> {
        val request = AttendanceRespondRequest(answer.wireName(), onlyOccurrence.takeIf { it })
        val body = ApiJson.encodeToString(request)
        return api.send(HttpMethod.Post, "${attendancePath(eventId)}/respond", body = body).ignoreBody()
    }
}

private fun attendancePath(eventId: String) = "/api/calendar/events/${eventId.encodeURLPathPart()}/attendance"

@Serializable
internal data class EventAttendanceDto(
    val organizer: EventParticipantDto? = null,
    val attendees: List<EventParticipantDto> = emptyList(),
    val canRespond: Boolean = false,
    val recurring: Boolean = false,
)

/** An organizer or an attendee; [status] is only an attendee's, `null` for a provider value outside the four. */
@Serializable
internal data class EventParticipantDto(
    val name: String? = null,
    val email: String? = null,
    val isSelf: Boolean = false,
    val status: String? = null,
)

/** `onlyOccurrence` is left out for an answer to the whole meeting. */
@Serializable
internal data class AttendanceRespondRequest(val response: String, val onlyOccurrence: Boolean? = null)

private fun EventAttendanceDto.toAttendance() = EventAttendance(
    organizer = organizer?.let { EventOrganizer(it.name, it.email, it.isSelf) },
    attendees = attendees.map { EventAttendee(it.name, it.email, attendanceStatus(it.status), it.isSelf) },
    canRespond = canRespond,
    recurring = recurring,
)

private fun attendanceStatus(wire: String?): AttendanceStatus = when (wire) {
    "accepted" -> AttendanceStatus.ACCEPTED
    "tentative" -> AttendanceStatus.TENTATIVE
    "declined" -> AttendanceStatus.DECLINED
    "needsAction" -> AttendanceStatus.NEEDS_ACTION
    else -> AttendanceStatus.UNKNOWN
}

private fun AttendanceAnswer.wireName(): String = when (this) {
    AttendanceAnswer.ACCEPT -> "accepted"
    AttendanceAnswer.TENTATIVE -> "tentative"
    AttendanceAnswer.DECLINE -> "declined"
}
