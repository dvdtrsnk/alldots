package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailMessageContent
import cz.alldots.app.domain.MailNamedRef
import cz.alldots.app.domain.ProjectMailPage
import cz.alldots.app.domain.ProjectMailRepository
import cz.alldots.app.domain.ProjectMailThread
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

private const val THREADS_KEY = "threads"

/**
 * The mail inside one shared project, over the [api] of its space. The list, a conversation and a message's content are
 * kept for offline reading ([OfflineRoutes]); the bytes of an attachment never are. Nothing here goes through a
 * repository or a cache of the personal mail, which outlive the loss of the project.
 */
class HttpProjectMailRepository(private val api: AuthenticatedApi) : ProjectMailRepository {
    private val items = ItemsApi(api)

    override suspend fun threads(projectId: String, cursor: String?): RepositoryResult<ProjectMailPage> {
        val query = listOfNotNull("projectId" to projectId, cursor?.let { "cursor" to it })
        return api.send(HttpMethod.Get, "/api/mail/threads", query).decode<ProjectMailPageDto>()
            .map { page -> ProjectMailPage(page.threads.map { it.toDomain() }, page.nextCursor) }
    }

    /**
     * The conversation with why each message without text has none: only the content route says so, and it asks no
     * mail provider in a space. A message whose content cannot be read is missing it as the provider could not be
     * reached, so it is not shown as an empty one.
     */
    override suspend fun thread(threadId: String): RepositoryResult<ProjectMailThread> {
        val path = "/api/mail/threads/${threadId.encodeURLPathPart()}"
        val thread = when (val read = api.send(HttpMethod.Get, path).decode<ProjectMailThreadDto>()) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        val contents = coroutineScope {
            thread.messages.filter { it.contentState == MailContentStateDto.REMOTE }
                .map { message -> async { message.emailId to readContent(message.emailId, remoteImages = false) } }
                .awaitAll()
        }.associate { (emailId, read) ->
            emailId to ((read as? RepositoryResult.Content)?.value ?: unread(emailId))
        }
        val databaseId = (items.databaseId(THREADS_KEY) as? RepositoryResult.Content)?.value
        return RepositoryResult.Content(
            ProjectMailThread(
                threadId = thread.threadId,
                itemId = thread.itemId,
                databaseId = databaseId,
                subject = thread.subject,
                projects = thread.projects.map { MailNamedRef(it.id, it.name) },
                messages = thread.messages.map { it.toDomain(contents[it.emailId]) },
                tasks = thread.tasks.map { it.toDomain() },
                addedBy = thread.addedBy.map { it.toDomain() },
                ownThreadId = thread.mine,
                canRemove = thread.canRemove,
            ),
        )
    }

    override suspend fun content(emailId: String, remoteImages: Boolean): RepositoryResult<MailMessageContent> =
        readContent(emailId, remoteImages).map { MailMessageContent(it.emailId, it.bodyText, it.bodyHtml) }

    override suspend fun attachment(emailId: String, attachmentId: String): RepositoryResult<ByteArray> =
        readContent(emailId, remoteImages = false).then { content ->
            val blobId = content.attachments.firstOrNull { it.attachmentId == attachmentId }?.blobId
                ?: return@then RepositoryResult.Failure(FailureKind.NOT_FOUND)
            when (val response = api.download("/api/blobs/${blobId.encodeURLPathPart()}")) {
                is ApiBytesResponse.Failure -> RepositoryResult.Failure(response.kind)
                is ApiBytesResponse.Success -> RepositoryResult.Content(response.bytes)
            }
        }

    override suspend fun saveAttachment(emailId: String, attachmentId: String): RepositoryResult<String> =
        api.send(
            HttpMethod.Post,
            "${messagePath(emailId)}/attachments/${attachmentId.encodeURLPathPart()}/save",
            body = "{}",
        ).decode<MailAttachmentSavedDto>().map { it.fileItemId }

    override suspend fun createTask(threadId: String): RepositoryResult<String> =
        api.send(HttpMethod.Post, "/api/mail/threads/${threadId.encodeURLPathPart()}/tasks", body = "{}")
            .decode<MailTaskCreatedDto>().map { it.id }

    override suspend fun takeOut(threadId: String, projectId: String): RepositoryResult<Unit> {
        val path = "/api/mail/threads/${threadId.encodeURLPathPart()}/project"
        return when (val response = api.send(HttpMethod.Delete, path, listOf("projectId" to projectId))) {
            is ApiResponse.Failure -> RepositoryResult.Failure(response.kind)
            is ApiResponse.Success -> {
                // The frame that names the conversation may not arrive, and nothing reads it again.
                api.forgetMail(threadId)
                RepositoryResult.Content(Unit)
            }
        }
    }

    private suspend fun readContent(emailId: String, remoteImages: Boolean): RepositoryResult<ProjectMailContentDto> =
        api.send(
            HttpMethod.Get,
            "${messagePath(emailId)}/content",
            if (remoteImages) listOf("allowRemoteImages" to "true") else emptyList(),
        ).decode()

    private fun unread(emailId: String) =
        ProjectMailContentDto(emailId, MailContentStateDto.REMOTE, reason = "providerUnreachable")

    private fun messagePath(emailId: String) = "/api/mail/messages/${emailId.encodeURLPathPart()}"
}
