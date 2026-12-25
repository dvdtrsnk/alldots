package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.domain.MailAttachment
import cz.alldots.app.domain.MailContentState
import cz.alldots.app.domain.MailMessage
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailThreadDetail

/** A body the screen fetched from the provider for a message the server holds only as an index entry. */
internal sealed interface MailBodyFetch {
    data object Loading : MailBodyFetch

    data class Loaded(val bodyText: String, val bodyHtml: String = "") : MailBodyFetch

    data class Failed(val failure: FailureKind?, val unavailable: MailContentUnavailable?) : MailBodyFetch
}

/** The HTML of a message with the images of other servers, which the person asked for. */
internal sealed interface MailImagesFetch {
    data object Loading : MailImagesFetch

    data class Loaded(val bodyHtml: String) : MailImagesFetch

    data object Failed : MailImagesFetch
}

/** An attachment save the screen asked for. */
internal sealed interface MailAttachmentSave {
    data object Saving : MailAttachmentSave

    data class Saved(val fileItemId: String) : MailAttachmentSave

    data class Failed(val failure: FailureKind?, val unavailable: MailContentUnavailable?) : MailAttachmentSave
}

/** An attachment and the project of a space it is copied into. */
internal data class MailAttachmentCopyKey(val attachmentId: String, val project: MailSpaceProject)

/**
 * What the screen fetched, saved and copied itself, by message and by attachment id, laid over the thread the server
 * sent. A copy belongs to one project, so a thread linked to another one can be copied from again.
 */
internal data class MailThreadFetches(
    /** Whether the screen shows the HTML of the messages; finding out about it costs a scan of every body. */
    val showsHtml: Boolean,
    val bodies: Map<String, MailBodyFetch> = emptyMap(),
    val saves: Map<String, MailAttachmentSave> = emptyMap(),
    val copies: Map<MailAttachmentCopyKey, MailAttachmentCopy> = emptyMap(),
    val images: Map<String, MailImagesFetch> = emptyMap(),
)

internal fun MailAttachment.toItem(
    save: MailAttachmentSave?,
    copies: Map<MailSpaceProjectRef, MailAttachmentCopy>,
): MailAttachmentItem {
    val failed = save as? MailAttachmentSave.Failed
    return MailAttachmentItem(
        attachmentId = attachmentId,
        filename = filename,
        contentType = contentType,
        byteSize = byteSize,
        project = MailLinkedValue(project?.name, projectLink.toInfo()),
        fileItemId = (save as? MailAttachmentSave.Saved)?.fileItemId ?: fileItemId,
        savePhase = when (save) {
            null -> MailAttachmentSavePhase.IDLE
            MailAttachmentSave.Saving -> MailAttachmentSavePhase.SAVING
            is MailAttachmentSave.Saved -> MailAttachmentSavePhase.SAVED
            is MailAttachmentSave.Failed -> MailAttachmentSavePhase.FAILED
        },
        saveFailure = failed?.failure,
        saveUnavailable = failed?.unavailable,
        spaceCopies = copies,
    )
}

/** A tag of sanitized HTML; a message of plain text has none, because the server escapes what is not markup. */
private val HTML_TAG = Regex("<[a-z][a-z0-9]*[\\s/>]", RegexOption.IGNORE_CASE)

/** An image without an address, which is what the server leaves of an image on another server. */
private val HELD_IMAGE = Regex("<img(?![^>]*\\ssrc=)[^>]*>", RegexOption.IGNORE_CASE)

internal fun String?.remoteImages(asked: MailImagesFetch?): MailRemoteImages = when (asked) {
    MailImagesFetch.Loading -> MailRemoteImages.LOADING
    is MailImagesFetch.Loaded -> MailRemoteImages.SHOWN
    MailImagesFetch.Failed -> MailRemoteImages.FAILED
    null -> if (this?.contains(HELD_IMAGE) == true) MailRemoteImages.BLOCKED else MailRemoteImages.NONE
}

/** [html] when it is HTML rather than plain text. */
internal fun htmlOrNull(html: String): String? = html.takeIf(HTML_TAG::containsMatchIn)

/** Whether the screen has to fetch the body of this message from the provider before it can show it. */
internal fun MailMessage.isRemote() = contentState == MailContentState.REMOTE

private fun MailMessage.toItem(
    expanded: Boolean,
    fetches: MailThreadFetches,
    spaceProjects: List<MailSpaceProject>,
): MailMessageItem {
    val fetched = if (isRemote()) fetches.bodies[emailId] else null
    val failed = fetched as? MailBodyFetch.Failed
    val phase = if (!isRemote()) {
        MailBodyPhase.READY
    } else {
        when (fetched) {
            null -> MailBodyPhase.REMOTE
            MailBodyFetch.Loading -> MailBodyPhase.LOADING
            is MailBodyFetch.Loaded -> MailBodyPhase.READY
            is MailBodyFetch.Failed -> MailBodyPhase.FAILED
        }
    }
    val images = fetches.images[emailId]
    val html = when {
        !fetches.showsHtml -> null
        images is MailImagesFetch.Loaded -> images.bodyHtml
        fetched is MailBodyFetch.Loaded -> fetched.bodyHtml
        else -> bodyHtml
    }?.takeIf(HTML_TAG::containsMatchIn)
    return MailMessageItem(
        emailId = emailId,
        fromName = from?.label().orEmpty(),
        fromAddress = from?.address.orEmpty(),
        own = own,
        toNames = to.map { it.label() },
        date = date,
        bodyText = if (isRemote()) (fetched as? MailBodyFetch.Loaded)?.bodyText.orEmpty() else bodyText,
        preview = preview,
        bodyPhase = phase,
        bodyFailure = failed?.failure,
        bodyUnavailable = failed?.unavailable,
        attachments = attachments.map {
            val copies = spaceProjects.mapNotNull { project ->
                fetches.copies[MailAttachmentCopyKey(it.attachmentId, project)]?.let { copy -> project.toRef() to copy }
            }
            it.toItem(fetches.saves[it.attachmentId], copies.toMap())
        },
        expanded = expanded,
        ccNames = cc.map { it.label() },
        bodyHtml = html,
        remoteImages = html.remoteImages(images),
    )
}

/** The messages as the screen shows them, open or closed, with what it fetched and saved laid over them. */
internal fun MailThreadDetail.messageItems(expanded: Set<String>, fetches: MailThreadFetches): List<MailMessageItem> =
    shownMessages().map { it.toItem(it.emailId in expanded, fetches, spaceProjects) }
