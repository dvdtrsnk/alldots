package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole

enum class SpacesPhase { LOADING, CONTENT, ERROR }

/** A space the person is an active member of, with their [role] in it. */
data class SpaceRow(val id: String, val name: String, val role: SpaceRole)

/** An invitation to a space that the person accepts or declines. */
data class SpaceInvitationOfferRow(val id: String, val spaceName: String, val inviterName: String, val role: SpaceRole)

/**
 * The spaces of the person and the invitations waiting for an answer. [working] is true while a write runs;
 * [writeFailure] is the last one that failed, a refusal naming an invitation that is no longer there included.
 */
data class SpacesState(
    val phase: SpacesPhase = SpacesPhase.LOADING,
    val failure: FailureKind? = null,
    val spaces: List<SpaceRow> = emptyList(),
    val invitations: List<SpaceInvitationOfferRow> = emptyList(),
    val working: Boolean = false,
    val writeFailure: SpaceFailure? = null,
)

sealed interface SpacesAction {
    data object Retry : SpacesAction

    data class Accept(val invitationId: String) : SpacesAction

    data class Decline(val invitationId: String) : SpacesAction

    /** Creates a space the person owns; the server trims [name] and accepts 1 to 120 characters. */
    data class Create(val name: String) : SpacesAction

    data object DismissFailure : SpacesAction
}
