package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxItemRefusal

/** An Inbox item type a capture can have. */
data class InboxCaptureTypeState(val id: String, val label: String, val emoji: String)

/** The file attached to the capture being written: its name, its media type and how many bytes it has. */
data class InboxCaptureAttachmentState(val filename: String, val mimeType: String, val byteSize: Int)

/** Where an attached file came from. */
enum class InboxCaptureAttachmentSource { CAMERA, PHOTO_LIBRARY, FILES }

enum class InboxCapturePhase { IDLE, LOADING, READY, FAILED }

/**
 * Why the last change of an item already captured was not written: [refusal] when the card of the item is in a space,
 * else [kind], which is `null` for an unexpected failure.
 */
data class InboxItemChangeFailure(val kind: FailureKind?, val refusal: InboxItemRefusal? = null)

/**
 * The capture row of the diary's Inbox. [types] load when the type picker first opens ([typesPhase]); [typeId] is the
 * picked type, `null` for none. The text is the host's until it is sent. [sending] is `true` while the capture is
 * written; [failure] says why the last capture was not. [changing] holds the ids of the items already captured whose
 * change or deletion is being written; [changeFailure] says why the last of those changes was not.
 */
data class InboxCaptureState(
    val types: List<InboxCaptureTypeState> = emptyList(),
    val typesPhase: InboxCapturePhase = InboxCapturePhase.IDLE,
    val typeId: String? = null,
    val attachment: InboxCaptureAttachmentState? = null,
    val sending: Boolean = false,
    val failure: Failed? = null,
    val changing: Set<String> = emptySet(),
    val changeFailure: InboxItemChangeFailure? = null,
)

sealed interface InboxCaptureAction {
    /** Loads the item types, unless they are loaded or loading. */
    data object LoadTypes : InboxCaptureAction

    /** Picks the type of the capture; `null` for none. A type that is not one of [InboxCaptureState.types] is ignored. */
    data class PickType(val typeId: String?) : InboxCaptureAction

    /** Attaches a file, given as Base64 text of its bytes; it replaces the one attached before. */
    data class Attach(
        val filename: String,
        val mimeType: String,
        val base64: String,
        val source: InboxCaptureAttachmentSource,
    ) : InboxCaptureAction

    data object RemoveAttachment : InboxCaptureAction

    /** Sends the capture: [text], captured on [day] (`YYYY-MM-DD`) at [time] (`HH:mm`). */
    data class Submit(val text: String, val day: String, val time: String) : InboxCaptureAction

    /** Forgets the failure of the last capture and of the last change. */
    data object DismissFailure : InboxCaptureAction

    /** Replaces the text of the item [itemId] already captured, [stored], with [text]; the same text is not written. */
    data class EditText(val itemId: String, val text: String, val stored: String?) : InboxCaptureAction

    /** Gives the item [itemId] the type [typeId], one of [InboxCaptureState.types]. */
    data class ChangeType(val itemId: String, val typeId: String) : InboxCaptureAction

    /** Moves the item [itemId] to [time] (`HH:mm`) of its day. */
    data class ChangeTime(val itemId: String, val time: String) : InboxCaptureAction

    /** Attaches a file, given as Base64 text of its bytes, to the item [itemId]. */
    data class AttachToItem(
        val itemId: String,
        val filename: String,
        val mimeType: String,
        val base64: String,
        val source: InboxCaptureAttachmentSource,
    ) : InboxCaptureAction

    /** Takes the attachment [attachmentId] away from the item [itemId]. */
    data class RemoveItemAttachment(val itemId: String, val attachmentId: String) : InboxCaptureAction

    /** Deletes the item [itemId] and what its processing made. */
    data class DeleteItem(val itemId: String) : InboxCaptureAction
}

sealed interface InboxCaptureEffect {
    /** The capture is in the Inbox: the host clears its text and shows the day again. */
    data object Captured : InboxCaptureEffect

    /** An item already captured was changed or deleted: the host shows the day again. */
    data object Changed : InboxCaptureEffect
}
