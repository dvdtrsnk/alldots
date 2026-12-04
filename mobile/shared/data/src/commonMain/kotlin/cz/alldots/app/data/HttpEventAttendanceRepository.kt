package cz.alldots.app.data

import cz.alldots.app.domain.AttendanceAnswer
import cz.alldots.app.domain.AttendanceStatus
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventAttendanceRepository
import cz.alldots.app.domain.EventAttendee
import cz.alldots.app.domain.EventInvitee
import cz.alldots.app.domain.EventOrganizer
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

/**
 * An Event's attendance: `GET /api/calendar/events/:id/attendance` reads the organizer and the attendees,
 * `POST /api/calendar/events/:id/attendance/respond` answers the meeting and
 * `POST /api/calendar/events/:id/attendance/invitees` invites and removes attendees. The answer and the change are
 * queued routes ([QueuedRoute.EVENT_ATTENDANCE_ANSWER], [QueuedRoute.EVENT_INVITEES]): without a connection they wait
 * on the device and answer as done. The provider of a synced Event applies them later, so a read right after one may
 * still show the attendance before it.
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

    override suspend fun changeInvitees(
        eventId: String,
        add: List<EventInvitee>,
        remove: List<String>,
        onlyOccurrence: Boolean,
        mailboxId: String?,
    ): RepositoryResult<Unit> {
        val request = InviteesChangeRequest(
            add = add.map { InviteeDto(it.address, it.name, it.personId) }.takeIf { it.isNotEmpty() },
            remove = remove.takeIf { it.isNotEmpty() },
            onlyOccurrence = onlyOccurrence.takeIf { it },
            mailboxId = mailboxId,
        )
        val body = ApiJson.encodeToString(request)
        return api.send(HttpMethod.Post, "${attendancePath(eventId)}/invitees", body = body).ignoreBody()
    }
}

private fun attendancePath(eventId: String) = "/api/calendar/events/${eventId.encodeURLPathPart()}/attendance"

@Serializable
internal data class EventAttendanceDto(
    val organizer: EventParticipantDto? = null,
    val attendees: List<EventParticipantDto> = emptyList(),
    val canRespond: Boolean = false,
    val canInvite: Boolean = false,
    val canRemove: Boolean = false,
    val recurring: Boolean = false,
)

/**
 * An organizer or an attendee; [status] and [personId] are only an attendee's, [status] `null` for a provider value
 * outside the four.
 */
@Serializable
internal data class EventParticipantDto(
    val name: String? = null,
    val email: String? = null,
    val isSelf: Boolean = false,
    val status: String? = null,
    val personId: String? = null,
)

/** `onlyOccurrence` is left out for an answer to the whole meeting. */
@Serializable
internal data class AttendanceRespondRequest(val response: String, val onlyOccurrence: Boolean? = null)

/** An empty list, `onlyOccurrence` for the whole meeting and a missing mailbox are left out. */
@Serializable
internal data class InviteesChangeRequest(
    val add: List<InviteeDto>? = null,
    val remove: List<String>? = null,
    val onlyOccurrence: Boolean? = null,
    val mailboxId: String? = null,
)

@Serializable
internal data class InviteeDto(val email: String, val name: String? = null, val personId: String? = null)

private fun EventAttendanceDto.toAttendance() = EventAttendance(
    organizer = organizer?.let { EventOrganizer(it.name, it.email, it.isSelf) },
    attendees = attendees.map {
        EventAttendee(it.name, it.email, attendanceStatus(it.status), it.isSelf, it.personId)
    },
    canRespond = canRespond,
    recurring = recurring,
    canInvite = canInvite,
    canRemove = canRemove,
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
