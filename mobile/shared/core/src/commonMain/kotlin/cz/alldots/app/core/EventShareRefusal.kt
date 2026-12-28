package cz.alldots.app.core

/**
 * Why the server refused to move a personal event into a space, for a reason the person can understand: the event or
 * the space is unknown or the person is no member of the space ([NOT_FOUND]), the member only reads the space
 * ([SPACE_READ_ONLY]), the event is not on a calendar of an internet account ([NOT_ACCOUNT_CALENDAR]), its calendar
 * is read-only ([READ_ONLY_CALENDAR]), it belongs to an invitation ([INVITATION]), it has content that cannot move
 * with it ([LINKED_CONTENT]), or the project is not one of the space's ([PROJECT_NOT_IN_SPACE]).
 */
enum class EventShareRefusal {
    NOT_FOUND,
    SPACE_READ_ONLY,
    NOT_ACCOUNT_CALENDAR,
    READ_ONLY_CALENDAR,
    INVITATION,
    LINKED_CONTENT,
    PROJECT_NOT_IN_SPACE,
}
