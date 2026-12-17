package cz.alldots.app.sdk

import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpHabitsRepository
import cz.alldots.app.presentation.HabitsViewModel
import cz.alldots.app.presentation.HabitsViewModelFactory

/** The habits screen; [HomeSDK.habits] hands it out. */
class HabitsSDK internal constructor(api: AuthenticatedApi) {
    private val factory =
        HabitsViewModelFactory(HttpHabitsRepository(api), api.changes.events, api.switchedOffAppModules)

    /** One new ViewModel per call; the caller owns it. */
    fun habitsViewModel(): HabitsViewModel = factory.habitsViewModel()
}
