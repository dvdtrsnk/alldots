package cz.alldots.app.core

/** What a person may do in a shared space: [OWNER] manages it, [EDITOR] changes its content, [VIEWER] only reads. */
enum class SpaceRole { OWNER, EDITOR, VIEWER }

/**
 * Why the server refused a request about a space, for a reason the person can understand: the space is unknown or the
 * person is no member ([NOT_FOUND], also an invitation that was answered, expired or addressed to someone else), the
 * action is the owner's ([OWNER_REQUIRED]), the owner cannot leave ([OWNER_CANNOT_LEAVE]) or be changed as a member
 * ([MEMBER_IS_OWNER]), too many requests ([RATE_LIMITED]), a value the server does not accept
 * ([VALIDATION_FAILED]), or the project is being moved ([TRANSFER_RUNNING]).
 */
enum class SpaceRefusal {
    NOT_FOUND,
    OWNER_REQUIRED,
    OWNER_CANNOT_LEAVE,
    MEMBER_IS_OWNER,
    RATE_LIMITED,
    VALIDATION_FAILED,
    TRANSFER_RUNNING,
}
