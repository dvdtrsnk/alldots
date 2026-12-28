package cz.alldots.app.presentation

import cz.alldots.app.core.PushSubscriptionStorage
import cz.alldots.app.domain.AccountNotificationRepository
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.LoadAppBadge
import cz.alldots.app.domain.LoadDeviceReminders
import cz.alldots.app.domain.LoadSleepSchedule
import cz.alldots.app.domain.PushRepository
import cz.alldots.app.domain.RegisterPushSubscription
import cz.alldots.app.domain.SleepRepository
import cz.alldots.app.domain.SpaceReminderCalendars
import kotlinx.coroutines.flow.Flow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates [DeviceNotifications], whose constructor is internal, for the SDK in the umbrella module. Hidden from
 * Objective-C and Swift so that the domain ports it takes stay out of the exported native API. [changes] emits
 * whenever what the reminders are planned from may have changed.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class DeviceNotificationsFactory(
    private val push: PushRepository,
    private val preferences: AccountNotificationRepository,
    private val calendar: CalendarRepository,
    private val sleep: SleepRepository,
    private val subscriptions: PushSubscriptionStorage,
    private val changes: Flow<Unit>,
    private val spaces: SpaceReminderCalendars = SpaceReminderCalendars.None,
) {
    fun deviceNotifications(): DeviceNotifications = DeviceNotifications(
        RegisterPushSubscription(push, subscriptions),
        LoadDeviceReminders(calendar, sleep, preferences, spaces),
        LoadAppBadge(push, preferences),
        changes,
        loadSleepSchedule = LoadSleepSchedule(sleep),
    )
}
