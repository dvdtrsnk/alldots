package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpSpacesRepository
import cz.alldots.app.presentation.SpaceSettingsViewModel
import cz.alldots.app.presentation.SpacesViewModel
import cz.alldots.app.presentation.SpacesViewModelFactory

/** The screens of the shared spaces: the spaces of the person and one space's settings; [HomeSDK.spaces] hands it out. */
class SpacesSDK internal constructor(private val factory: SpacesViewModelFactory) {

    fun spacesViewModel(): SpacesViewModel = factory.spacesViewModel()

    fun spaceSettingsViewModel(spaceId: String): SpaceSettingsViewModel = factory.spaceSettingsViewModel(spaceId)

    internal companion object {
        fun create(api: AuthenticatedApi): SpacesSDK =
            SpacesSDK(SpacesViewModelFactory(HttpSpacesRepository(api), api.changes.events))
    }
}
