package cz.alldots.app.presentation

/** Requests of the calendar to the app: other screens it does not show itself. */
sealed interface CalendarEffect {
    /**
     * Opens the details of an event or a task; [itemId] may be the id of a series occurrence. [spaceId] is the space
     * the item is in, `null` for the person's own.
     */
    data class OpenDetails(
        val itemId: String,
        val kind: CalendarItemKind,
        val day: String,
        val spaceId: String? = null,
    ) : CalendarEffect

    data object OpenCalendars : CalendarEffect

    data object OpenInvitations : CalendarEffect

    /** Opens a new item on [day], starting at [startMinutes] of the day when it is given. */
    data class OpenNewItem(val day: String, val startMinutes: Int? = null) : CalendarEffect

    /** Opens the sleep of the evening [night] (`YYYY-MM-DD`). */
    data class OpenSleep(val night: String) : CalendarEffect

    /** Opens the calendar as a list from [day] (`YYYY-MM-DD`) on. */
    data class OpenAgenda(val day: String) : CalendarEffect
}
