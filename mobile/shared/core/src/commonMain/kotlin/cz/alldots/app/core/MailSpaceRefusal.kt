package cz.alldots.app.core

/**
 * Why the server refused to link a mail thread to a project of a space, or to make something there from a linked
 * thread, for a reason the person can understand: the thread, the attachment or the space is unknown, or the person is
 * no member of the space ([NOT_FOUND]), they do not own the space ([NOT_OWNER]), the project cannot be used any more
 * ([PROJECT_UNAVAILABLE]), the thread is not linked ([NOT_LINKED]), or it is linked to another project than the one the
 * request names ([LINK_CHANGED]).
 */
enum class MailSpaceRefusal { NOT_FOUND, NOT_OWNER, PROJECT_UNAVAILABLE, NOT_LINKED, LINK_CHANGED }
