package cz.alldots.app.core

/**
 * Why the server refused to confirm an Inbox card into a space, for a reason the person can understand: the card or the
 * space is unknown, or they are no member of the space ([NOT_FOUND]), they do not own the space ([NOT_OWNER]), the
 * project cannot be used any more ([PROJECT_UNAVAILABLE]), an app module the card writes to is switched off in the space
 * ([MODULE_OFF]), the card may not go into a space any more ([NOT_FOR_SPACE]), the project already has a company
 * ([PROJECT_HAS_COMPANY]), or the card changed meanwhile ([CARD_CHANGED]).
 */
enum class InboxSpaceRefusal {
    NOT_FOUND,
    NOT_OWNER,
    PROJECT_UNAVAILABLE,
    MODULE_OFF,
    NOT_FOR_SPACE,
    PROJECT_HAS_COMPANY,
    CARD_CHANGED,
}

/**
 * Why the server refused to change or delete a captured Inbox item: its card is confirmed into a space, so it has to be
 * reopened before the item is changed ([CARD_IN_SPACE]), or that confirmation is still being finished, so the item
 * cannot be deleted yet ([CARD_ENTERING_SPACE]).
 */
enum class InboxItemRefusal { CARD_IN_SPACE, CARD_ENTERING_SPACE }
