package cz.alldots.app.domain

import cz.alldots.app.core.SharedMailRef

enum class MailDraftMode { NEW, REPLY, REPLY_ALL, FORWARD }

/** A saved draft of the signed-in person's mail; [version] is the `ifVersion` of its next update. */
data class MailDraft(
    val id: String,
    val mailboxId: String,
    val from: String,
    val to: List<MailAddress>,
    val cc: List<MailAddress>,
    val bcc: List<MailAddress>,
    val subject: String,
    val body: String,
    val threadId: String?,
    val mode: MailDraftMode,
    val sourceEmailId: String?,
    val createdByAgent: Boolean,
    val version: String,
    val attachments: List<MailDraftAttachment> = emptyList(),
    /** When it was last written (ISO 8601). */
    val updatedAt: String = "",
    /** The message went out; the server still answers with it, but there is nothing left to write or send. */
    val isSent: Boolean = false,
    /** The message of a shared project's mail this draft answers; `null` for any other draft. */
    val replyTo: MailDraftReply? = null,
)

/** What a draft answers in a shared project; [projectIds] are the projects whose members see that conversation. */
data class MailDraftReply(val message: SharedMailRef, val projectIds: List<String>)

/** A file of a draft; [fileItemId] is its Files item. */
data class MailDraftAttachment(val fileItemId: String, val filename: String, val byteSize: Long)

/** A file of the device on its way into a draft. */
class MailDraftFile(val filename: String, val mimeType: String, val bytes: ByteArray)

/** The fields the person edits in a draft; the server computes everything else. */
data class MailDraftFields(
    val mailboxId: String,
    val from: String,
    val to: List<MailAddress>,
    val cc: List<MailAddress>,
    val bcc: List<MailAddress>,
    val subject: String,
    val body: String,
)

/**
 * The reply, reply-all or forward of one message: the server fills recipients, subject and quote from it. The message
 * is either one of the person's own mail ([sourceEmailId]) or one of a shared project's ([replyTo]).
 */
data class MailPrefill(
    val mailboxId: String,
    val mode: MailDraftMode,
    val sourceEmailId: String?,
    val body: String,
    val replyTo: SharedMailRef? = null,
)

data class MailSentDraft(val emailId: String, val threadId: String, val mailboxName: String)
