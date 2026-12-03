package cz.alldots.app.presentation

import cz.alldots.app.domain.AttendanceAnswer
import cz.alldots.app.domain.AttendanceStatus
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.answered
import cz.alldots.app.domain.ownAnswer

/** How an attendee answered a meeting; [UNKNOWN] is an answer of the provider outside the four others. */
enum class AttendeeStatus { ACCEPTED, TENTATIVE, DECLINED, NEEDS_ACTION, UNKNOWN }

/** What the person answers to a meeting from the event sheet. */
enum class AttendanceReply { ACCEPT, TENTATIVE, DECLINE }

/** The organizer of a meeting; [name] and [address] are the provider's and either may be missing. */
data class AttendanceOrganizer(
    val name: String?,
    val address: String?,
    val isSelf: Boolean,
)

/** One attendee of a meeting; [isSelf] is the person. */
data class AttendanceAttendee(
    val name: String?,
    val address: String?,
    val status: AttendeeStatus,
    val isSelf: Boolean,
)

/**
 * Who a synced event invites and how each answered. [attendees] are in the provider's order and never hold the
 * organizer; the person's own attendee already shows an answer that is being sent. [canRespond] shows the answer bar,
 * which marks [answer]: the answer sent while no read returned it yet, else the one the provider holds. [recurring]
 * asks before an answer whether it is for this event only or for all events.
 */
data class ItemAttendance(
    val organizer: AttendanceOrganizer?,
    val attendees: List<AttendanceAttendee>,
    val canRespond: Boolean,
    val recurring: Boolean,
    val answer: AttendanceReply?,
)

/** [this] as the sheet shows it while [sent] waits for a read that returns it. */
internal fun EventAttendance.toItemAttendance(sent: AttendanceAnswer?): ItemAttendance {
    val shown = sent?.let(::answered) ?: this
    return ItemAttendance(
        organizer = organizer?.let { AttendanceOrganizer(it.name, it.address, it.isSelf) },
        attendees = shown.attendees.map {
            AttendanceAttendee(it.name, it.address, it.status.toAttendeeStatus(), it.isSelf)
        },
        canRespond = canRespond,
        recurring = recurring,
        answer = (sent ?: ownAnswer)?.toReply(),
    )
}

internal fun AttendanceReply.toAnswer(): AttendanceAnswer = when (this) {
    AttendanceReply.ACCEPT -> AttendanceAnswer.ACCEPT
    AttendanceReply.TENTATIVE -> AttendanceAnswer.TENTATIVE
    AttendanceReply.DECLINE -> AttendanceAnswer.DECLINE
}

internal fun AttendanceAnswer.toReply(): AttendanceReply = when (this) {
    AttendanceAnswer.ACCEPT -> AttendanceReply.ACCEPT
    AttendanceAnswer.TENTATIVE -> AttendanceReply.TENTATIVE
    AttendanceAnswer.DECLINE -> AttendanceReply.DECLINE
}

private fun AttendanceStatus.toAttendeeStatus(): AttendeeStatus = when (this) {
    AttendanceStatus.ACCEPTED -> AttendeeStatus.ACCEPTED
    AttendanceStatus.TENTATIVE -> AttendeeStatus.TENTATIVE
    AttendanceStatus.DECLINED -> AttendeeStatus.DECLINED
    AttendanceStatus.NEEDS_ACTION -> AttendeeStatus.NEEDS_ACTION
    AttendanceStatus.UNKNOWN -> AttendeeStatus.UNKNOWN
}
