package cz.alldots.app.data

import cz.alldots.app.core.MailSharePreview
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.domain.MailContentOutcome
import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceRepository
import cz.alldots.app.domain.MailSpaceTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val IDEMPOTENCY_KEY_HEADER = "Idempotency-Key"
private const val VALIDATION_CODE = "validation_failed"
private const val PROJECT_FIELD = "projectId"

private val SPACE_REFUSALS = mapOf(
    SPACE_OWNER_REQUIRED_CODE to MailSpaceRefusal.NOT_OWNER,
    "mail_thread_not_linked" to MailSpaceRefusal.NOT_LINKED,
    "mail_thread_link_changed" to MailSpaceRefusal.LINK_CHANGED,
    "space_project_unavailable" to MailSpaceRefusal.PROJECT_UNAVAILABLE,
)

/**
 * The routes of the personal api that tie a mail thread to a project of a space: `PUT` and `DELETE
 * /api/mail/threads/:threadId/space-project`, `POST /api/mail/threads/:threadId/space-tasks` and `POST
 * /api/mail/messages/:emailId/attachments/:attachmentId/copy-to-space`. None is queued: each goes out after every
 * change that waits on the device, and fails without having been sent when they do not reach the server
 * ([AuthenticatedApi.send]). A `403` or `404` to a request about a space reads the person's spaces again.
 */
class HttpMailSpaceRepository(private val api: AuthenticatedApi) : MailSpaceRepository {

    override suspend fun preview(threadId: String, project: MailSpaceProject): RepositoryResult<MailSharePreview> {
        val body = buildJsonObject {
            putTarget(project)
            put("dryRun", true)
        }
        return api.send(HttpMethod.Put, linkPath(threadId), body = body.toString(), goesLast = true, readsOnly = true)
            .naming(project)
            .decode<MailSharePreviewAnswerDto>()
            .map { (preview) ->
                MailSharePreview(
                    preview.messages,
                    preview.attachments,
                    preview.attachmentBytes,
                    preview.attachmentsKnown,
                )
            }
    }

    override suspend fun link(
        threadId: String,
        project: MailSpaceProject,
    ): RepositoryResult<MailSpaceOutcome<Unit>> {
        val body = buildJsonObject { putTarget(project) }
        return api.send(HttpMethod.Put, linkPath(threadId), body = body.toString(), goesLast = true)
            .naming(project)
            .orRefusal { ignoreBody().map { MailSpaceOutcome.Done(it) } }
    }

    override suspend fun unlink(
        threadId: String,
        project: MailSpaceProject,
    ): RepositoryResult<MailSpaceOutcome<Unit>> =
        api.send(
            HttpMethod.Delete,
            linkPath(threadId),
            listOf("spaceId" to project.spaceId, PROJECT_FIELD to project.projectId),
            goesLast = true,
        ).naming(project)
            .orRefusal { ignoreBody().map { MailSpaceOutcome.Done(it) } }

    override suspend fun createTask(
        threadId: String,
        project: MailSpaceProject,
        task: MailSpaceTask,
    ): RepositoryResult<MailSpaceOutcome<MailSpaceItemRef>> {
        val body = buildJsonObject {
            putTarget(project)
            put("name", task.name)
            task.day?.let { put("date", it) }
        }
        return api.send(
            HttpMethod.Post,
            "/api/mail/threads/${threadId.encodeURLPathPart()}/space-tasks",
            body = body.toString(),
            extraHeaders = listOf(IDEMPOTENCY_KEY_HEADER to task.submissionKey),
            goesLast = true,
        ).naming(project).orRefusal {
            decode<MailSpaceTaskCreatedDto>().map { MailSpaceOutcome.Done(MailSpaceItemRef(it.spaceId, it.taskId)) }
        }
    }

    override suspend fun copyAttachment(
        emailId: String,
        attachmentId: String,
        project: MailSpaceProject,
    ): RepositoryResult<MailSpaceOutcome<MailSpaceItemRef>> =
        api.send(
            HttpMethod.Post,
            "/api/mail/messages/${emailId.encodeURLPathPart()}/attachments/" +
                "${attachmentId.encodeURLPathPart()}/copy-to-space",
            body = buildJsonObject { putTarget(project) }.toString(),
            requestTimeoutMillis = PROVIDER_TIMEOUT_MILLIS,
            goesLast = true,
        ).naming(project).orRefusal {
            mailContentOutcome {
                decode<MailSpaceFileCopiedDto>().map { MailSpaceItemRef(it.spaceId, it.fileItemId) }
            }.map { outcome ->
                when (outcome) {
                    is MailContentOutcome.Done -> MailSpaceOutcome.Done(outcome.value)
                    is MailContentOutcome.Unavailable -> MailSpaceOutcome.Unavailable(outcome.reason)
                }
            }
        }

    /** [this], the answer to a request about [project], once the person's spaces are read again if it calls for it. */
    private suspend fun ApiResponse.naming(project: MailSpaceProject): ApiResponse {
        if (this is ApiResponse.Failure) api.spaces.refusedNaming(this, project.spaceId)
        return this
    }
}

/** Names [project] in a request: the link to write, or the one the server must still have for a task or a copy. */
private fun JsonObjectBuilder.putTarget(project: MailSpaceProject) {
    put("spaceId", project.spaceId)
    put(PROJECT_FIELD, project.projectId)
}

private fun linkPath(threadId: String) = "/api/mail/threads/${threadId.encodeURLPathPart()}/space-project"

/** A failure the person can read as [MailSpaceOutcome.Refused], and any other answer as [otherwise] reads it. */
private inline fun <T> ApiResponse.orRefusal(
    otherwise: ApiResponse.() -> RepositoryResult<MailSpaceOutcome<T>>,
): RepositoryResult<MailSpaceOutcome<T>> {
    val refusal = (this as? ApiResponse.Failure)?.refusal() ?: return otherwise()
    return RepositoryResult.Content(MailSpaceOutcome.Refused(refusal))
}

private fun ApiResponse.Failure.refusal(): MailSpaceRefusal? = when {
    status == AuthenticatedApi.NOT_FOUND_STATUS -> MailSpaceRefusal.NOT_FOUND
    errorCode() == VALIDATION_CODE && detailsText("field") == PROJECT_FIELD -> MailSpaceRefusal.PROJECT_UNAVAILABLE
    else -> errorCode()?.let(SPACE_REFUSALS::get)
}
