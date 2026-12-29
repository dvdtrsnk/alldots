package cz.alldots.app.data

import cz.alldots.app.core.ProjectMailMissing
import cz.alldots.app.domain.MailAdder
import cz.alldots.app.domain.MailNamedRef
import cz.alldots.app.domain.ProjectMailMessage
import cz.alldots.app.domain.ProjectMailRow
import kotlinx.serialization.Serializable

// The wire shapes of the mail of a shared project: those of personal mail without account, folder and flags.

@Serializable
internal data class MailAdderDto(val userId: String, val displayName: String? = null)

@Serializable
internal data class ProjectMailRowDto(
    val threadId: String,
    val subject: String = "",
    val lastMessageAt: String,
    val lastSender: MailAddressDto,
    val messageCount: Int = 0,
    val preview: String? = null,
    val hasAttachment: Boolean = false,
    val project: MailNamedDto? = null,
    val addedBy: List<MailAdderDto> = emptyList(),
    val mine: String? = null,
)

@Serializable
internal data class ProjectMailPageDto(
    val threads: List<ProjectMailRowDto> = emptyList(),
    val nextCursor: String? = null,
)

@Serializable
internal data class ProjectMailMessageDto(
    val emailId: String,
    val isOwn: Boolean = false,
    val from: MailAddressDto? = null,
    val to: List<MailAddressDto> = emptyList(),
    val cc: List<MailAddressDto> = emptyList(),
    val date: String? = null,
    val bodyText: String = "",
    val bodyHtml: String = "",
    val contentState: MailContentStateDto = MailContentStateDto.FULL,
    val preview: String? = null,
    val attachments: List<MailAttachmentDto> = emptyList(),
)

@Serializable
internal data class ProjectMailThreadDto(
    val threadId: String,
    val itemId: String,
    val subject: String = "",
    val projects: List<MailNamedDto> = emptyList(),
    val messages: List<ProjectMailMessageDto> = emptyList(),
    val tasks: List<MailTaskDto> = emptyList(),
    val addedBy: List<MailAdderDto> = emptyList(),
    val mine: String? = null,
    val canRemove: Boolean = false,
)

/** The answer of `GET /api/mail/messages/:emailId/content` of a space; [reason] says why a `remote` one has no text. */
@Serializable
internal data class ProjectMailContentDto(
    val emailId: String,
    val contentState: MailContentStateDto = MailContentStateDto.FULL,
    val reason: String? = null,
    val bodyText: String = "",
    val bodyHtml: String = "",
    val attachments: List<MailAttachmentDto> = emptyList(),
)

/** A member who gave no name has an empty one. */
internal fun MailAdderDto.toDomain() = MailAdder(userId, displayName.orEmpty())

internal fun ProjectMailRowDto.toDomain() = ProjectMailRow(
    threadId = threadId,
    subject = subject,
    lastMessageAt = lastMessageAt,
    senderName = lastSender.name,
    senderAddress = lastSender.address,
    messageCount = messageCount,
    preview = preview,
    hasAttachment = hasAttachment,
    project = project?.let { MailNamedRef(it.id, it.name) },
    addedBy = addedBy.map { it.toDomain() },
    ownThreadId = mine,
)

/** [content] is what the content route answered for a message the thread names `remote`, if it did. */
internal fun ProjectMailMessageDto.toDomain(content: ProjectMailContentDto?): ProjectMailMessage {
    val arrived = content?.takeIf { it.contentState != MailContentStateDto.REMOTE }
    return ProjectMailMessage(
        emailId = emailId,
        own = isOwn,
        from = from?.toDomain(),
        to = to.map { it.toDomain() },
        cc = cc.map { it.toDomain() },
        date = date,
        bodyText = arrived?.bodyText ?: bodyText,
        bodyHtml = arrived?.bodyHtml ?: bodyHtml,
        preview = preview,
        attachments = attachments.map { it.toDomain() },
        missing = content?.takeIf { it.contentState == MailContentStateDto.REMOTE }?.let { missingOf(it.reason) },
    )
}

private val MISSING: Map<String, ProjectMailMissing> = mapOf(
    "pending" to ProjectMailMissing.PENDING,
    "mailboxUnavailable" to ProjectMailMissing.MAILBOX_UNAVAILABLE,
    "reauthorizationRequired" to ProjectMailMissing.REAUTHORIZATION_REQUIRED,
    "messageNotFound" to ProjectMailMissing.MESSAGE_NOT_FOUND,
    "providerUnreachable" to ProjectMailMissing.PROVIDER_UNREACHABLE,
    "attachmentTooLarge" to ProjectMailMissing.ATTACHMENT_TOO_LARGE,
)

/** No reason means the server has not read the message yet. */
private fun missingOf(reason: String?): ProjectMailMissing =
    if (reason == null) ProjectMailMissing.PENDING else MISSING[reason] ?: ProjectMailMissing.PROVIDER_UNREACHABLE
