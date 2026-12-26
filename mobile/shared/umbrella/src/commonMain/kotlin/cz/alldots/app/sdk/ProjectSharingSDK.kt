package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpProjectSharingRepository
import cz.alldots.app.data.HttpSpacesRepository
import cz.alldots.app.presentation.ProjectInvitationsViewModel
import cz.alldots.app.presentation.ProjectSharingViewModel
import cz.alldots.app.presentation.ProjectSharingViewModelFactory

/** The screens of the sharing of projects: one project's sharing and the waiting invitations. */
class ProjectSharingSDK internal constructor(private val factory: ProjectSharingViewModelFactory) {

    fun sharingViewModel(projectId: String): ProjectSharingViewModel = factory.sharingViewModel(projectId)

    fun invitationsViewModel(): ProjectInvitationsViewModel = factory.invitationsViewModel()

    internal companion object {
        // Every app has these screens, the Mac one too, so the repository is the plain one and not offeredSpaces.
        fun create(api: AuthenticatedApi): ProjectSharingSDK = ProjectSharingSDK(
            ProjectSharingViewModelFactory(
                HttpProjectSharingRepository(api),
                HttpSpacesRepository(api),
                api.changes.events,
            ),
        )
    }
}
