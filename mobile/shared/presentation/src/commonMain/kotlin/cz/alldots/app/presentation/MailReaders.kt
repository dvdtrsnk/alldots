package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailRepository
import cz.alldots.app.domain.MailWrite
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.mailAttempt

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
        // A read that failed unexpectedly does not say there is no own conversation.
        own == null && start.ownThreadId != null -> MailWrite.Failed(null)
        own is RepositoryResult.Failure && own.kind != FailureKind.NOT_FOUND -> MailWrite.Failed(own.kind)
        else -> MailWrite.Done(usable ?: senders.firstOrNull()?.mailboxId)
    }
}
