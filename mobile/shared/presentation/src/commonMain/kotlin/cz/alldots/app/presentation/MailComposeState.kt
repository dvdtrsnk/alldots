package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailRefusal

enum class MailComposePhase { LOADING, EDITING, ERROR }

data class MailRecipient(val name: String, val address: String)

/** A mailbox the message can be sent from, with the address it is sent as. */
data class MailSender(val mailboxId: String, val name: String, val address: String)

data class MailSuggestion(val name: String, val address: String, val relationship: String?)

/**
 * A message being written. The subject and the text belong to the screen's fields: [initialSubject] and [initialBody]
 * seed them once when the draft is ready (a reply starts with the quote the server wrote), and the fields come back with
 * [MailComposeAction.Send]. [invalidAddress] says the last typed recipient was no address; [discardFailed] says leaving
 * could not remove the draft that was made for this message, so that leaving again keeps it. [refusal] and
 * [sendRefusal] name the reason the server gave for refusing the reply's draft or the send, next to [failure] and
 * [sendFailure]. [seenIn] names the shared projects whose members will read what is sent; a send that finds more of
 * them shows them and waits to be asked again.
 */
data class MailComposeState(
    val phase: MailComposePhase = MailComposePhase.LOADING,
    val failure: FailureKind? = null,
    val refusal: MailRefusal? = null,
    val senders: List<MailSender> = emptyList(),
    val senderId: String? = null,
    val to: List<MailRecipient> = emptyList(),
    val cc: List<MailRecipient> = emptyList(),
    val initialSubject: String = "",
    val initialBody: String = "",
    val suggestions: List<MailSuggestion> = emptyList(),
    val invalidAddress: Boolean = false,
    val sendPhase: MailSendPhase = MailSendPhase.IDLE,
    val sendFailure: FailureKind? = null,
    val sendRefusal: MailRefusal? = null,
    val sentFrom: String? = null,
    val discardFailed: Boolean = false,
    val bcc: List<MailRecipient> = emptyList(),
    val attachments: List<MailComposeAttachment> = emptyList(),
    val savePhase: MailDraftSavePhase = MailDraftSavePhase.IDLE,
    val saveFailure: FailureKind? = null,
    val saveRefusal: MailRefusal? = null,
    val seenIn: List<String> = emptyList(),
)

/** The header a recipient is in. */
enum class MailRecipientField { TO, CC, BCC }

/** Saving the message as a draft to go on with later; [FAILED] can be asked for again. */
enum class MailDraftSavePhase { IDLE, SAVING, SAVED, FAILED }

enum class MailComposeAttachmentPhase { UPLOADING, READY, FAILED }

/**
 * A file of the message. [id] stays the same while it is uploaded and after; [failure] and [refusal] say why it was not
 * attached.
 */
data class MailComposeAttachment(
    val id: String,
    val filename: String,
    val byteSize: Long,
    val phase: MailComposeAttachmentPhase,
    val failure: FailureKind? = null,
    val refusal: MailRefusal? = null,
)

/** A file of the device to attach; its bytes are in [base64], because Swift has no byte array of Kotlin's. */
data class MailComposeFile(val filename: String, val mimeType: String, val base64: String)

sealed interface MailComposeAction {
    data object Retry : MailComposeAction

    /** What is done with the people the message goes to. */
    sealed interface Addressing : MailComposeAction

    /** Looks for people whose name or address contains [text]; blank text clears the suggestions. */
    data class SearchContacts(val text: String) : Addressing
    data class AddRecipient(
        val name: String,
        val address: String,
        val field: MailRecipientField = MailRecipientField.TO,
    ) : Addressing

    /** A typed address; text that is no address raises [MailComposeState.invalidAddress]. */
    data class AddAddress(
        val text: String,
        val field: MailRecipientField = MailRecipientField.TO,
    ) : Addressing

    /** Takes [address] off [field], or off the recipients and the copies when no field is named. */
    data class RemoveRecipient(val address: String, val field: MailRecipientField? = null) : Addressing
    data class SelectSender(val mailboxId: String) : MailComposeAction
    data class Send(val subject: String, val body: String) : MailComposeAction

    /**
     * Attaches [files] one after the other. The server keeps them with the draft, so a message without one is saved
     * first, with [subject] and [body] as they are now.
     */
    data class AttachFiles(val files: List<MailComposeFile>, val subject: String, val body: String) : MailComposeAction
    data class RemoveAttachment(val id: String) : MailComposeAction

    /** Saves the message as a draft that stays when the screen is left; [close] leaves once it is saved. */
    data class SaveDraft(val subject: String, val body: String, val close: Boolean) : MailComposeAction

    /** Deletes the draft, also one that was there before, and leaves. */
    data object Discard : MailComposeAction

    /** Leaves; a draft that was made only for this message is discarded first. */
    data object Cancel : MailComposeAction
}

sealed interface MailComposeEffect {
    data object Close : MailComposeEffect
}
