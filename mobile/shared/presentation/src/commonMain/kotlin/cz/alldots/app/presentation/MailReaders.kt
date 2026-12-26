package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftMode
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then

/** Who of the shared projects will read a draft once it is sent, by the names of those projects. */
internal class MailReaders(
    private val mail: MailRepository,
    private val drafts: MailDraftRepository,
    private val sharing: MailSpaceSharing,
) {
    /** For [draft] as it was just read, whose conversation is read for the projects it is linked to. */
    suspend fun of(draft: MailDraft): RepositoryResult<List<String>> =
        linked(draft).then { names(draft, it) }

    /** As [of], for a draft read a while ago: what it answers is read again too. */
    suspend fun again(draft: MailDraft): RepositoryResult<List<String>> =
        if (draft.replyTo == null) of(draft) else drafts.read(draft.id).then { of(it) }

    /** For [draft] in a conversation that is linked to [linked]. */
    suspend fun names(draft: MailDraft, linked: List<MailSpaceProject>): RepositoryResult<List<String>> {
        // A forward begins a conversation of its own, which is added to no project.
        val answered = draft.replyTo?.takeIf { draft.mode != MailDraftMode.FORWARD && it.projectIds.isNotEmpty() }
        return sharing.readers(linked, answered?.message?.spaceId)
    }

    private suspend fun linked(draft: MailDraft): RepositoryResult<List<MailSpaceProject>> {
        val threadId = draft.threadId ?: return RepositoryResult.Content(emptyList())
        val read = mail.thread(threadId).map { it.spaceProjects }
        val isGone = read is RepositoryResult.Failure && read.kind == FailureKind.NOT_FOUND
        return if (isGone) RepositoryResult.Content(emptyList()) else read
    }
}

/**
 * The mailbox a reply from a project's mail is written from: that of the person's own conversation when they have one,
 * else the default one, which is the first; `null` without a mailbox and for any other [start].
 */
internal suspend fun MailRepository.replyMailbox(
    start: MailComposeStart,
    senders: List<MailSender>,
): MailWrite<String?> {
    val own = (start as? MailComposeStart.ProjectReply)?.ownThreadId?.let { id -> mailAttempt { thread(id) } }
    val received = (own as? RepositoryResult.Content)?.value?.replySource()?.mailboxId
    val usable = received?.takeIf { id -> senders.any { it.mailboxId == id } }
    return when {
        start !is MailComposeStart.ProjectReply -> MailWrite.Done(null)
        own is RepositoryResult.Failure && own.kind != FailureKind.NOT_FOUND -> MailWrite.Failed(own.kind)
        else -> MailWrite.Done(usable ?: senders.firstOrNull()?.mailboxId)
    }
}
