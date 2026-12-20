package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.AppBlockingRepository
import cz.alldots.app.domain.LoadAppBlockingSettings
import cz.alldots.app.domain.LoadAppBlockingStats
import cz.alldots.app.domain.SaveAppBlockingSettings
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the App blocking settings ViewModel, whose constructor is internal, for the SDK in the umbrella module.
 * Hidden from Objective-C and Swift so that the domain types it takes stay out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class AppBlockingViewModelFactory(
    private val repository: AppBlockingRepository,
    private val switchedOff: Flow<Set<AppModuleKey>> = emptyFlow(),
) {
    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun settingsViewModel(): AppBlockingSettingsViewModel = AppBlockingSettingsViewModel(
        LoadAppBlockingSettings(repository),
        LoadAppBlockingStats(repository),
        SaveAppBlockingSettings(repository),
        switchedOff,
    )
}
