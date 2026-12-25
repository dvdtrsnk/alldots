package cz.alldots.app.presentation

import cz.alldots.app.domain.MailContentRepository
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailThreadDetail
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The bodies a thread fetches from the mail provider and the attachments it saves into Files and copies into the space
 * it is linked to. Each message, each save and each copy keeps its own state in [fetches], which the thread lays over
 * what the server sent ([messageItems]), so none holds up another. [detail] and [expanded] read the thread the screen
 * shows; [copyAnswered] runs once the server made a copy, with `null`, or refused it, with the failure.
 */
@Suppress("LongParameterList") // Where it reads the thread from and whom it tells.
internal class MailThreadFetchFlow(
    private val host: FlowHost<MailThreadState, MailThreadEffect>,
    private val content: MailContentRepository,
    private val sharing: MailSpaceSharing,
    showsHtml: Boolean,
    private val detail: () -> MailThreadDetail?,
    private val expanded: () -> Set<String>,
    private val copyAnswered: (MailSpaceFailure?) -> Unit,
) {
    var fetches = MailThreadFetches(showsHtml)
        private set

    fun onAction(action: MailThreadAction.Fetch) = when (action) {
        is MailThreadAction.LoadBody ->
            if (action.remoteImages) loadImages(action.emailId) else fetchBody(action.emailId)
        is MailThreadAction.SaveAttachment -> saveAttachment(action.emailId, action.attachmentId)
    }

    /** Fetches the body of [emailId] when it is only at the provider and neither fetched nor being fetched. */
    fun fetchBody(emailId: String) {
        val message = detail()?.shownMessages()?.firstOrNull { it.emailId == emailId }
        val known = fetches.bodies[emailId]
        val needed = message?.isRemote() == true && (known == null || known is MailBodyFetch.Failed)
        if (!needed) return
        change { it.copy(bodies = it.bodies + (emailId to MailBodyFetch.Loading)) }
        host.scope.launch {
            val result = mailFetch { content.messageContent(emailId) }
            ensureActive()
            val fetched = when (result) {
                is MailFetch.Done -> MailBodyFetch.Loaded(result.value.bodyText, result.value.bodyHtml)
                is MailFetch.Failed -> MailBodyFetch.Failed(result.failure, result.unavailable)
            }
            change { it.copy(bodies = it.bodies + (emailId to fetched)) }
        }
    }

    /** Reads [emailId] with the images of other servers, unless they are shown or on their way. */
    private fun loadImages(emailId: String) {
        val known = fetches.images[emailId]
        val shown = detail()?.shownMessages()?.any { it.emailId == emailId } == true
        if (!shown || (known != null && known != MailImagesFetch.Failed)) return
        change { it.copy(images = it.images + (emailId to MailImagesFetch.Loading)) }
        host.scope.launch {
            val result = mailFetch { content.messageContent(emailId, allowRemoteImages = true) }
            ensureActive()
            val images = when (result) {
                is MailFetch.Done -> MailImagesFetch.Loaded(result.value.bodyHtml)
                is MailFetch.Failed -> MailImagesFetch.Failed
            }
            change { it.copy(images = it.images + (emailId to images)) }
        }
    }

    /** Saves the attachment [attachmentId] of the shown message [emailId], unless it is being saved already. */
    private fun saveAttachment(emailId: String, attachmentId: String) {
        if (!isShown(emailId, attachmentId) || fetches.saves[attachmentId] == MailAttachmentSave.Saving) return
        change { it.copy(saves = it.saves + (attachmentId to MailAttachmentSave.Saving)) }
        host.scope.launch {
            val result = mailFetch { content.saveAttachment(emailId, attachmentId) }
            ensureActive()
            val saved = when (result) {
                is MailFetch.Done -> MailAttachmentSave.Saved(result.value)
                is MailFetch.Failed -> MailAttachmentSave.Failed(result.failure, result.unavailable)
            }
            change { it.copy(saves = it.saves + (attachmentId to saved)) }
        }
    }

    /**
     * Copies the attachment [attachmentId] of the shown message [emailId] into [project], which the thread is linked
     * to, unless it is being copied there already or the space does not have that project any more.
     */
    fun copyAttachment(emailId: String, attachmentId: String, project: MailSpaceProject) {
        val linked = project in detail()?.spaceProjects.orEmpty()
        val usable = host.state.space.links.any { it.project == project.toRef() && it.usable }
        if (!linked || !usable || !isShown(emailId, attachmentId)) return
        val key = MailAttachmentCopyKey(attachmentId, project)
        if (fetches.copies[key]?.phase == MailAttachmentSavePhase.SAVING) return
        change { it.copy(copies = it.copies + (key to MailAttachmentCopy(MailAttachmentSavePhase.SAVING))) }
        host.scope.launch {
            val result = mailSpaceWrite { sharing.copyAttachment(emailId, attachmentId, project) }
            ensureActive()
            val copy = when (result) {
                is MailSpaceWrite.Done -> MailAttachmentCopy(
                    MailAttachmentSavePhase.SAVED,
                    MailSpaceItem(MailSpaceItemKind.FILE, result.value.spaceId, result.value.itemId),
                )
                is MailSpaceWrite.Failed ->
                    MailAttachmentCopy(MailAttachmentSavePhase.FAILED, failure = result.failure)
            }
            change { it.copy(copies = it.copies + (key to copy)) }
            if (result.wasAnswered) copyAnswered((result as? MailSpaceWrite.Failed)?.failure)
        }
    }

    private fun isShown(emailId: String, attachmentId: String): Boolean {
        val message = detail()?.shownMessages()?.firstOrNull { it.emailId == emailId }
        return message != null && message.attachments.any { it.attachmentId == attachmentId }
    }

    /** Shows the messages of the thread again after its link changed, which the copies belong to. */
    fun linkChanged() = change { it }

    /** Records what was fetched, saved or copied and, while the thread is shown, shows its messages again with it. */
    private fun change(transform: (MailThreadFetches) -> MailThreadFetches) {
        fetches = transform(fetches)
        val shown = detail() ?: return
        val open = expanded()
        host.update {
            if (it.phase == MailThreadPhase.CONTENT) it.copy(messages = shown.messageItems(open, fetches)) else it
        }
    }
}
