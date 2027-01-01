package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectMailMissing
import cz.alldots.app.domain.MailAdder
import cz.alldots.app.domain.MailAddress
import cz.alldots.app.domain.MailAttachment
import cz.alldots.app.domain.MailMessageContent
import cz.alldots.app.domain.MailNamedRef
import cz.alldots.app.domain.ProjectMailMessage
import cz.alldots.app.domain.ProjectMailPage
import cz.alldots.app.domain.ProjectMailRepository
import cz.alldots.app.domain.ProjectMailRow
import cz.alldots.app.domain.ProjectMailThread
import cz.alldots.app.domain.RepositoryResult

internal val MAIL_HOUSE = MailNamedRef("p1", "House")
internal val MAIL_GARDEN = MailNamedRef("p2", "Garden")

internal fun projectMailRow(
    threadId: String,
    addedBy: List<MailAdder> = emptyList(),
    project: MailNamedRef? = MAIL_HOUSE,
    ownThreadId: String? = null,
) = ProjectMailRow(
    threadId = threadId,
    subject = "Subject $threadId",
    lastMessageAt = "2026-12-20T10:00:00Z",
    senderName = "Jan",
    senderAddress = "jan@example.com",
    messageCount = 1,
    preview = "Preview",
    hasAttachment = false,
    project = project,
    addedBy = addedBy,
    ownThreadId = ownThreadId,
)

internal fun projectMailMessage(emailId: String, missing: ProjectMailMissing? = null) = ProjectMailMessage(
    emailId = emailId,
    own = false,
    from = MailAddress("Jan", "jan@example.com"),
    to = emptyList(),
    cc = emptyList(),
    date = "2026-12-20T10:00:00Z",
    bodyText = if (missing == null) "Text of $emailId" else "",
    bodyHtml = if (missing == null) "<p>$emailId</p>" else "",
    preview = "Snippet of $emailId",
    attachments = listOf(
        MailAttachment("a-$emailId", "plan.pdf", "application/pdf", 3, true, "b1", null, null, null),
    ),
    missing = missing,
)

internal fun projectMailThread(
    messages: List<ProjectMailMessage> = listOf(projectMailMessage("m1")),
    projects: List<MailNamedRef> = listOf(MAIL_HOUSE),
    addedBy: List<MailAdder> = listOf(MailAdder("me", "Me")),
    canRemove: Boolean = true,
) = ProjectMailThread(
    threadId = "th1",
    itemId = "i1",
    databaseId = "db-threads",
    subject = "Offer",
    projects = projects,
    messages = messages,
    tasks = emptyList(),
    addedBy = addedBy,
    ownThreadId = null,
    canRemove = canRemove,
)

/** Answers what the test sets and records every call that asks for or changes something. */
internal class FakeProjectMail : ProjectMailRepository {
    val calls = mutableListOf<String>()
    var pages: (String?) -> RepositoryResult<ProjectMailPage> =
        { RepositoryResult.Content(ProjectMailPage(listOf(projectMailRow("th1")), null)) }
    var conversation: RepositoryResult<ProjectMailThread> = RepositoryResult.Content(projectMailThread())
    var written: FailureKind? = null

    /** What threads, thread and createTask wait for before they answer. */
    var beforeAnswer: suspend () -> Unit = {}

    private suspend fun asked(call: String) {
        calls += call
        beforeAnswer()
    }

    private fun <T> write(value: T): RepositoryResult<T> =
        written?.let { RepositoryResult.Failure(it) } ?: RepositoryResult.Content(value)

    override suspend fun threads(projectId: String, cursor: String?): RepositoryResult<ProjectMailPage> {
        heldBack()?.let { return it }
        asked("threads $projectId $cursor")
        return pages(cursor)
    }

    override suspend fun thread(threadId: String): RepositoryResult<ProjectMailThread> {
        heldBack()?.let { return it }
        asked("thread $threadId")
        return conversation
    }

    override suspend fun content(emailId: String, remoteImages: Boolean): RepositoryResult<MailMessageContent> {
        heldBack()?.let { return it }
        calls += "content $emailId $remoteImages"
        return write(MailMessageContent(emailId, "Text", "<img src='x'>"))
    }

    override suspend fun attachment(emailId: String, attachmentId: String): RepositoryResult<ByteArray> {
        heldBack()?.let { return it }
        calls += "attachment $emailId $attachmentId"
        return write(byteArrayOf(1, 2, 3))
    }

    override suspend fun saveAttachment(emailId: String, attachmentId: String): RepositoryResult<String> {
        heldBack()?.let { return it }
        calls += "save $emailId $attachmentId"
        return write("file-1")
    }

    override suspend fun createTask(threadId: String): RepositoryResult<String> {
        heldBack()?.let { return it }
        asked("task $threadId")
        return write("task-1")
    }

    override suspend fun takeOut(threadId: String, projectId: String): RepositoryResult<Unit> {
        heldBack()?.let { return it }
        calls += "takeOut $threadId $projectId"
        return write(Unit)
    }
}
