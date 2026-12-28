package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

enum class ProjectMailThreadPhase { LOADING, CONTENT, ERROR }

/** A project the conversation is in. */
data class ProjectMailProject(val id: String, val name: String)

/**
 * The question before a conversation is taken out of the project [projectName]; [others] when somebody else added it
 * too or instead of the person.
 */
data class ProjectMailTakeOut(val projectId: String, val projectName: String, val others: Boolean)

/**
 * A conversation of a shared project's mail. [canEdit] is `false` for a viewer, who saves no file, makes no task and
 * takes nothing out; [canRemove] offers the taking out and [hasOwn] the person's own conversation. With several
 * projects [takeOutFrom] lists them while it is asked from which; [question] then awaits the confirmation.
 * [sempTarget] is the conversation as it is handed to Semp. [actionFailed] says an action did not go through.
 */
data class ProjectMailThreadState(
    val phase: ProjectMailThreadPhase = ProjectMailThreadPhase.LOADING,
    val failure: FailureKind? = null,
    val refreshing: Boolean = false,
    val subject: String = "",
    val projects: List<ProjectMailProject> = emptyList(),
    val addedBy: List<String> = emptyList(),
    val messages: List<MailMessageItem> = emptyList(),
    val tasks: List<MailTaskItem> = emptyList(),
    val canEdit: Boolean = false,
    val canRemove: Boolean = false,
    val canReply: Boolean = false,
    val hasOwn: Boolean = false,
    val creatingTask: Boolean = false,
    val takeOutFrom: List<ProjectMailProject> = emptyList(),
    val question: ProjectMailTakeOut? = null,
    val takingOut: Boolean = false,
    val actionFailed: Boolean = false,
    val sempTarget: SempTarget? = null,
)

sealed interface ProjectMailThreadAction {
    data object Retry : ProjectMailThreadAction
    data object Refresh : ProjectMailThreadAction
    data class ToggleMessage(val emailId: String) : ProjectMailThreadAction

    /** Reads a message again with the images of other servers, which then learn that it was opened. */
    data class ShowImages(val emailId: String) : ProjectMailThreadAction

    /** Hands the bytes of an attachment to the screen and saves nothing. */
    data class Preview(val emailId: String, val attachmentId: String) : ProjectMailThreadAction
    data class SaveAttachment(val emailId: String, val attachmentId: String) : ProjectMailThreadAction

    /** Shows the Files item of a saved attachment. */
    data class Open(val fileItemId: String) : ProjectMailThreadAction
    data object AddTask : ProjectMailThreadAction
    data class OpenTask(val taskId: String) : ProjectMailThreadAction
    data class Reply(val mode: MailReplyMode) : ProjectMailThreadAction
    data object OpenOwn : ProjectMailThreadAction

    /** Asks to take the conversation out; [projectId] names the project once it was asked from which. */
    data class TakeOut(val projectId: String? = null) : ProjectMailThreadAction
    data object ConfirmTakeOut : ProjectMailThreadAction
    data object DismissTakeOut : ProjectMailThreadAction
    data object DismissFailure : ProjectMailThreadAction
}

sealed interface ProjectMailThreadEffect {
    /** The conversation left the project or the project the person; no text of it stays. */
    data object Close : ProjectMailThreadEffect

    /** The bytes of an attachment to look at. */
    class Preview(val filename: String, val contentType: String, val bytes: ByteArray) : ProjectMailThreadEffect {
        /** The bytes as Swift takes them over. */
        @OptIn(ExperimentalEncodingApi::class)
        val base64: String get() = Base64.encode(bytes)
    }
    data class OpenFile(val fileItemId: String, val spaceId: String) : ProjectMailThreadEffect
    data class OpenTask(val taskId: String, val spaceId: String) : ProjectMailThreadEffect
    data class Compose(val start: MailComposeStart) : ProjectMailThreadEffect
    data class OpenOwnThread(val threadId: String) : ProjectMailThreadEffect
}
