package cz.alldots.app.core

/**
 * Why the server refused to merge a personal event into a space event; both stay as they were. The personal event has
 * content that cannot move with it ([LINKED_CONTENT]), the space event is gone or cancelled ([SPACE_EVENT_GONE]), or
 * the personal event cannot be merged as a whole ([NOT_PAIRABLE]).
 */
enum class EventMergeRefusal {
    LINKED_CONTENT,
    SPACE_EVENT_GONE,
    NOT_PAIRABLE,
}
