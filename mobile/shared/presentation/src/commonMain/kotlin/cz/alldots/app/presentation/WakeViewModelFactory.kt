package cz.alldots.app.presentation

import cz.alldots.app.domain.EditSleepSettings
import cz.alldots.app.domain.EditWakeSettings
import cz.alldots.app.domain.SleepRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the wake ViewModels, whose constructors are internal, for the SDK in the umbrella module. Hidden from
 * Objective-C and Swift so that the sync service they take stays out of the exported native API. [signedIn] names the
 * account signed in now as [cz.alldots.app.domain.WrittenFor] does.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class WakeViewModelFactory(
    private val wake: WakeMissions,
    private val sleepAlarms: SleepAlarmSync,
    private val repository: SleepRepository,
    private val changes: Flow<Unit> = emptyFlow(),
    private val signedIn: () -> String?,
) {
    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun wakeSettingsViewModel(): WakeSettingsViewModel =
        WakeSettingsViewModel(
            wake,
            sleepAlarms,
            EditWakeSettings(repository, EditSleepSettings(repository)),
            changes,
            signedIn,
        )

    /** One new guard per call, for one window. */
    fun wakeGuardViewModel(): WakeGuardViewModel = WakeGuardViewModel(wake)
}
