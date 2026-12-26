package cz.alldots.app.domain

import cz.alldots.app.core.EventLock

/** Whether a space event still follows a calendar ([ACTIVE]) or no longer does ([ENDED]). */
enum class EventBindingState { ACTIVE, ENDED }

/**
 * What a member's calendar is to a space event: the one its content is synced with ([SOURCE_OF_TRUTH]), a copy of it
 * that only follows the event ([OBSERVER]), or the copy that carries the member's invitation and takes their answer
 * ([ATTENDEE]).
 */
enum class EventBindingRole { SOURCE_OF_TRUTH, OBSERVER, ATTENDEE }

/** A calendar a space event is bound to: that of the member [userId] (`null` once their account is gone). */
data class EventBinding(val role: EventBindingRole, val state: EventBindingState, val userId: String?)

/**
 * The calendar bindings of a space event. [privateDetails] and [writeThrough] are those of the active
 * [EventBindingRole.SOURCE_OF_TRUTH] binding and false without one: with [privateDetails] the space keeps neither the
 * description nor the link of the event, and [writeThrough] says whether the changes of other members are written to
 * that member's calendar. [canChange] is whether this person may change what the calendar holds of the event, and
 * [lock] why only some may, `null` for an event that no calendar decides about. [canChange] is `null` when the answer
 * does not say it.
 */
data class EventBindings(
    val bindings: List<EventBinding>,
    val privateDetails: Boolean,
    val writeThrough: Boolean,
    val canChange: Boolean?,
    val lock: EventLock?,
)

/** The calendar bindings of an event of a space. */
interface EventBindingRepository {
    /** The bindings of the event [eventId], the series' master for an occurrence; none for an event with none. */
    suspend fun bindings(eventId: String): RepositoryResult<EventBindings>
}
