package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CalendarWriteThrough
import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.ProjectSharing
import cz.alldots.app.domain.ProjectSharingRepository
import cz.alldots.app.domain.ProjectSharingStatus
import cz.alldots.app.domain.ProjectStanding
import cz.alldots.app.domain.SpaceInvitation
import cz.alldots.app.domain.SpaceMember
import cz.alldots.app.domain.SpaceMemberState
import cz.alldots.app.domain.SpacesRepository

/** What a read of the sharing came to. */
internal sealed interface ProjectSharingRead {
    /** The project is unknown to the server, or the person has no part in it. */
    data object Gone : ProjectSharingRead

    data class Failed(val failure: ProjectSharingFailure) : ProjectSharingRead

    /**
     * [state] holds what the server says, and nothing of the person's own try or actions; [rootProjectId] is the
     * shared project the asked one is a part of, itself when it is a part of none.
     */
    data class Done(val state: ProjectSharingState, val rootProjectId: String) : ProjectSharingRead
}

/** Reads the sharing of one project and everything a shared one shows. */
internal class ProjectSharingReader(
    private val projectId: String,
    private val sharing: ProjectSharingRepository,
    private val spaces: SpacesRepository,
    private val lastingIds: LastingIds,
) {
    suspend fun read(afterChanges: Boolean = false): ProjectSharingRead = when (val asked = ask(afterChanges)) {
        is SharingAnswer.Failed -> if (asked.failure.refusal == ProjectSharingRefusal.NOT_FOUND) {
            ProjectSharingRead.Gone
        } else {
            ProjectSharingRead.Failed(asked.failure)
        }
        is SharingAnswer.Done -> show(asked.value)
    }

    /** The state of the sharing alone, without the reads of a shared project. */
    suspend fun ask(afterChanges: Boolean = false): SharingAnswer<ProjectSharing> =
        sharingAnswer { sharing.sharing(projectId, afterChanges) }

    /** What [answer] shows: for a shared project the members, the feed link, the invitations and the switch too. */
    suspend fun show(answer: ProjectSharing): ProjectSharingRead {
        val shown = answer.toState(lastingIds.of(projectId))
        val space = answer.spaceId.takeIf { shown.phase == ProjectSharingPhase.SHARED }
        val read = if (space == null) SharingAnswer.Done(shown) else shared(shown, space)
        return when (read) {
            is SharingAnswer.Done -> ProjectSharingRead.Done(read.value, answer.rootProjectId)
            is SharingAnswer.Failed -> ProjectSharingRead.Failed(read.failure)
        }
    }

    /** One read that fails fails the whole. */
    private suspend fun shared(shown: ProjectSharingState, space: String): SharingAnswer<ProjectSharingState> =
        memberAnswer { spaces.currentMembers(space) }.then { members ->
            memberAnswer { spaces.feedLink(space) }.then { feedLink ->
                invitationsOf(space, shown.role).then { invitations ->
                    switchOf(space, shown.role).then { switch ->
                        SharingAnswer.Done(
                            shown.copy(
                                people = members.toPeople(),
                                invitations = invitations.map {
                                    ProjectPendingInvitationRow(it.id, it.email, it.role)
                                },
                                feedLinkActive = feedLink.active,
                                feedLinkCreatedAt = feedLink.createdAt,
                                calendarWriteThrough = switch?.takeIf { it.connectedEvents > 0 }?.writeThrough,
                            ),
                        )
                    }
                }
            }
        }

    /** Only the owner sees the invitations. */
    private suspend fun invitationsOf(space: String, role: SpaceRole): SharingAnswer<List<SpaceInvitation>> =
        if (role == SpaceRole.OWNER) {
            memberAnswer { spaces.invitations(space) }
        } else {
            SharingAnswer.Done(emptyList())
        }

    /** A viewer has no switch to read. */
    private suspend fun switchOf(space: String, role: SpaceRole): SharingAnswer<CalendarWriteThrough?> =
        if (role == SpaceRole.VIEWER) {
            SharingAnswer.Done(null)
        } else {
            memberAnswer { spaces.writeThrough(space) }
        }
}

/** The active members, the owner first and the others in the server's order. */
private fun List<SpaceMember>.toPeople(): List<ProjectPersonRow> =
    filter { it.state == SpaceMemberState.ACTIVE }
        .sortedByDescending { it.role == SpaceRole.OWNER }
        .map { ProjectPersonRow(it.userId, it.displayName.ifBlank { it.email }, it.role) }

private fun ProjectSharing.toState(projectId: String) = ProjectSharingState(
    phase = when (standing) {
        ProjectStanding.NOT_SHARED -> ProjectSharingPhase.NONE
        ProjectStanding.PREPARING -> ProjectSharingPhase.PREPARING
        ProjectStanding.SHARED -> ProjectSharingPhase.SHARED
        ProjectStanding.ENDING -> ProjectSharingPhase.ENDING
    },
    projectName = rootProjectName,
    isPartOfShared = rootProjectId != projectId,
    role = role,
    spaceId = spaceId,
    failedTransfer = failed.takeIf { status == ProjectSharingStatus.FAILED },
    obstacle = obstacle.takeIf { status == ProjectSharingStatus.FAILED },
    obstacleEvents = obstacleEvents.takeIf { status == ProjectSharingStatus.FAILED }.orEmpty(),
    progress = progress,
)
