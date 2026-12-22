package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind

enum class MailDraftsPhase { LOADING, CONTENT, ERROR }

/**
 * An unsent draft: [threadId] is the thread it answers, if any, [bySemp] says an agent wrote it. [preview] is the
 * beginning of its text without the quote.
 */
data class MailDraftItem(
    val id: String,
    val mailboxId: String,
    val threadId: String?,
    val subject: String,
    val recipients: List<String>,
    val preview: String,
    val updatedAt: String,
    val hasAttachment: Boolean,
    val bySemp: Boolean,
)

/** The unsent drafts, the one written last first. [actionFailed] says a refresh or a discard did not go through. */
data class MailDraftsState(
    val phase: MailDraftsPhase = MailDraftsPhase.LOADING,
    val failure: FailureKind? = null,
    val drafts: List<MailDraftItem> = emptyList(),
    val actionFailed: Boolean = false,
)

sealed interface MailDraftsAction {
    data object Retry : MailDraftsAction
    data object Refresh : MailDraftsAction

    /** Deletes a draft for good; the server cannot bring one back that can be written. */
    data class Discard(val draftId: String) : MailDraftsAction
    data object DismissFailure : MailDraftsAction
}
