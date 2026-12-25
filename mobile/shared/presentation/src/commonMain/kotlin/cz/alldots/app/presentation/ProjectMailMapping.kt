package cz.alldots.app.presentation

import cz.alldots.app.domain.MailAttachment
import cz.alldots.app.domain.ProjectMailMessage

/** A message of a project's mail as the screen shows it, with what it asked for itself laid over it. */
internal fun ProjectMailMessage.toItem(
    expanded: Boolean,
    showsHtml: Boolean,
    images: MailImagesFetch?,
    saves: Map<String, MailAttachmentSave>,
): MailMessageItem {
    val html = if (!showsHtml || missing != null) {
        null
    } else {
        htmlOrNull((images as? MailImagesFetch.Loaded)?.bodyHtml ?: bodyHtml)
    }
    return MailMessageItem(
        emailId = emailId,
        fromName = from?.label().orEmpty(),
        fromAddress = from?.address.orEmpty(),
        own = own,
        toNames = to.map { it.label() },
        date = date,
        bodyText = if (missing == null) bodyText else "",
        preview = preview,
        bodyPhase = if (missing == null) MailBodyPhase.READY else MailBodyPhase.REMOTE,
        bodyFailure = null,
        bodyUnavailable = null,
        attachments = attachments.map { it.toItem(saves[it.attachmentId], emptyMap()) },
        expanded = expanded,
        ccNames = cc.map { it.label() },
        bodyHtml = html,
        remoteImages = html.remoteImages(images),
        missing = missing,
    )
}
