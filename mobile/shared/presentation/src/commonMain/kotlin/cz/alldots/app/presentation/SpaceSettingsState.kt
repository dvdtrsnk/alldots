package cz.alldots.app.presentation

import cz.alldots.app.core.SpaceRole

enum class SpaceSettingsPhase { LOADING, CONTENT, ERROR }

/** An active member of the space; [name] is the display name, else the email address. */
data class SpaceMemberRow(val userId: String, val name: String, val role: SpaceRole)

/** An invitation of the space that no one answered yet. */
data class SpaceInvitationRow(val id: String, val email: String, val role: SpaceRole)

/**
 * One space: its profile, its active members and, for [role] [SpaceRole.OWNER] only, the invitations that wait for an
 * answer. Only the owner changes the profile and manages the space; any other member leaves. [working] is true while
 * a write runs; [writeFailure] is the last one that failed; [invitationSent] is the one confirmation of an invitation,
 * the same whether or not the address has an account. Every member has their own calendar feed link of the space:
 * [feedLinkActive] says whether they have one, since [feedLinkCreatedAt]; [feedLinkUrl] is the full address of the link
 * they have just made, which the server shows only once, so it is kept until the next write succeeds. An owner and an
 * editor have a switch of their own, [writeThrough]: whether the changes of other members of an event synced with
 * their calendar are written to it; a viewer has none and it stays off.
 */
data class SpaceSettingsState(
    val phase: SpaceSettingsPhase = SpaceSettingsPhase.LOADING,
    val failure: SpaceFailure? = null,
    val role: SpaceRole? = null,
    val name: String = "",
    val timezone: String = "",
    val locale: String = "",
    val members: List<SpaceMemberRow> = emptyList(),
    val invitations: List<SpaceInvitationRow> = emptyList(),
    val working: Boolean = false,
    val writeFailure: SpaceFailure? = null,
    val invitationSent: Boolean = false,
    val feedLinkActive: Boolean = false,
    val feedLinkCreatedAt: String? = null,
    val feedLinkUrl: String? = null,
    val writeThrough: Boolean = false,
)

sealed interface SpaceSettingsAction {
    data object Retry : SpaceSettingsAction

    /** Saves what differs from the profile shown; [locale] is `cs` or `en`. */
    data class SaveProfile(val name: String, val timezone: String, val locale: String) : SpaceSettingsAction

    /** Invites [email] as an [SpaceRole.EDITOR] or a [SpaceRole.VIEWER]. */
    data class Invite(val email: String, val role: SpaceRole) : SpaceSettingsAction

    data class Revoke(val invitationId: String) : SpaceSettingsAction

    /** Makes a member who is not the owner an [SpaceRole.EDITOR] or a [SpaceRole.VIEWER]. */
    data class ChangeRole(val userId: String, val role: SpaceRole) : SpaceSettingsAction

    data class Remove(val userId: String) : SpaceSettingsAction

    /** Hands the space over to an active member; the former owner becomes an editor. */
    data class TransferOwnership(val userId: String) : SpaceSettingsAction

    /** Deletes the space; nothing is sent unless [name] is exactly the name shown. */
    data class Delete(val name: String) : SpaceSettingsAction

    data object Leave : SpaceSettingsAction

    /** Makes the member's calendar feed link when they have none. */
    data object CreateFeedLink : SpaceSettingsAction

    /** Makes a new link in place of the member's active one, which stops working. */
    data object ReplaceFeedLink : SpaceSettingsAction

    /** Ends the member's active link. */
    data object RevokeFeedLink : SpaceSettingsAction

    /** Sets the member's switch; an owner and an editor have one. */
    data class SetWriteThrough(val on: Boolean) : SpaceSettingsAction

    data object DismissFailure : SpaceSettingsAction
}

sealed interface SpaceSettingsEffect {
    /** The space is gone for the person: they left it, it was deleted, or they lost access to it. */
    data object Close : SpaceSettingsEffect
}
