package cz.alldots.app.domain

import cz.alldots.app.core.BlockingEvent
import cz.alldots.app.core.ProjectInvitee
import cz.alldots.app.core.ProjectSharingBlock
import cz.alldots.app.core.ProjectSharingContents
import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.core.ProjectTransferDirection
import cz.alldots.app.core.ProjectTransferObstacle
import cz.alldots.app.core.ProjectTransferProgress
import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Where the sharing of a project stands, as the server says it. */
enum class ProjectSharingStatus { NONE, PREPARING, SHARED, ENDING, FAILED }

/**
 * The sharing of the project [projectId], which is a part of the shared project [rootProjectId] (itself when it is a
 * part of none). [role] is the person's role in it, [spaceId] is there while it is shared or ending and after a failed
 * return, [progress] while it is being moved and [failed] says which move failed; [obstacle] says why it failed when
 * the server does, with the [obstacleEvents] in the way.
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
    val obstacle: ProjectTransferObstacle? = null,
    val obstacleEvents: List<BlockingEvent> = emptyList(),
) {
    /** Where the project stands: a failed share leaves it as it was, a failed return leaves it shared. */
    val standing: ProjectStanding
        get() = when (status) {
            ProjectSharingStatus.NONE -> ProjectStanding.NOT_SHARED
            ProjectSharingStatus.PREPARING -> ProjectStanding.PREPARING
            ProjectSharingStatus.SHARED -> ProjectStanding.SHARED
            ProjectSharingStatus.ENDING -> ProjectStanding.ENDING
            ProjectSharingStatus.FAILED -> if (failed == ProjectTransferDirection.RETURN) {
                ProjectStanding.SHARED
            } else {
                ProjectStanding.NOT_SHARED
            }
        }
}

/** Where a project stands with its sharing, whatever became of the last move. */
enum class ProjectStanding { NOT_SHARED, PREPARING, SHARED, ENDING }

/**
 * What sharing a project would do: it is [blocked] and has no [contents], or it has them. [events] are those that
 * block it.
 */
data class ProjectSharingPreview(
    val blocked: ProjectSharingBlock?,
    val contents: ProjectSharingContents?,
    val events: List<BlockingEvent> = emptyList(),
)

/** How a request about the sharing of a project ended: [Done] with its answer, or [Refused]. */
sealed interface ProjectSharingOutcome<out T> {
    data class Done<out T>(val value: T) : ProjectSharingOutcome<T>

    /** [obstacle] and [events] are there when events keep the project from being shared. */
    data class Refused(
        val refusal: ProjectSharingRefusal,
        val obstacle: ProjectTransferObstacle? = null,
        val events: List<BlockingEvent> = emptyList(),
    ) : ProjectSharingOutcome<Nothing>
}

/**
 * The sharing of a project of the person, or of a shared project they are a member of. Every request answers a
 * [ProjectSharingOutcome]: a known refusal is a value of its own, any other failure stays its
 * [cz.alldots.app.core.FailureKind]. [start] and [end] go out only after every change that waits on the device, and
 * fail without having been sent when there is no connection.
 */
interface ProjectSharingRepository {
    /** With [afterChanges] the state is asked for after every change that waits on the device was sent. */
    suspend fun sharing(
        projectId: String,
        afterChanges: Boolean = false,
    ): RepositoryResult<ProjectSharingOutcome<ProjectSharing>>

    /** Owner only: what sharing the project would do, asked after every change that waits on the device was sent. */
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

/** What is wrong with the people who are to be invited to a project, or that nothing is. */
sealed interface InviteeCheck {
    data object Accepted : InviteeCheck

    /** A list that the screens cannot make: empty, too long, or with an owner. */
    data object Unusable : InviteeCheck

    data class InvalidAddress(val address: String) : InviteeCheck
}

private const val MAX_INVITEES = 20
private const val MAX_ADDRESS_LENGTH = 254

/** Who may be invited to a project: 1 to 20 people at once, none as owner, each with an address the server takes. */
fun checkInvitees(invitees: List<ProjectInvitee>): InviteeCheck {
    if (invitees.size !in 1..MAX_INVITEES || invitees.any { it.role == SpaceRole.OWNER }) return InviteeCheck.Unusable
    val invalid = invitees.firstOrNull {
        it.email.length > MAX_ADDRESS_LENGTH || !InviteeSearch.isEmailAddress(it.email)
    }
    return invalid?.let { InviteeCheck.InvalidAddress(it.email) } ?: InviteeCheck.Accepted
}

/** How an attempt to share a project went. */
sealed interface ProjectStart {
    /** The start was sent and [answer] is what came of it. */
    data class Sent(val answer: RepositoryResult<ProjectSharingOutcome<ProjectSharing>>) : ProjectStart

    /** Nothing was sent: [read] failed, or shows a project that is being shared already or is shared. */
    data class NotSent(val read: RepositoryResult<ProjectSharingOutcome<ProjectSharing>>) : ProjectStart
}

/**
 * Shares a project only when it is not shared. The server answers a start of a running or finished sharing as a
 * success and ignores its body, so the invitations would be lost without a word.
 */
class StartProjectSharing(private val sharing: ProjectSharingRepository) {
    suspend operator fun invoke(
        projectId: String,
        invitations: List<ProjectInvitee>,
        calendarWriteThrough: Boolean,
    ): ProjectStart {
        val read = sharing.sharing(projectId)
        currentCoroutineContext().ensureActive()
        val current = ((read as? RepositoryResult.Content)?.value as? ProjectSharingOutcome.Done)?.value
        return if (current?.standing == ProjectStanding.NOT_SHARED) {
            ProjectStart.Sent(sharing.start(projectId, invitations, calendarWriteThrough))
        } else {
            ProjectStart.NotSent(read)
        }
    }
}

/**
 * Why sharing a project is blocked when events stand in the way of a transfer: a new try ends the same way for as long
 * as they do. `null` for an obstacle that is not about events.
 */
val ProjectTransferObstacle.eventsBlock: ProjectSharingBlock?
    get() = when (this) {
        ProjectTransferObstacle.EVENTS_NOT_SAVED -> ProjectSharingBlock.EVENTS_NOT_SAVED
        ProjectTransferObstacle.CALENDAR_SIGN_IN -> ProjectSharingBlock.CALENDAR_SIGN_IN
        ProjectTransferObstacle.STORAGE_FULL -> null
    }
