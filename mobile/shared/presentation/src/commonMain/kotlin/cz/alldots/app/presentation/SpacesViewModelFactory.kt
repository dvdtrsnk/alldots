package cz.alldots.app.presentation

import cz.alldots.app.domain.SpacesRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the screens of the spaces, whose constructors are internal, for the SDK in the umbrella module. Hidden from
 * Objective-C and Swift so that the domain types it takes stay out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class SpacesViewModelFactory(
    private val spaces: SpacesRepository,
    private val changes: Flow<Unit> = emptyFlow(),
) {
    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun spacesViewModel(): SpacesViewModel = SpacesViewModel(spaces, changes)

    fun spaceSettingsViewModel(spaceId: String): SpaceSettingsViewModel = SpaceSettingsViewModel(spaceId, spaces)
}
