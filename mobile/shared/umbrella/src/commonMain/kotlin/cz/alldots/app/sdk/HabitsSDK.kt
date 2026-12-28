package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.presentation.HabitsViewModel
import cz.alldots.app.presentation.HabitsViewModelFactory
import kotlinx.coroutines.flow.merge

/** The habits screen; [HomeSDK.habits] hands it out. */
class HabitsSDK internal constructor(api: AuthenticatedApi, habits: HabitsRepository, syncChanges: SyncChanges) {
    private val factory = HabitsViewModelFactory(
        habits,
        merge(api.changes.events, syncChanges.changesOfSpaces(SyncTopic.ITEMS)),
        api.switchedOffAppModules,
    )

    /** One new ViewModel per call; the caller owns it. */
    fun habitsViewModel(): HabitsViewModel = factory.habitsViewModel()
}
