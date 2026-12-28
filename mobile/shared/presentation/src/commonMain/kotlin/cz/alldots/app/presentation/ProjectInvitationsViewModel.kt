package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.ProjectSharingRefusal
import cz.alldots.app.domain.AcceptedInvitation
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceInvitationOffer
import cz.alldots.app.domain.SpaceOutcome
import cz.alldots.app.domain.SpacesRepository
import cz.alldots.app.domain.map
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * The invitations to projects, read without any notification: at the start, on a retry and after every write of the
 * window, which also brings a list that failed back. One invitation is answered at a time; an accepted one asks to
 * open its project, and one that is no longer there leaves the list and is told. A write of the window that happens
 * during a load or an answer is read once that is over.
 */
class ProjectInvitationsViewModel internal constructor(
    private val spaces: SpacesRepository,
    changes: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<ProjectInvitationsState, ProjectInvitationsAction, ProjectInvitationsEffect>(
    ProjectInvitationsState(),
) {
    private var loadJob: Job? = null

    /** Whether the window wrote while a load or an answer ran. */
    private var missedChange = false

    init {
        reloadOnChanges(changes) { refresh() }
        load()
    }

    override fun onAction(action: ProjectInvitationsAction) {
        if (isClosed) return
        when (action) {
            // A load would end the answer that runs, and with it what the answer asks to open.
            ProjectInvitationsAction.Retry -> if (state.value.answeringId == null) load()
            is ProjectInvitationsAction.Accept -> answerInvitation(action.invitationId) {
                spaces.accept(action.invitationId)
            }
            is ProjectInvitationsAction.Decline -> answerInvitation(action.invitationId) {
                spaces.decline(action.invitationId).map { it.asDeclined() }
            }
            ProjectInvitationsAction.DismissFailure -> update { it.copy(writeFailure = null) }
        }
    }

    private fun load() {
        loadJob?.cancel()
        missedChange = false
        update { ProjectInvitationsState() }
        loadJob = viewModelScope.launch {
            val read = answer { spaces.offers() }
            ensureActive()
            update {
                when (read) {
                    is Answer.Done -> it.showing(read.value)
                    is Answer.Rejected -> ProjectInvitationsState(ProjectInvitationsPhase.ERROR, read.kind)
                }
            }
            catchUp()
        }
    }

    /** Reads again without leaving the list or the failure: what is shown stays until the answer replaces it. */
    private fun refresh() {
        if (state.value.phase == ProjectInvitationsPhase.LOADING || state.value.answeringId != null) {
            missedChange = true
            return
        }
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            val read = answer { spaces.offers() }
            ensureActive()
            if (read is Answer.Done) update { it.showing(read.value) }
        }
    }

    private fun catchUp() {
        if (!missedChange) return
        missedChange = false
        refresh()
    }

    private fun answerInvitation(
        invitationId: String,
        call: suspend () -> RepositoryResult<SpaceOutcome<AcceptedInvitation?>>,
    ) {
        val listed = state.value.invitations.any { it.id == invitationId }
        if (!listed || state.value.answeringId != null) return
        // A read that runs is ended here, so what it would have brought is read once the answer is over.
        if (loadJob?.isActive == true) missedChange = true
        loadJob?.cancel()
        update { it.copy(answeringId = invitationId, writeFailure = null) }
        loadJob = viewModelScope.launch {
            val written = spaceWrite(call)
            ensureActive()
            val failure = (written as? SpaceWrite.Failed)?.failure?.toSharingFailure()
            if (failure != null && failure.refusal != ProjectSharingRefusal.NOT_FOUND) {
                update { it.copy(answeringId = null, writeFailure = failure) }
                catchUp()
                return@launch
            }
            update { state ->
                state.copy(
                    writeFailure = failure,
                    invitations = state.invitations.filterNot { it.id == invitationId },
                )
            }
            (written as? SpaceWrite.Done)?.value?.let {
                emit(ProjectInvitationsEffect.OpenProject(it.project.id, it.spaceId, it.project.name))
            }
            val read = answer { spaces.offers() }
            ensureActive()
            update {
                when (read) {
                    is Answer.Done -> it.showing(read.value).copy(answeringId = null)
                    is Answer.Rejected -> it.copy(answeringId = null)
                }
            }
            catchUp()
        }
    }
}

/** A decline gives the person access to nothing, so it asks to open nothing. */
private fun SpaceOutcome<Unit>.asDeclined(): SpaceOutcome<AcceptedInvitation?> = when (this) {
    is SpaceOutcome.Done -> SpaceOutcome.Done(null)
    is SpaceOutcome.Refused -> this
}

/** [offers] as the list shows them, in the server's order; one of no project is one of a space made by hand. */
private fun ProjectInvitationsState.showing(offers: List<SpaceInvitationOffer>) = copy(
    phase = ProjectInvitationsPhase.CONTENT,
    failure = null,
    invitations = offers.mapNotNull { offer ->
        offer.project?.let { ProjectInvitationRow(offer.id, it.id, it.name, offer.inviterName, offer.role) }
    },
)
