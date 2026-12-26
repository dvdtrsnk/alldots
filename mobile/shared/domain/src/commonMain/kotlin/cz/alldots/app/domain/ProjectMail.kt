package cz.alldots.app.domain

import cz.alldots.app.core.ProjectMailMissing

/** A member who added a conversation to a project. */
data class MailAdder(val userId: String, val displayName: String)

/**
 * A conversation of a project's mail as the list shows it. [project] is the project it belongs to, the one listed or
 * one below it; [ownThreadId] is the reader's own thread when they added it themselves.
 */
data class ProjectMailRow(
    val threadId: String,
    val subject: String,
    val lastMessageAt: String,
    val senderName: String,
    val senderAddress: String,
    val messageCount: Int,
    val preview: String?,
    val hasAttachment: Boolean,
    val project: MailNamedRef?,
    val addedBy: List<MailAdder>,
    val ownThreadId: String?,
)

/** One page of a project's conversations, newest first. */
data class ProjectMailPage(val threads: List<ProjectMailRow>, val nextCursor: String?)

/** A message of a project's mail; one with [missing] has no text in the project, only its [preview]. */
data class ProjectMailMessage(
    val emailId: String,
    val own: Boolean,
    val from: MailAddress?,
    val to: List<MailAddress>,
    val cc: List<MailAddress>,
    val date: String?,
    val bodyText: String,
    val bodyHtml: String,
    val preview: String?,
    val attachments: List<MailAttachment>,
    val missing: ProjectMailMissing?,
)

/**
 * A conversation of a project's mail. [itemId] is its Threads item in the project's tenant and [databaseId] that
 * tenant's Threads database (`null` when the schema cannot be read); [ownThreadId] is the reader's own thread when
 * they added it themselves.
 */
data class ProjectMailThread(
    val threadId: String,
    val itemId: String,
    val databaseId: String?,
    val subject: String,
    val projects: List<MailNamedRef>,
    val messages: List<ProjectMailMessage>,
    val tasks: List<MailThreadTask>,
    val addedBy: List<MailAdder>,
    val ownThreadId: String?,
    val canRemove: Boolean,
)

/** The mail inside one shared project. Nothing of it is queued: without a connection a write fails. */
interface ProjectMailRepository {
    /** The conversations of the project [projectId] and the projects below it. */
    suspend fun threads(projectId: String, cursor: String?): RepositoryResult<ProjectMailPage>

    /** The conversation [threadId], which may also be the id of its Threads item. */
    suspend fun thread(threadId: String): RepositoryResult<ProjectMailThread>

    suspend fun content(emailId: String, remoteImages: Boolean): RepositoryResult<MailMessageContent>

    /** The bytes of a stored attachment, to look at; nothing is made of them. */
    suspend fun attachment(emailId: String, attachmentId: String): RepositoryResult<ByteArray>

    /** Saves an attachment as a file of the project and answers its Files item. */
    suspend fun saveAttachment(emailId: String, attachmentId: String): RepositoryResult<String>

    /** Makes a task in the project from the conversation and answers its id. */
    suspend fun createTask(threadId: String): RepositoryResult<String>

    /** Takes the conversation out of the project [projectId]. */
    suspend fun takeOut(threadId: String, projectId: String): RepositoryResult<Unit>
}
