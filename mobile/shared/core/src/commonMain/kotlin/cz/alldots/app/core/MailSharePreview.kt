package cz.alldots.app.core

/**
 * What the members of a shared project would see of a conversation added to it. [attachmentsKnown] is `false` while
 * older messages were not read, so there may be more attachments than counted.
 */
data class MailSharePreview(
    val messages: Int,
    val attachments: Int,
    val attachmentBytes: Long,
    val attachmentsKnown: Boolean,
)
