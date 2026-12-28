package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind

private const val DRAFTS_PURPOSE = "drafts"

fun MailMessage.isDraft(): Boolean = folderPurpose == DRAFTS_PURPOSE

/** The message of this conversation a reply answers ([replySourceOf]). */
fun MailThreadDetail.replySource(): MailMessage? = replySourceOf(messages.filterNot { it.isDraft() }) { it.own }

/**
 * The mailbox a reply from a project's mail is written from, of the [usable] ones, the default one first: that of the
 * person's own conversation [ownThreadId] when it is usable, else the default one; `null` without a mailbox. A read of
 * the own conversation that fails names no mailbox, unless it says there is no such conversation.
 */
suspend fun MailRepository.replyMailbox(ownThreadId: String?, usable: List<String>): MailWrite<String?> {
    if (ownThreadId == null) return MailWrite.Done(usable.firstOrNull())
    val own = mailAttempt { thread(ownThreadId) }
    val received = (own as? RepositoryResult.Content)?.value?.replySource()?.mailboxId
    return when {
        // A read that failed unexpectedly does not say there is no own conversation.
        own == null -> MailWrite.Failed(null)
        own is RepositoryResult.Failure && own.kind != FailureKind.NOT_FOUND -> MailWrite.Failed(own.kind)
        else -> MailWrite.Done(received?.takeIf { it in usable } ?: usable.firstOrNull())
    }
}
