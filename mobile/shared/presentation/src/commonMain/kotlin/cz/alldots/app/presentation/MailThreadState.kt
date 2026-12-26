package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.core.MailRefusal
import cz.alldots.app.core.ProjectMailMissing

enum class MailThreadPhase { LOADING, CONTENT, ERROR }

/**
 * Saving an attachment into Files: not asked for ([IDLE]), on its way ([SAVING]), done in this screen ([SAVED]) or
 * failed ([FAILED]), when it can be asked for again.
 */
enum class MailAttachmentSavePhase { IDLE, SAVING, SAVED, FAILED }

/**
 * A file attached to a message; the project it is stored under follows the thread's until someone changes it.
 * [fileItemId] is the Files item it is saved as, which opens it; without one it can be saved. [saveFailure] and
 * [saveUnavailable] say why the last save failed. [spaceCopies] are its copies into
 * the projects the thread is linked to, by project; a project without an entry has none.
 */
data class MailAttachmentItem(
    val attachmentId: String,
    val filename: String,
    val contentType: String,
    val byteSize: Long,
    val project: MailLinkedValue,
    val fileItemId: String?,
    val savePhase: MailAttachmentSavePhase,
    val saveFailure: FailureKind?,
    val saveUnavailable: MailContentUnavailable?,
    val spaceCopies: Map<MailSpaceProjectRef, MailAttachmentCopy> = emptyMap(),
)

/**
 * Where the body of a message is: shown ([READY]), only at the mail provider and not asked for yet ([REMOTE]), being
 * fetched from it ([LOADING]) or not fetched ([FAILED]), when it can be asked for again.
 */
enum class MailBodyPhase { READY, REMOTE, LOADING, FAILED }

/**
 * One message of the thread. [bodyText] is the body while [bodyPhase] is [MailBodyPhase.READY], else empty; [preview]
 * is the short snippet the server keeps for every message. [bodyFailure] and [bodyUnavailable] say why the body could
 * not be fetched.
 */
data class MailMessageItem(
    val emailId: String,
    val fromName: String,
    val fromAddress: String,
    val own: Boolean,
    val toNames: List<String>,
    val date: String?,
    val bodyText: String,
    val preview: String?,
    val bodyPhase: MailBodyPhase,
    val bodyFailure: FailureKind?,
    val bodyUnavailable: MailContentUnavailable?,
    val attachments: List<MailAttachmentItem>,
    val expanded: Boolean,
    val ccNames: List<String> = emptyList(),
    /**
     * The body as sanitized HTML while [bodyPhase] is [MailBodyPhase.READY]; `null` for a
     * message of plain text and on a screen that does not show HTML.
     */
    val bodyHtml: String? = null,
    val remoteImages: MailRemoteImages = MailRemoteImages.NONE,
    /** Why a message of a shared project's mail has no text there; then only its [preview] is shown. */
    val missing: ProjectMailMissing? = null,
)

/**
 * The images of a message that lie on other servers, which learn from a request that the message was opened: there are
 * none ([NONE]), [bodyHtml][MailMessageItem.bodyHtml] leaves them out ([BLOCKED]) until the person asks for them
 * ([LOADING]), names them ([SHOWN]), or they could not be asked for ([FAILED]).
 */
enum class MailRemoteImages { NONE, BLOCKED, LOADING, SHOWN, FAILED }

/** An unsent draft of the thread other than Semp's reply, to go on writing in the editor. */
data class MailThreadDraft(
    val id: String,
    val date: String?,
    val toNames: List<String>,
    val preview: String,
)

/** A task made from the thread. [people] holds the names of the people of the conversation, joined by the app. */
data class MailTaskItem(
    val id: String,
    val name: String,
    val date: String?,
    val done: Boolean,
    val project: MailLinkedValue,
    val peopleNames: List<String>,
    val peopleLink: MailLinkInfo?,
)

/** The reply Semp prepared as a draft of the thread; [body] is its text, which the person may change before sending. */
data class MailSempDraft(val id: String, val body: String, val recipients: List<String>)

/**
 * One thread. [archivedOrTrashed] is `true` when every message of it sits in the archive or the trash, where the
 * toolbar offers to restore it. [sentFrom] names the mailbox a reply was sent from, until the screen is left.
 * [actionFailed] says a flag, move, task, reload or a write of [space] whose sheet is closed did not go through.
 * [sendRefusal] and [actionRefusal] name the reason the server gave for refusing the send or the flag or move, next to
 * [sendFailure] and [actionFailed]; [MailThreadSpaceState.failure] does for a write of [space]. [space] is the thread's
 * link to a project of a space with what the person does through it. [seenIn] names the shared projects whose members
 * will read [draft] once it is sent; a send that finds more of them shows them and waits to be asked again.
 */
data class MailThreadState(
    val phase: MailThreadPhase = MailThreadPhase.LOADING,
    val failure: FailureKind? = null,
    val refreshing: Boolean = false,
    val subject: String = "",
    val senderName: String = "",
    val senderAddress: String = "",
    val senderRelationship: String? = null,
    val mailboxNames: List<String> = emptyList(),
    val messageCount: Int = 0,
    val flagged: Boolean = false,
    val company: MailLinkedValue = MailLinkedValue(null, null),
    val project: MailLinkedValue = MailLinkedValue(null, null),
    val messages: List<MailMessageItem> = emptyList(),
    val tasks: List<MailTaskItem> = emptyList(),
    val draft: MailSempDraft? = null,
    val sendPhase: MailSendPhase = MailSendPhase.IDLE,
    val sendFailure: FailureKind? = null,
    val sendRefusal: MailRefusal? = null,
    val sentFrom: String? = null,
    val archivedOrTrashed: Boolean = false,
    val canReply: Boolean = false,
    val acting: Boolean = false,
    val creatingTask: Boolean = false,
    val actionFailed: Boolean = false,
    val actionRefusal: MailRefusal? = null,
    val space: MailThreadSpaceState = MailThreadSpaceState(),
    /** The drafts of the thread besides [draft], oldest first. */
    val otherDrafts: List<MailThreadDraft> = emptyList(),
    val seenIn: List<String> = emptyList(),
)

enum class MailThreadMove { ARCHIVE, TRASH, RESTORE }

sealed interface MailThreadTarget {
    /** A reply, reply-all or forward of the thread's last message in the editor. */
    data class Reply(val mode: MailReplyMode) : MailThreadTarget
    data class Task(val taskId: String) : MailThreadTarget

    /** The Files item a saved attachment is. */
    data class File(val fileItemId: String) : MailThreadTarget

    /** The linked project, the task made last or a copied attachment, in its space. */
    data class InSpace(val item: MailSpaceItem) : MailThreadTarget
}

sealed interface MailThreadAction {
    data object Retry : MailThreadAction
    data object Refresh : MailThreadAction

    /** Reads the thread again without marking it read, for a change nobody has seen yet. */
    data object Reload : MailThreadAction

    /** Opens or closes a message; opening one whose body is only at the provider fetches it. */
    data class ToggleMessage(val emailId: String) : MailThreadAction

    /** What the thread asks the mail provider for: a body, its images, an attachment. */
    sealed interface Fetch : MailThreadAction

    /**
     * Fetches the body of a message that is only at the provider again, after it failed; [remoteImages] reads any
     * message again with the images that lie on other servers.
     */
    data class LoadBody(val emailId: String, val remoteImages: Boolean = false) : Fetch

    /** Saves an attachment of a message into Files. */
    data class SaveAttachment(val emailId: String, val attachmentId: String) : Fetch

    /** Copies an attachment of a message into [project], one of the shared projects the thread is linked to. */
    data class CopyAttachment(
        val emailId: String,
        val attachmentId: String,
        val project: MailSpaceProjectRef,
    ) : MailThreadAction
    data class Space(val action: MailThreadSpaceAction) : MailThreadAction
    data object ToggleFlag : MailThreadAction

    /** What the person does to be done with the thread; it closes the screen, except a move back to the inbox. */
    sealed interface PutAway : MailThreadAction

    /** Marks the thread unread again, which its opening had marked read. */
    data object MarkUnread : PutAway

    /** Moves the thread to the archive or the trash, or back to the inbox. */
    data class Move(val to: MailThreadMove) : PutAway

    /** What is done with the reply Semp prepared. */
    sealed interface Drafting : MailThreadAction

    /**
     * Offers the draft [draftId] as Semp's reply, for a draft the thread does not name itself: one the mail provider has
     * not got yet, or one that changed in the editor. A draft of another thread or of the person's own is not offered,
     * and one that is gone leaves the thread.
     */
    data class ShowDraft(val draftId: String) : Drafting

    /** Sends Semp's draft with [body] as its text; a text other than the stored one is saved first. */
    data class SendDraft(val body: String) : Drafting
    data object AddTask : MailThreadAction

    /** Saves [body] when it differs from the stored text, then opens Semp's draft in the editor. */
    data class EditDraft(val body: String) : Drafting

    /** Asks the app to show [target]: a reply in the editor, a task, a saved attachment or something of a space. */
    data class Open(val target: MailThreadTarget) : MailThreadAction
    data object DismissFailure : MailThreadAction
}

sealed interface MailThreadEffect {
    /** The thread was moved away or is gone; the screen goes back. */
    data object Close : MailThreadEffect
    data class Compose(val start: MailComposeStart) : MailThreadEffect
    data class OpenTask(val taskId: String) : MailThreadEffect

    /** Shows the Files item of a saved attachment, which previews the file and hands it to other apps. */
    data class OpenFile(val fileItemId: String) : MailThreadEffect

    data class OpenInSpace(val item: MailSpaceItem) : MailThreadEffect
}
