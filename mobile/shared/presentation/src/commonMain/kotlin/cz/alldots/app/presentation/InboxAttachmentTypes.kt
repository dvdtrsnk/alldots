package cz.alldots.app.presentation

/**
 * The media types the server keeps as attachments of an Inbox item. It tells the type from the bytes and refuses the
 * whole capture for any other, which would then wait on the device for good, so an app offers only these. A picture of
 * another type is converted to JPEG or PNG before it is attached.
 */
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
