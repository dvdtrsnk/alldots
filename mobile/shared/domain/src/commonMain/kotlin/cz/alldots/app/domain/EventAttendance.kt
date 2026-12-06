package cz.alldots.app.domain

/** How an attendee answered a meeting; [UNKNOWN] is an answer of the provider outside the four others. */
enum class AttendanceStatus { ACCEPTED, TENTATIVE, DECLINED, NEEDS_ACTION, UNKNOWN }

/** What the person can answer to a meeting from the event sheet. */
enum class AttendanceAnswer { ACCEPT, TENTATIVE, DECLINE }

/** The organizer of a meeting, as the provider names them; [isSelf] when it is one of the account's addresses. */
data class EventOrganizer(
    val name: String?,
    val address: String?,
    val isSelf: Boolean,
)

/**
 * One attendee of a meeting, as the provider names them; [isSelf] when it is one of the account's addresses.
 * [personId] is the People item that has the attendee's address, if any.
 */
data class EventAttendee(
    val name: String?,
    val address: String?,
    val status: AttendanceStatus,
    val isSelf: Boolean,
    val personId: String? = null,
)

/**
 * Who an Event invites and how each answered. A synced Event's list is its provider's; an Event outside an account
 * calendar lists the people it invited by mail, organized by the person themselves (an organizer without an address).
 * [attendees] are in the provider's order and never hold the organizer. [canRespond] tells that the account is invited
 * and may answer; [canInvite] and [canRemove] that it may add attendees and remove them; [recurring] that the Event
 * belongs to a series, so an answer or a change may cover only this occurrence.
 */
data class EventAttendance(
    val organizer: EventOrganizer?,
    val attendees: List<EventAttendee>,
    val canRespond: Boolean,
    val recurring: Boolean,
    val canInvite: Boolean = false,
    val canRemove: Boolean = false,
)

/** Someone to invite: [address] is invited; [personId] is the People item that has it, if any. */
data class EventInvitee(
    val address: String,
    val name: String?,
    val personId: String?,
)

/** Reading, answering and changing an Event's attendance. [eventId] is an Event id or a not-stored occurrence's id. */
interface EventAttendanceRepository {
    suspend fun attendance(eventId: String): RepositoryResult<EventAttendance>

    /** Answers the meeting, the whole series for a recurring one, or with [onlyOccurrence] this occurrence alone. */
    suspend fun respond(eventId: String, answer: AttendanceAnswer, onlyOccurrence: Boolean): RepositoryResult<Unit>

    /**
     * Invites [add] and removes the attendees with the addresses [remove]: the whole series of a recurring Event, or
     * with [onlyOccurrence] this occurrence alone. An Event that [EventAttendance.invitesByMail] invites each person
     * from [mailboxId], which may be `null` when the person has one mailbox with an address.
     */
    suspend fun changeInvitees(
        eventId: String,
        add: List<EventInvitee>,
        remove: List<String>,
        onlyOccurrence: Boolean,
        mailboxId: String?,
    ): RepositoryResult<Unit>
}

/** The answer a status records, or `null` for one that is no answer. */
fun AttendanceStatus.answer(): AttendanceAnswer? = when (this) {
    AttendanceStatus.ACCEPTED -> AttendanceAnswer.ACCEPT
    AttendanceStatus.TENTATIVE -> AttendanceAnswer.TENTATIVE
    AttendanceStatus.DECLINED -> AttendanceAnswer.DECLINE
    AttendanceStatus.NEEDS_ACTION, AttendanceStatus.UNKNOWN -> null
}

/** The status an answer records. */
fun AttendanceAnswer.status(): AttendanceStatus = when (this) {
    AttendanceAnswer.ACCEPT -> AttendanceStatus.ACCEPTED
    AttendanceAnswer.TENTATIVE -> AttendanceStatus.TENTATIVE
    AttendanceAnswer.DECLINE -> AttendanceStatus.DECLINED
}

/** The account's own answer as the provider holds it, or `null` when it has none or is not among the attendees. */
val EventAttendance.ownAnswer: AttendanceAnswer? get() = attendees.firstOrNull { it.isSelf }?.status?.answer()

/** [this] as it looks while [sent] is on its way: the account's own attendee shows that answer. */
fun EventAttendance.answered(sent: AttendanceAnswer): EventAttendance =
    copy(attendees = attendees.map { if (it.isSelf) it.copy(status = sent.status()) else it })

/**
 * Whether the Event invites by mail, as an Event outside an account calendar does: its organizer is the person
 * themselves without an address, or it invites nobody yet and has no organizer. Such an Event invites only People
 * items, from one of the person's mailboxes, and has no occurrence of its own to change. A synced Event of the
 * account that has no organizer and no attendees reads the same; it ignores the person and the mailbox it is sent.
 */
val EventAttendance.invitesByMail: Boolean
    get() = organizer?.let { it.isSelf && it.address == null } ?: attendees.isEmpty()

/** [this] as it looks while [add] is being invited and [remove] (addresses) removed; addresses compare ignoring case. */
fun EventAttendance.changed(add: List<EventInvitee>, remove: Collection<String>): EventAttendance {
    val removed = remove.map { it.lowercase() }.toSet()
    val kept = attendees.filterNot { it.address?.lowercase() in removed }
    val present = kept.mapNotNull { it.address?.lowercase() }.toSet()
    val added = add.distinctBy { it.address.lowercase() }.filterNot { it.address.lowercase() in present }.map {
        EventAttendee(it.name, it.address, AttendanceStatus.NEEDS_ACTION, isSelf = false, personId = it.personId)
    }
    return copy(attendees = kept + added)
}
