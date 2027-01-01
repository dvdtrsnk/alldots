package cz.alldots.app.presentation

import cz.alldots.app.domain.LastingIds
import cz.alldots.app.domain.ProjectSharingRepository
import cz.alldots.app.domain.SpacesRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the screens of the sharing of projects, whose constructors are internal, for the SDK in the umbrella module.
 * Hidden from Objective-C and Swift so that the domain types it takes stay out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class ProjectSharingViewModelFactory(
    private val sharing: ProjectSharingRepository,
    private val spaces: SpacesRepository,
    private val changes: Flow<Unit> = emptyFlow(),
    private val lastingIds: LastingIds = LastingIds.Unchanged,
) {
    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun sharingViewModel(projectId: String): ProjectSharingViewModel =
        ProjectSharingViewModel(projectId, sharing, spaces, changes, lastingIds)

    fun invitationsViewModel(): ProjectInvitationsViewModel = ProjectInvitationsViewModel(spaces, changes)
}
