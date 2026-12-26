package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectInvitee
import cz.alldots.app.core.ProjectSharingBlock
import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.core.ProjectTransferDirection
import cz.alldots.app.core.ProjectTransferProgress
import cz.alldots.app.domain.ProjectSharing
import cz.alldots.app.domain.ProjectSharingOutcome
import cz.alldots.app.domain.ProjectSharingPreview
import cz.alldots.app.domain.ProjectSharingRepository
import cz.alldots.app.domain.ProjectSharingStatus
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** The error codes the sharing routes refuse with, as the server names them. */
private val SHARING_REFUSALS = mapOf(
    "not_found" to ProjectSharingRefusal.NOT_FOUND,
    SPACE_OWNER_REQUIRED_CODE to ProjectSharingRefusal.OWNER_REQUIRED,
    "rate_limited" to ProjectSharingRefusal.RATE_LIMITED,
    "validation_failed" to ProjectSharingRefusal.VALIDATION_FAILED,
    "project_not_shareable" to ProjectSharingRefusal.NOT_SHAREABLE,
    "project_transfer_running" to ProjectSharingRefusal.TRANSFER_RUNNING,
    "project_shared" to ProjectSharingRefusal.ALREADY_SHARED,
    "project_not_shared" to ProjectSharingRefusal.NOT_SHARED,
)

/**
 * The sharing of a project, `GET /api/projects/:id/sharing` and the routes below it, always asked of the person's own
 * tenant. Nothing of it is kept on the device or queued ([OfflineRoutes]); a start and an end go out only after every
 * change that waits on the device (`goesLast`), so the project moves with all of it; an end waits for the note texts of
 * the spaces too, as the device loses the space of the project with it. The preview, and the state when asked so, wait
 * for the queue as well, so that they do not name an event the person already changed.
 */
class HttpProjectSharingRepository(private val api: AuthenticatedApi) : ProjectSharingRepository {

    override suspend fun sharing(
        projectId: String,
        afterChanges: Boolean,
    ): RepositoryResult<ProjectSharingOutcome<ProjectSharing>> =
        api.send(HttpMethod.Get, sharingPath(projectId), goesLast = afterChanges, readsOnly = true).sharingAnswer()

    override suspend fun preview(projectId: String): RepositoryResult<ProjectSharingOutcome<ProjectSharingPreview>> =
        api.send(HttpMethod.Get, "${sharingPath(projectId)}/preview", goesLast = true, readsOnly = true)
            .sharingOutcome { decodeEveryField<ProjectSharingPreviewAnswerDto>().then { it.preview.read() } }

    override suspend fun start(
        projectId: String,
        invitations: List<ProjectInvitee>,
        calendarWriteThrough: Boolean,
    ): RepositoryResult<ProjectSharingOutcome<ProjectSharing>> {
        val body = buildJsonObject {
            putJsonArray("invitations") {
                invitations.forEach { invitee ->
                    add(
                        buildJsonObject {
                            put("email", invitee.email)
                            put("role", invitee.role.wireName())
                        },
                    )
                }
            }
            put("calendarWriteThrough", calendarWriteThrough)
        }
        return api.send(HttpMethod.Post, sharingPath(projectId), body = body.toString(), goesLast = true)
            .sharingAnswer()
    }

    override suspend fun end(
        projectId: String,
        trash: Boolean,
    ): RepositoryResult<ProjectSharingOutcome<ProjectSharing>> =
        api.send(
            HttpMethod.Post,
            "${sharingPath(projectId)}/end",
            body = buildJsonObject { put("trash", trash) }.toString(),
            goesLast = true,
            afterSpaceTexts = true,
        ).sharingAnswer()

    private fun sharingPath(projectId: String) = "/api/projects/$projectId/sharing"

    private fun ApiResponse.sharingAnswer(): RepositoryResult<ProjectSharingOutcome<ProjectSharing>> =
        sharingOutcome { decodeEveryField<ProjectSharingAnswerDto>().then { it.sharing.read() } }
}

/**
 * The answer of a request about the sharing: a success decoded as [T] by [decodeSuccess] is
 * [ProjectSharingOutcome.Done], an error answer with a known code is [ProjectSharingOutcome.Refused] (so is any `404`),
 * and any other failure stays its [FailureKind].
 */
private fun <T> ApiResponse.sharingOutcome(
    decodeSuccess: ApiResponse.() -> RepositoryResult<T>,
): RepositoryResult<ProjectSharingOutcome<T>> {
    val failure = this as? ApiResponse.Failure
    val refusal = failure?.errorCode()?.let(SHARING_REFUSALS::get)
        ?: ProjectSharingRefusal.NOT_FOUND.takeIf { failure?.status == AuthenticatedApi.NOT_FOUND_STATUS }
    return if (refusal == null) {
        decodeSuccess().map { ProjectSharingOutcome.Done(it) }
    } else {
        val blocking = failure?.blocking().takeIf { refusal == ProjectSharingRefusal.NOT_SHAREABLE }
        RepositoryResult.Content(
            ProjectSharingOutcome.Refused(refusal, blocking?.obstacle, blocking?.events.orEmpty()),
        )
    }
}

private fun <T : Any> T?.orUnreadable(): RepositoryResult<T> =
    this?.let { RepositoryResult.Content(it) } ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)

private fun ProjectSharingDto.read(): RepositoryResult<ProjectSharing> = toSharing().orUnreadable()

/** `null` for an answer the app cannot use: an unknown word, or a shared project without its space. */
private fun ProjectSharingDto.toSharing(): ProjectSharing? {
    val status = state.toStatus()
    val memberRole = role.toRole()
    val failed = failure?.direction?.toDirection()
    val unknownDirection = failure != null && failed == null
    val failedWithoutDirection = status == ProjectSharingStatus.FAILED && failed == null
    val unusableFailure = unknownDirection || failedWithoutDirection
    if (status == null || memberRole == null || unusableFailure) return null
    val needsSpace = status == ProjectSharingStatus.SHARED || status == ProjectSharingStatus.ENDING ||
        failed == ProjectTransferDirection.RETURN
    return ProjectSharing(
        projectId = projectId,
        rootProjectId = rootProjectId,
        rootProjectName = rootProjectName,
        status = status,
        role = memberRole,
        spaceId = spaceId,
        progress = progress?.let { ProjectTransferProgress(it.bytesDone, it.bytesTotal) },
        failed = failed,
        obstacle = failure?.reason?.toObstacle(),
        obstacleEvents = failure?.events?.map { it.toEvent() }.orEmpty(),
    ).takeUnless { needsSpace && spaceId == null }
}

private fun String.toStatus(): ProjectSharingStatus? = when (this) {
    "none" -> ProjectSharingStatus.NONE
    "preparing" -> ProjectSharingStatus.PREPARING
    "shared" -> ProjectSharingStatus.SHARED
    "ending" -> ProjectSharingStatus.ENDING
    "failed" -> ProjectSharingStatus.FAILED
    else -> null
}

private fun String.toDirection(): ProjectTransferDirection? = when (this) {
    "share" -> ProjectTransferDirection.SHARE
    "return" -> ProjectTransferDirection.RETURN
    else -> null
}

private fun String.toBlock(): ProjectSharingBlock? = when (this) {
    "transferRunning" -> ProjectSharingBlock.TRANSFER_RUNNING
    "systemProject" -> ProjectSharingBlock.SYSTEM_PROJECT
    "partOfShared" -> ProjectSharingBlock.PART_OF_SHARED
    "accountInactive" -> ProjectSharingBlock.ACCOUNT_INACTIVE
    "eventsNotSaved" -> ProjectSharingBlock.EVENTS_NOT_SAVED
    "calendarSignIn" -> ProjectSharingBlock.CALENDAR_SIGN_IN
    else -> null
}

/** A preview that is not blocked has contents. */
private fun ProjectSharingPreviewDto.read(): RepositoryResult<ProjectSharingPreview> {
    val block = blocked?.toBlock()
    val unknown = blocked != null && block == null
    val empty = blocked == null && contents == null
    return ProjectSharingPreview(block, contents?.toContents(), blockedEvents.map { it.toEvent() })
        .takeUnless { unknown || empty }.orUnreadable()
}
