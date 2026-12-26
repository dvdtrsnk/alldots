package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind

/** Who of the shared projects will read a draft once it is sent, by the names of those projects. */
class MailDraftReaders(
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
