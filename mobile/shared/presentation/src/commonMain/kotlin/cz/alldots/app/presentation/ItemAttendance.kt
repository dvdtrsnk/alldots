package cz.alldots.app.presentation

import cz.alldots.app.domain.AttendanceAnswer
import cz.alldots.app.domain.AttendanceStatus
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventInvitee
import cz.alldots.app.domain.answered
import cz.alldots.app.domain.invitesByMail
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

/** One attendee of a meeting; [isSelf] is the person, [personId] the People item that has their address. */
data class AttendanceAttendee(
    val name: String?,
    val address: String?,
    val status: AttendeeStatus,
    val isSelf: Boolean,
    val personId: String? = null,
)

/**
 * Who an event invites and how each answered. [attendees] are in the provider's order and never hold the organizer;
 * the person's own attendee already shows an answer that is being sent, and invitees being added or removed already
 * show so. [canRespond] shows the answer bar, which marks [answer]: the answer sent while no read returned it yet, else
 * the one the provider holds. [recurring] asks before an answer whether it is for this event only or for all events,
 * and [changeAsksOccurrence] the same before invitees are added or removed. [canInvite] offers adding invitees and
 * [canRemove] removing them. [invitesByMail] is an event outside an account calendar, which invites only People from
 * one of the person's mailboxes: an invitee without a person is created first.
 */
data class ItemAttendance(
    val organizer: AttendanceOrganizer?,
    val attendees: List<AttendanceAttendee>,
    val canRespond: Boolean,
    val recurring: Boolean,
    val answer: AttendanceReply?,
    val canInvite: Boolean = false,
    val canRemove: Boolean = false,
    val invitesByMail: Boolean = false,
    val changeAsksOccurrence: Boolean = false,
) {
    /**
     * The address [attendee] is removed by: `null` when the event lets no one be removed, for the person themselves and
     * for an attendee without an address.
     */
    fun removableAddress(attendee: AttendanceAttendee): String? =
        attendee.address?.takeIf { canRemove && !attendee.isSelf }
}

/** Someone the person picked to invite: [address] is invited, [personId] is the People item that has it, if any. */
data class Invitee(
    val address: String,
    val name: String?,
    val personId: String?,
)

/** [this] as the sheet shows it while [sent] waits for a read that returns it. */
internal fun EventAttendance.toItemAttendance(sent: AttendanceAnswer?): ItemAttendance {
    val shown = sent?.let(::answered) ?: this
    return ItemAttendance(
        organizer = organizer?.let { AttendanceOrganizer(it.name, it.address, it.isSelf) },
        attendees = shown.attendees.map {
            AttendanceAttendee(it.name, it.address, it.status.toAttendeeStatus(), it.isSelf, it.personId)
        },
        canRespond = canRespond,
        recurring = recurring,
        answer = (sent ?: ownAnswer)?.toReply(),
        canInvite = canInvite,
        canRemove = canRemove,
        invitesByMail = invitesByMail,
        changeAsksOccurrence = recurring && !invitesByMail,
    )
}

internal fun Invitee.toEventInvitee(): EventInvitee = EventInvitee(address, name, personId)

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
