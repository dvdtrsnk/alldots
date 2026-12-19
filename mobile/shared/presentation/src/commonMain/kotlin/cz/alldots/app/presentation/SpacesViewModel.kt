package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.SpaceRefusal
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceInvitationOffer
import cz.alldots.app.domain.SpaceOutcome
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * The spaces the person belongs to, the invitations to answer and the creation of a space. Every write reads both
 * lists again; an invitation the server no longer knows is removed and reported as a refusal.
 */
class SpacesViewModel internal constructor(
    private val spaces: SpacesRepository,
    changes: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<SpacesState, SpacesAction, Nothing>(SpacesState()) {
    private var loadJob: Job? = null

    init {
        reloadOnChanges(changes) { refresh() }
        load()
    }

    override fun onAction(action: SpacesAction) {
        if (isClosed) return
        when (action) {
            SpacesAction.Retry -> load()
            is SpacesAction.Accept -> answerInvitation(action.invitationId) { spaces.accept(action.invitationId) }
            is SpacesAction.Decline -> answerInvitation(action.invitationId) { spaces.decline(action.invitationId) }
            is SpacesAction.Create -> write { spaces.create(action.name) }
            SpacesAction.DismissFailure -> update { it.copy(writeFailure = null) }
        }
    }

    private fun load() {
        loadJob?.cancel()
        update { SpacesState() }
        loadJob = viewModelScope.launch {
            val result = answer { read() }
            ensureActive()
            update {
                when (result) {
                    is Answer.Done -> result.value.toState()
                    is Answer.Rejected -> SpacesState(SpacesPhase.ERROR, result.kind)
                }
            }
        }
    }

    /** Reads again without leaving the content: what is shown stays until the answer replaces it. */
    private fun refresh() {
        if (state.value.phase != SpacesPhase.CONTENT) return
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            val result = answer { read() }
            ensureActive()
            if (result is Answer.Done) update { result.value.toState(it) }
        }
    }

    private fun answerInvitation(invitationId: String, call: suspend () -> RepositoryResult<SpaceOutcome<Unit>>) {
        if (state.value.invitations.none { it.id == invitationId }) return
        write(gone = invitationId, call = call)
    }

    private fun write(gone: String? = null, call: suspend () -> RepositoryResult<SpaceOutcome<*>>) {
        if (state.value.working) return
        update { it.copy(working = true, writeFailure = null) }
        loadJob?.cancel()
        viewModelScope.launch {
            val failure = (spaceWrite(call) as? SpaceWrite.Failed)?.failure
            ensureActive()
            if (failure != null && failure.refusal != SpaceRefusal.NOT_FOUND) {
                update { it.copy(working = false, writeFailure = failure) }
                return@launch
            }
            update {
                it.copy(
                    writeFailure = failure,
                    invitations = it.invitations.filterNot { row -> failure != null && row.id == gone },
                )
            }
            val read = answer { read() }
            ensureActive()
            update {
                when (read) {
                    is Answer.Done -> read.value.toState(it).copy(working = false)
                    is Answer.Rejected ->
                        it.copy(working = false, writeFailure = it.writeFailure ?: SpaceFailure(read.kind))
                }
            }
        }
    }

    private suspend fun read(): RepositoryResult<SpacesRead> =
        spaces.spaces().then { listed -> spaces.offers().map { SpacesRead(listed, it) } }
}

private class SpacesRead(val spaces: List<Space>, val offers: List<SpaceInvitationOffer>)

private fun SpacesRead.toState(previous: SpacesState = SpacesState()) = previous.copy(
    phase = SpacesPhase.CONTENT,
    failure = null,
    spaces = spaces.map { SpaceRow(it.id, it.name, it.role) },
    invitations = offers.map { SpaceInvitationOfferRow(it.id, it.spaceName, it.inviterName, it.role) },
)
