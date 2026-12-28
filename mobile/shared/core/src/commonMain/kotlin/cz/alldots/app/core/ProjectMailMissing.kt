package cz.alldots.app.core

/** Why a message of a shared project's mail has no text there. */
enum class ProjectMailMissing {
    PENDING,
    MAILBOX_UNAVAILABLE,
    REAUTHORIZATION_REQUIRED,
    MESSAGE_NOT_FOUND,
    PROVIDER_UNREACHABLE,
    ATTACHMENT_TOO_LARGE,
}
