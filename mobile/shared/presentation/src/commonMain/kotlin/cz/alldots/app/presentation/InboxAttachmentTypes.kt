package cz.alldots.app.presentation

import cz.alldots.app.domain.INBOX_CAPTURE_MIME_TYPES

/** The media types a file attached to an Inbox item can have, for the apps, which do not see the domain. */
object InboxAttachmentTypes {
    val mimeTypes: List<String> get() = INBOX_CAPTURE_MIME_TYPES
}
