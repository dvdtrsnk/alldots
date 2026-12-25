package cz.alldots.app.domain

import cz.alldots.app.core.ProjectInvitee
import cz.alldots.app.core.ProjectSharingBlock
import cz.alldots.app.core.ProjectSharingContents
import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.core.ProjectTransferDirection
import cz.alldots.app.core.ProjectTransferProgress
import cz.alldots.app.core.SpaceRole

/** Where the sharing of a project stands, as the server says it. */
enum class ProjectSharingStatus { NONE, PREPARING, SHARED, ENDING, FAILED }

/**
 * The sharing of the project [projectId], which is a part of the shared project [rootProjectId] (itself when it is a
 * part of none). [role] is the person's role in it, [spaceId] is there while it is shared or ending and after a failed
 * return, [progress] while it is being moved and [failed] says which move failed.
 */
data class ProjectSharing(
    val projectId: String,
    val rootProjectId: String,
    val rootProjectName: String,
    val status: ProjectSharingStatus,
    val role: SpaceRole,
    val spaceId: String?,
    val progress: ProjectTransferProgress?,
    val failed: ProjectTransferDirection?,
)

/** What sharing a project would do: it is [blocked] and has no [contents], or it has them. */
data class ProjectSharingPreview(val blocked: ProjectSharingBlock?, val contents: ProjectSharingContents?)

/** How a request about the sharing of a project ended: [Done] with its answer, or [Refused]. */
sealed interface ProjectSharingOutcome<out T> {
    data class Done<out T>(val value: T) : ProjectSharingOutcome<T>

    data class Refused(val refusal: ProjectSharingRefusal) : ProjectSharingOutcome<Nothing>
}

/**
 * The sharing of a project of the person, or of a shared project they are a member of. Every request answers a
 * [ProjectSharingOutcome]: a known refusal is a value of its own, any other failure stays its
 * [cz.alldots.app.core.FailureKind]. [start] and [end] go out only after every change that waits on the device, and
 * fail without having been sent when there is no connection.
 */
interface ProjectSharingRepository {
    suspend fun sharing(projectId: String): RepositoryResult<ProjectSharingOutcome<ProjectSharing>>

    /** Owner only: what sharing the project would do. */
    suspend fun preview(projectId: String): RepositoryResult<ProjectSharingOutcome<ProjectSharingPreview>>

    /** Owner only. [calendarWriteThrough] is the owner's switch for the events of the connected calendar. */
    suspend fun start(
        projectId: String,
        invitations: List<ProjectInvitee>,
        calendarWriteThrough: Boolean,
    ): RepositoryResult<ProjectSharingOutcome<ProjectSharing>>

    /** Owner only; with [trash] the project goes to the owner's trash once it is back. */
    suspend fun end(projectId: String, trash: Boolean): RepositoryResult<ProjectSharingOutcome<ProjectSharing>>
}
