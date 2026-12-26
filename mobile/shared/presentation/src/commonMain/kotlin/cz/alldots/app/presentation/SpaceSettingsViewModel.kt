package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CalendarWriteThrough
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceFeedLink
import cz.alldots.app.domain.SpaceInvitation
import cz.alldots.app.domain.SpaceMember
import cz.alldots.app.domain.SpaceMemberState
import cz.alldots.app.domain.SpaceOutcome
import cz.alldots.app.domain.SpaceProfileChange
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.map
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * One space of the person. The owner edits its profile, invites, revokes, changes roles, removes members, hands the
 * space over and deletes it; any other member reads the profile and the members and leaves. Every write reads the
 * space again, and a space the person no longer has ends the screen with [SpaceSettingsEffect.Close].
 */
class SpaceSettingsViewModel internal constructor(
    private val spaceId: String,
    private val spaces: SpacesRepository,
) : ScreenViewModel<SpaceSettingsState, SpaceSettingsAction, SpaceSettingsEffect>(SpaceSettingsState()) {
    private var loadJob: Job? = null

    init {
        load()
    }

    @Suppress("CyclomaticComplexMethod") // One branch per action.
    override fun onAction(action: SpaceSettingsAction) {
        if (isClosed) return
        val current = state.value
        when (action) {
            SpaceSettingsAction.Retry -> load()
            SpaceSettingsAction.DismissFailure -> update { it.copy(writeFailure = null) }
            SpaceSettingsAction.Leave -> leave(current)
            SpaceSettingsAction.CreateFeedLink -> if (current.canMakeFeedLink(active = false)) {
                write(shows = { it.url }) { spaces.replaceFeedLink(spaceId) }
            }
            SpaceSettingsAction.ReplaceFeedLink -> if (current.canMakeFeedLink(active = true)) {
                write(shows = { it.url }) { spaces.replaceFeedLink(spaceId) }
            }
            SpaceSettingsAction.RevokeFeedLink -> if (current.canMakeFeedLink(active = true)) {
                write(revokesFeedLink = true) { spaces.revokeFeedLink(spaceId) }
            }
            is SpaceSettingsAction.SetWriteThrough -> if (current.canSetWriteThrough()) {
                write { spaces.setWriteThrough(spaceId, action.on) }
            }
            else -> if (current.role == SpaceRole.OWNER) onOwnerAction(action, current)
        }
    }

    /** What only the owner does; an action that does not name something the owner may change is ignored. */
    private fun onOwnerAction(action: SpaceSettingsAction, current: SpaceSettingsState) {
        when (action) {
            is SpaceSettingsAction.SaveProfile -> saveProfile(action, current)
            is SpaceSettingsAction.Invite -> if (action.role != SpaceRole.OWNER) {
                write(invites = true) { spaces.invite(spaceId, action.email, action.role) }
            }
            is SpaceSettingsAction.Revoke -> if (current.invitations.any { it.id == action.invitationId }) {
                write(namesRow = true) { spaces.revoke(spaceId, action.invitationId) }
            }
            is SpaceSettingsAction.Delete -> if (action.name == current.name) {
                write(endsScreen = true) { spaces.delete(spaceId, action.name) }
            }
            is SpaceSettingsAction.ChangeRole,
            is SpaceSettingsAction.Remove,
            is SpaceSettingsAction.TransferOwnership,
            -> onMemberAction(action, current)
            SpaceSettingsAction.Retry,
            SpaceSettingsAction.DismissFailure,
            SpaceSettingsAction.Leave,
            SpaceSettingsAction.CreateFeedLink,
            SpaceSettingsAction.ReplaceFeedLink,
            SpaceSettingsAction.RevokeFeedLink,
            is SpaceSettingsAction.SetWriteThrough,
            -> Unit
        }
    }

    /** What the owner does to another active member; an action about the owner or an unknown member is ignored. */
    private fun onMemberAction(action: SpaceSettingsAction, current: SpaceSettingsState) {
        when (action) {
            is SpaceSettingsAction.ChangeRole -> if (action.role != SpaceRole.OWNER && current.manages(action.userId)) {
                write(namesRow = true) { spaces.changeRole(spaceId, action.userId, action.role) }
            }
            is SpaceSettingsAction.Remove -> if (current.manages(action.userId)) {
                write(namesRow = true) { spaces.remove(spaceId, action.userId) }
            }
            is SpaceSettingsAction.TransferOwnership -> if (current.manages(action.userId)) {
                write(namesRow = true) { spaces.transferOwnership(spaceId, action.userId) }
            }
            is SpaceSettingsAction.SaveProfile,
            is SpaceSettingsAction.Invite,
            is SpaceSettingsAction.Revoke,
            is SpaceSettingsAction.Delete,
            SpaceSettingsAction.Retry,
            SpaceSettingsAction.DismissFailure,
            SpaceSettingsAction.Leave,
            SpaceSettingsAction.CreateFeedLink,
            SpaceSettingsAction.ReplaceFeedLink,
            SpaceSettingsAction.RevokeFeedLink,
            is SpaceSettingsAction.SetWriteThrough,
            -> Unit
        }
    }

    private fun leave(current: SpaceSettingsState) {
        if (current.role != null && current.role != SpaceRole.OWNER) write(endsScreen = true) { spaces.leave(spaceId) }
    }

    private fun saveProfile(action: SpaceSettingsAction.SaveProfile, current: SpaceSettingsState) {
        val change = SpaceProfileChange(
            name = action.name.takeIf { it != current.name },
            timezone = action.timezone.takeIf { it != current.timezone },
            locale = action.locale.takeIf { it != current.locale },
        )
        if (change != SpaceProfileChange()) write { spaces.update(spaceId, change) }
    }

    private fun load() {
        loadJob?.cancel()
        update { SpaceSettingsState() }
        loadJob = viewModelScope.launch {
            when (val read = readSpace()) {
                is SpaceRead.Gone -> endScreen()
                is SpaceRead.Failed -> update { SpaceSettingsState(SpaceSettingsPhase.ERROR, read.failure) }
                is SpaceRead.Done -> update { read.state }
            }
        }
    }

    /**
     * Runs a write; [endsScreen] says that its success leaves the person without the space, so the screen ends
     * without reading it again, [invites] that its success is the confirmation of an invitation, and [shows] the
     * address of a feed link its success made, which the state then shows once, and [revokesFeedLink] that its
     * success ended the member's feed link. [namesRow] says that the write names a member or an invitation: one the
     * server does not have any more is not a failure, the space is read again and shows who is there now. Any other
     * write that is answered not found ends the screen.
     */
    private fun <T> write(
        endsScreen: Boolean = false,
        invites: Boolean = false,
        shows: (T) -> String? = { null },
        revokesFeedLink: Boolean = false,
        namesRow: Boolean = false,
        call: suspend () -> RepositoryResult<SpaceOutcome<T>>,
    ) {
        if (state.value.working) return
        update { it.copy(working = true, writeFailure = null, invitationSent = false) }
        viewModelScope.launch {
            val written = spaceWrite(call)
            ensureActive()
            val address = when (written) {
                is SpaceWrite.Done -> shows(written.value)
                is SpaceWrite.Failed -> when {
                    written.failure.refusal != SpaceRefusal.NOT_FOUND ->
                        return@launch update { it.copy(working = false, writeFailure = written.failure) }
                    namesRow -> null
                    else -> return@launch endScreen()
                }
            }
            if (endsScreen) return@launch endScreen()
            when (val read = readSpace()) {
                is SpaceRead.Gone -> endScreen()
                is SpaceRead.Failed -> update {
                    val state = it.copy(working = false, writeFailure = read.failure)
                    when {
                        revokesFeedLink ->
                            state.copy(feedLinkActive = false, feedLinkCreatedAt = null, feedLinkUrl = null)
                        address != null -> state.copy(feedLinkActive = true, feedLinkUrl = address)
                        else -> state
                    }
                }
                is SpaceRead.Done -> update { read.state.copy(invitationSent = invites, feedLinkUrl = address) }
            }
        }
    }

    private fun endScreen() {
        finish(SpaceSettingsState(), SpaceSettingsEffect.Close)
    }

    private suspend fun readSpace(): SpaceRead {
        val listed = answer { spaces.spaces() }
        currentCoroutineContext().ensureActive()
        val read = when (listed) {
            is Answer.Rejected -> SpaceRead.Failed(SpaceFailure(listed.kind))
            is Answer.Done -> listed.value.firstOrNull { it.id == spaceId }?.let { readDetails(it) } ?: SpaceRead.Gone
        }
        currentCoroutineContext().ensureActive()
        return read
    }

    private suspend fun readDetails(space: Space): SpaceRead {
        val members = spaceWrite { spaces.currentMembers(spaceId) }
        val invitations = if (space.role == SpaceRole.OWNER) {
            spaceWrite { spaces.invitations(spaceId) }
        } else {
            SpaceWrite.Done(emptyList())
        }
        val feedLink = spaceWrite { spaces.feedLink(spaceId) }
        return when (members) {
            is SpaceWrite.Failed -> members.failure.toRead()
            is SpaceWrite.Done -> when (invitations) {
                is SpaceWrite.Failed -> invitations.failure.toRead()
                is SpaceWrite.Done -> when (feedLink) {
                    is SpaceWrite.Failed -> feedLink.failure.toRead()
                    is SpaceWrite.Done -> readWithSwitch(space, members.value, invitations.value, feedLink.value)
                }
            }
        }
    }

    private suspend fun readWithSwitch(
        space: Space,
        members: List<SpaceMember>,
        invitations: List<SpaceInvitation>,
        feedLink: SpaceFeedLink,
    ): SpaceRead {
        // A viewer has no switch to read.
        val writeThrough = if (space.role == SpaceRole.VIEWER) {
            SpaceWrite.Done(false)
        } else {
            spaceWrite { spaces.writeThrough(spaceId).map { it.writeThroughOnly() } }
        }
        return when (writeThrough) {
            is SpaceWrite.Failed -> writeThrough.failure.toRead()
            is SpaceWrite.Done -> SpaceRead.Done(space.toState(members, invitations, feedLink, writeThrough.value))
        }
    }
}

private fun SpaceOutcome<CalendarWriteThrough>.writeThroughOnly(): SpaceOutcome<Boolean> = when (this) {
    is SpaceOutcome.Done -> SpaceOutcome.Done(value.writeThrough)
    is SpaceOutcome.Refused -> this
}

private sealed interface SpaceRead {
    data object Gone : SpaceRead

    data class Failed(val failure: SpaceFailure) : SpaceRead

    data class Done(val state: SpaceSettingsState) : SpaceRead
}

private fun SpaceFailure.toRead(): SpaceRead =
    if (refusal == SpaceRefusal.NOT_FOUND) SpaceRead.Gone else SpaceRead.Failed(this)

/** Whether [userId] is a member the owner may change: an active one other than the owner. */
private fun SpaceSettingsState.manages(userId: String): Boolean =
    members.any { it.userId == userId && it.role != SpaceRole.OWNER }

/** Whether the member's feed link is [active] now, which is what a replace and a revoke need and a create needs not. */
private fun SpaceSettingsState.canMakeFeedLink(active: Boolean): Boolean =
    role != null && feedLinkActive == active

/** Whether the member has a switch to set: an owner and an editor do, a viewer does not. */
private fun SpaceSettingsState.canSetWriteThrough(): Boolean = role == SpaceRole.OWNER || role == SpaceRole.EDITOR

private fun Space.toState(
    members: List<SpaceMember>,
    invitations: List<SpaceInvitation>,
    feedLink: SpaceFeedLink,
    writeThrough: Boolean,
) = SpaceSettingsState(
    phase = SpaceSettingsPhase.CONTENT,
    role = role,
    name = name,
    timezone = timezone,
    locale = locale,
    members = members.filter { it.state == SpaceMemberState.ACTIVE }
        .map { SpaceMemberRow(it.userId, it.displayName.ifBlank { it.email }, it.role) },
    invitations = invitations.map { SpaceInvitationRow(it.id, it.email, it.role) },
    feedLinkActive = feedLink.active,
    feedLinkCreatedAt = feedLink.createdAt,
    writeThrough = writeThrough,
)
