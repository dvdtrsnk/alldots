package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole

enum class ProjectInvitationsPhase { LOADING, CONTENT, ERROR }

/** An invitation to a project that the person accepts or declines. */
data class ProjectInvitationRow(
    val id: String,
    val projectId: String,
    val projectName: String,
    val inviterName: String,
    val role: SpaceRole,
)

/**
 * The invitations to projects that wait for the person's answer. [answeringId] names the one being answered;
 * [writeFailure] is the last answer that failed, an invitation that is no longer there included.
 */
data class ProjectInvitationsState(
    val phase: ProjectInvitationsPhase = ProjectInvitationsPhase.LOADING,
    val failure: FailureKind? = null,
    val invitations: List<ProjectInvitationRow> = emptyList(),
    val answeringId: String? = null,
    val writeFailure: ProjectSharingFailure? = null,
)

sealed interface ProjectInvitationsAction {
    data object Retry : ProjectInvitationsAction

    data class Accept(val invitationId: String) : ProjectInvitationsAction

    data class Decline(val invitationId: String) : ProjectInvitationsAction

    data object DismissFailure : ProjectInvitationsAction
}

sealed interface ProjectInvitationsEffect {
    /** The person accepted: the project of the invitation is theirs to open. */
    data class OpenProject(val projectId: String, val spaceId: String, val name: String) : ProjectInvitationsEffect
}
