package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectCopiedParts
import cz.alldots.app.core.ProjectInvitee
import cz.alldots.app.core.ProjectKeptParts
import cz.alldots.app.core.ProjectSharedParts
import cz.alldots.app.core.ProjectSharingContents
import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.core.ProjectTransferDirection
import cz.alldots.app.core.ProjectTransferProgress
import cz.alldots.app.core.ProjectUnsharedParts
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.ProjectSharing
import cz.alldots.app.domain.ProjectSharingOutcome
import cz.alldots.app.domain.ProjectSharingPreview
import cz.alldots.app.domain.ProjectSharingRepository
import cz.alldots.app.domain.ProjectSharingStatus
import cz.alldots.app.domain.RepositoryResult

internal const val PROJECT = "p1"

/** The sharing of [PROJECT] as the server says it; a space is there as long as the status has one. */
internal fun sharingOf(
    status: ProjectSharingStatus,
    role: SpaceRole = SpaceRole.OWNER,
    failed: ProjectTransferDirection? = null,
    progress: ProjectTransferProgress? = null,
    rootProjectId: String = PROJECT,
    name: String = "Chalupa",
) = ProjectSharing(
    projectId = PROJECT,
    rootProjectId = rootProjectId,
    rootProjectName = name,
    status = status,
    role = role,
    spaceId = "s1".takeIf {
        status == ProjectSharingStatus.SHARED || status == ProjectSharingStatus.ENDING ||
            failed == ProjectTransferDirection.RETURN
    },
    progress = progress,
    failed = failed,
)

internal fun contents(connectedCalendarEvents: Int = 0) = ProjectSharingContents(
    shared = ProjectSharedParts(1, 2, 3, 4, 5L, 6, 7, 8, 9, 10, 11, 12, true),
    copied = ProjectCopiedParts(1, 2, 3),
    staysYours = ProjectKeptParts(emptyList(), 0, false, 0, 0),
    notShared = ProjectUnsharedParts(emptyList()),
    connectedCalendarEvents = connectedCalendarEvents,
)

/**
 * The server's side of the sharing of one project: [current] is what it says, a start makes it preparing and an end
 * makes it ending. [readFailure] and [readRefusal] make the reads of the state fail; [startStep] and [endStep] replace
 * the answer of a start and an end.
 */
internal class FakeSharing(var current: ProjectSharing = sharingOf(ProjectSharingStatus.NONE)) :
    ProjectSharingRepository {
    var preview = ProjectSharingPreview(blocked = null, contents = contents())
    var readFailure: FailureKind? = null
    var readRefusal: ProjectSharingRefusal? = null
    var readStep: (suspend () -> RepositoryResult<ProjectSharingOutcome<ProjectSharing>>)? = null
    var previewStep: (suspend () -> RepositoryResult<ProjectSharingOutcome<ProjectSharingPreview>>)? = null
    var startStep: (suspend () -> RepositoryResult<ProjectSharingOutcome<ProjectSharing>>)? = null
    var endStep: (suspend () -> RepositoryResult<ProjectSharingOutcome<ProjectSharing>>)? = null
    var reads = 0
        private set
    val sent = mutableListOf<String>()

    /** Whether each read of the state was asked for after the changes that wait. */
    val readAfterChanges = mutableListOf<Boolean>()

    override suspend fun sharing(
        projectId: String,
        afterChanges: Boolean,
    ): RepositoryResult<ProjectSharingOutcome<ProjectSharing>> {
        heldBack()?.let { return it }
        readAfterChanges += afterChanges
        reads += 1
        return readStep?.invoke()
            ?: readFailure?.let { RepositoryResult.Failure(it) }
            ?: readRefusal?.let { RepositoryResult.Content(ProjectSharingOutcome.Refused(it)) }
            ?: answered(current)
    }

    override suspend fun preview(projectId: String): RepositoryResult<ProjectSharingOutcome<ProjectSharingPreview>> {
        heldBack()?.let { return it }
        sent += "preview $projectId"
        return previewStep?.invoke() ?: RepositoryResult.Content(ProjectSharingOutcome.Done(preview))
    }

    override suspend fun start(
        projectId: String,
        invitations: List<ProjectInvitee>,
        calendarWriteThrough: Boolean,
    ): RepositoryResult<ProjectSharingOutcome<ProjectSharing>> {
        heldBack()?.let { return it }
        val people = invitations.joinToString { "${it.email} ${it.role.name}" }
        sent += "start $projectId [$people] $calendarWriteThrough"
        return startStep?.invoke() ?: answered(sharingOf(ProjectSharingStatus.PREPARING).also { current = it })
    }

    override suspend fun end(
        projectId: String,
        trash: Boolean,
    ): RepositoryResult<ProjectSharingOutcome<ProjectSharing>> {
        heldBack()?.let { return it }
        sent += "end $projectId $trash"
        return endStep?.invoke() ?: run {
            current = sharingOf(ProjectSharingStatus.ENDING, rootProjectId = current.rootProjectId)
            answered(current)
        }
    }

    private fun <T> answered(value: T): RepositoryResult<ProjectSharingOutcome<T>> =
        RepositoryResult.Content(ProjectSharingOutcome.Done(value))
}
