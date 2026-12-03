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

/** One attendee of a meeting, as the provider names them; [isSelf] when it is one of the account's addresses. */
data class EventAttendee(
    val name: String?,
    val address: String?,
    val status: AttendanceStatus,
    val isSelf: Boolean,
)

/**
 * Who a synced Event invites and how each answered, read from its provider. [attendees] are in the provider's order
 * and never hold the organizer. [canRespond] tells that the account is invited and may answer; [recurring] that the
 * Event belongs to a series, so an answer may cover only this occurrence. An Event outside an account calendar has no
 * organizer and no attendees.
 */
data class EventAttendance(
    val organizer: EventOrganizer?,
    val attendees: List<EventAttendee>,
    val canRespond: Boolean,
    val recurring: Boolean,
)

/** Reading and answering a synced Event's attendance. [eventId] is an Event id or a not-stored occurrence's id. */
interface EventAttendanceRepository {
    suspend fun attendance(eventId: String): RepositoryResult<EventAttendance>

    /** Answers the meeting, the whole series for a recurring one, or with [onlyOccurrence] this occurrence alone. */
    suspend fun respond(eventId: String, answer: AttendanceAnswer, onlyOccurrence: Boolean): RepositoryResult<Unit>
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
