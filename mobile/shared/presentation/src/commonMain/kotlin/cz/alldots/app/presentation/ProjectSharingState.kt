package cz.alldots.app.presentation

import cz.alldots.app.core.BlockingEvent
import cz.alldots.app.core.ProjectInvitee
import cz.alldots.app.core.ProjectSharingBlock
import cz.alldots.app.core.ProjectSharingContents
import cz.alldots.app.core.ProjectTransferDirection
import cz.alldots.app.core.ProjectTransferObstacle
import cz.alldots.app.core.ProjectTransferProgress
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.eventsBlock

/** [NONE] is a project that is not shared, [PREVIEW] shows what sharing it would do before anything is sent. */
enum class ProjectSharingPhase { LOADING, ERROR, NONE, PREVIEW, PREPARING, SHARED, ENDING }

/** An active member of the shared project; [name] is the display name, else the email address. */
data class ProjectPersonRow(val userId: String, val name: String, val role: SpaceRole)

/** An invitation of the shared project that no one answered yet. */
data class ProjectPendingInvitationRow(val id: String, val email: String, val role: SpaceRole)

/**
 * The sharing of one project: what the server says of it, the person's own try to share it and what they may do.
 *
 * [projectName] is the name of the shared project, which is the parent of the asked one when [isPartOfShared]. [role]
 * is the person's role in it. [failedTransfer] says which move failed: a failed share leaves the project as it was
 * ([ProjectSharingPhase.NONE]), a failed return leaves it shared. [obstacle] is why it failed when the server says, and
 * [obstacleEvents] are the events in the way: while events are ([hasEventsInTheWay]), neither a new share nor a new end
 * is sent. [progress] is how far a move got. [invitees] are the
 * people of the person's own try to share it, [invalidAddress] the address that was not one. In the preview
 * [contents] says what sharing would do, or [blocked] why it cannot be shared now, with the [blockedEvents] that block
 * it. [calendarWriteThrough] is the
 * person's switch for other members' changes of events synced with their calendar, `null` when there is nothing to
 * switch. Shared, the screen lists [people] and, for the owner, the [invitations] that wait; [invitationSent] is the
 * one confirmation of an invitation. Every member has their own calendar feed link: [feedLinkActive] says whether they
 * have one, since [feedLinkCreatedAt]; [feedLinkUrl] is the address of the link just made, which the server shows
 * once. [working] is true while a request of an action runs; [writeFailure] is the last one that failed.
 */
data class ProjectSharingState(
    val phase: ProjectSharingPhase = ProjectSharingPhase.LOADING,
    val failure: ProjectSharingFailure? = null,
    val projectName: String = "",
    val isPartOfShared: Boolean = false,
    val role: SpaceRole = SpaceRole.OWNER,
    val spaceId: String? = null,
    val failedTransfer: ProjectTransferDirection? = null,
    val obstacle: ProjectTransferObstacle? = null,
    val obstacleEvents: List<BlockingEvent> = emptyList(),
    val progress: ProjectTransferProgress? = null,
    val invitees: List<ProjectInvitee> = emptyList(),
    val invalidAddress: String? = null,
    val blocked: ProjectSharingBlock? = null,
    val contents: ProjectSharingContents? = null,
    val blockedEvents: List<BlockingEvent> = emptyList(),
    val calendarWriteThrough: Boolean? = null,
    val people: List<ProjectPersonRow> = emptyList(),
    val invitations: List<ProjectPendingInvitationRow> = emptyList(),
    val invitationSent: Boolean = false,
    val feedLinkActive: Boolean = false,
    val feedLinkCreatedAt: String? = null,
    val feedLinkUrl: String? = null,
    val working: Boolean = false,
    val writeFailure: ProjectSharingFailure? = null,
) {
    /** Why [obstacle] stops a new try; `null` when it is not about events. */
    val obstacleBlock: ProjectSharingBlock?
        get() = obstacle?.eventsBlock

    /** A new try would end the same way for as long as events stand in the way. */
    val hasEventsInTheWay: Boolean
        get() = obstacleBlock != null
}

sealed interface ProjectSharingAction {
    data object Retry : ProjectSharingAction

    /** Takes the people to invite to the preview; nothing is changed by it. */
    data class Continue(val invitees: List<ProjectInvitee>) : ProjectSharingAction

    /** Leaves the preview. */
    data object Back : ProjectSharingAction

    /** Shares the project and invites the people of the preview. */
    data object Confirm : ProjectSharingAction

    /** Invites [email] as an [SpaceRole.EDITOR] or a [SpaceRole.VIEWER]. */
    data class Invite(val email: String, val role: SpaceRole) : ProjectSharingAction

    data class Revoke(val invitationId: String) : ProjectSharingAction

    /** Makes a person who is not the owner an [SpaceRole.EDITOR] or a [SpaceRole.VIEWER]. */
    data class ChangeRole(val userId: String, val role: SpaceRole) : ProjectSharingAction

    data class Remove(val userId: String) : ProjectSharingAction

    /** Hands the project over to another person; the former owner becomes an editor. */
    data class HandOver(val userId: String) : ProjectSharingAction

    /** Sets the person's own switch for their connected calendar. */
    data class SetCalendarWriteThrough(val on: Boolean) : ProjectSharingAction

    /** Makes the person's calendar feed link when they have none. */
    data object CreateFeedLink : ProjectSharingAction

    /** Makes a new link in place of the person's active one, which stops working. */
    data object ReplaceFeedLink : ProjectSharingAction

    /** Ends the person's active link. */
    data object RevokeFeedLink : ProjectSharingAction

    /** Owner only: ends the sharing; with [trash] the project then goes to the trash. */
    data class End(val trash: Boolean) : ProjectSharingAction

    /** Every member but the owner: leaves the shared project. */
    data object Leave : ProjectSharingAction

    data object DismissFailure : ProjectSharingAction
}

sealed interface ProjectSharingEffect {
    /** The sharing ended and the project is the person's own again. */
    data object SharingEnded : ProjectSharingEffect

    /** The person has the project no more: they left it, it went to the trash or they lost access to it. */
    data object ProjectGone : ProjectSharingEffect
}
