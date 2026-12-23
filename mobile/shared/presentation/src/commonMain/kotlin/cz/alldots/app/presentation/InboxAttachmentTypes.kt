package cz.alldots.app.presentation

/** The files an Inbox item can have: the server refuses a capture with one of another type. */
object InboxAttachmentTypes {
    val mimeTypes: List<String> = listOf(
        "application/pdf",
        "image/jpeg",
        "image/png",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "audio/mp4",
        "audio/x-m4a",
        "audio/mpeg",
    )
}
