package cz.alldots.app.domain

import cz.alldots.app.core.InboxItemRefusal

/** Where an attached file of a capture came from, as the server records it. */
enum class InboxCaptureSource { CAMERA, PHOTO_LIBRARY, FILES }

/**
 * The media types the server keeps as attachments of an Inbox item. It tells the type from the bytes and refuses the
 * whole capture for any other, which would then wait on the device for good, so an app offers only these. A picture of
 * another type is converted to JPEG or PNG before it is attached.
 */
val INBOX_CAPTURE_MIME_TYPES: List<String> = listOf(
    "application/pdf",
    "image/jpeg",
    "image/png",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "audio/mp4",
    "audio/x-m4a",
    "audio/mpeg",
)

/** A file attached to a capture: its name, its media type and its bytes. */
class InboxCaptureFile(
    val filename: String,
    val mimeType: String,
    val bytes: ByteArray,
    val source: InboxCaptureSource,
)

/**
 * Something the person writes down to sort out later: [text] (blank only with a [file]), captured on [day] at [time]
 * (`HH:mm`, the person's wall clock), with the Inbox item type [typeId] when they picked one.
 */
class InboxCapture(
    val text: String,
    val day: CalendarDay,
    val time: String,
    val typeId: String?,
    val file: InboxCaptureFile?,
)

/** Typed captures into the Inbox and the item types they can have. */
interface InboxCaptureRepository {
    /** The active Inbox item types, in the order the server lists them. */
    suspend fun types(): RepositoryResult<List<InboxType>>

    /**
     * Captures [capture] into the Inbox: its file, if any, is uploaded and the item is created with it in one request.
     * A device that keeps data succeeds once the capture is kept on it and sends it in the background.
     */
    suspend fun capture(capture: InboxCapture): RepositoryResult<Unit>
}

/**
 * What the person changed on an Inbox item already captured; a `null` field stays as it is. [text] is the whole new
 * text, [day] and [time] (`HH:mm`) when it was captured, [typeId] its type, [file] a file to attach and
 * [removeAttachmentIds] the ids of its attachments to take away.
 */
class InboxItemEdit(
    val text: String? = null,
    val day: CalendarDay? = null,
    val time: String? = null,
    val typeId: String? = null,
    val file: InboxCaptureFile? = null,
    val removeAttachmentIds: List<String> = emptyList(),
)

/** How a change or a deletion of a captured item ended: [Done], or [Refused] for a reason the person can read. */
sealed interface InboxItemOutcome {
    data object Done : InboxItemOutcome

    data class Refused(val refusal: InboxItemRefusal) : InboxItemOutcome
}

/**
 * Changes and deletions of Inbox items already on the server. The server reverses what an earlier processing of the
 * item created and processes it again after a change; a deletion takes what the processing created with it. What a card
 * created in a space is reversed by neither: the server refuses the change, and a deletion leaves it in the space.
 */
interface InboxItemRepository {
    /** Writes [edit] on the item [itemId]; a file is uploaded first. */
    suspend fun edit(itemId: String, edit: InboxItemEdit): RepositoryResult<InboxItemOutcome>

    suspend fun delete(itemId: String): RepositoryResult<InboxItemOutcome>
}
