package cz.alldots.app.domain

/** Whether a space event still follows a calendar ([ACTIVE]) or no longer does ([ENDED]). */
enum class EventBindingState { ACTIVE, ENDED }

/**
 * The calendar a space event is bound to: that of the member [userId] (`null` once their account is gone), whose
 * switch [writeThrough] says whether the changes of other members are written to it. With [privateDetails] the space
 * keeps neither the description nor the link of the event.
 */
data class EventBinding(
    val state: EventBindingState,
    val userId: String?,
    val privateDetails: Boolean,
    val writeThrough: Boolean,
)

/** The calendar binding of an event of a space. */
interface EventBindingRepository {
    /** The binding of the event [eventId], the series' master for an occurrence; `null` for an event with none. */
    suspend fun binding(eventId: String): RepositoryResult<EventBinding?>
}
