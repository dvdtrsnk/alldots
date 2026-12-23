package cz.alldots.app.sdk

import cz.alldots.app.core.AppPreferencesStorage
import cz.alldots.app.core.DeviceAlarms
import cz.alldots.app.core.InMemoryAppPreferencesStorage
import cz.alldots.app.core.InMemoryPushSubscriptionStorage
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.InMemorySleepAlarmLedger
import cz.alldots.app.core.InMemoryWakeStorage
import cz.alldots.app.core.PushSubscriptionStorage
import cz.alldots.app.core.SessionStorage
import cz.alldots.app.core.SleepAlarmLedger
import cz.alldots.app.core.UnavailableDeviceAlarms
import cz.alldots.app.core.WakeStorage
import cz.alldots.app.data.ApiClient
import cz.alldots.app.data.AuthenticatedApi
import cz.alldots.app.data.HttpAccountNotificationRepository
import cz.alldots.app.data.HttpAppPreferencesRepository
import cz.alldots.app.data.HttpCalendarRepository
import cz.alldots.app.data.HttpPushRepository
import cz.alldots.app.data.HttpSleepRepository
import cz.alldots.app.data.OfflineLayer
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.SpaceReminderCalendar
import cz.alldots.app.domain.SpaceReminderCalendars
import cz.alldots.app.domain.map
import cz.alldots.app.presentation.AppPreferencesSync
import cz.alldots.app.presentation.AppPreferencesSyncFactory
import cz.alldots.app.presentation.DebugAlarms
import cz.alldots.app.presentation.DebugAlarmsFactory
import cz.alldots.app.presentation.DeviceNotifications
import cz.alldots.app.presentation.DeviceNotificationsFactory
import cz.alldots.app.presentation.SleepAlarmSync
import cz.alldots.app.presentation.SleepAlarmSyncFactory
import cz.alldots.app.presentation.TaskAlarmSync
import cz.alldots.app.presentation.TaskAlarmSyncFactory
import cz.alldots.app.presentation.WakeMissions
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge

/**
 * The notifications of the whole process rather than of one window: the APNs token, the reminders the device
 * schedules, the icon's number and the system alarms of the sleep plan and of the task reminders, which [alarms]
 * rings and [sleepAlarmLedger] and [wakeStorage] keep track of, and the person's appearance preferences, which
 * [appPreferencesStorage] holds as this device's copy. The app creates one per process. Its calls go out with the
 * session in [sessionStorage], the same store every window's [HomeSDK] signs in to. A rejected session is left for the
 * windows to notice; this SDK signs no one out. [subscriptions] is shared with the windows' [HomeSDK], whose sign-out
 * revokes the subscription it holds. The reminders and the alarms are planned from the person's own calendar and from
 * the calendar of each space they are in; a space they lose takes its reminders out of the next plan.
 *
 * With [dataDirectory], the directory the windows keep their data in, its reads go through the process's
 * [OfflineLayer] of it, as a system entry point's do: the reminders and the alarms are planned from what the device
 * keeps, the writes that wait in its queue included, when the server cannot answer, and [DeviceNotifications.changes]
 * emits whenever what it keeps may have changed. It attaches its sender only when no window has, and reads nothing
 * ahead. Without it every read goes to the server and nothing emits.
 *
 * With [offersSpaces] off, for an app that has no screens of the shared spaces, the reminders and the alarms are planned
 * from the person's own calendar alone, because one of a space would lead nowhere.
 */
class DevicePushSDK(
    sessionStorage: SessionStorage = InMemorySessionStorage(),
    subscriptions: PushSubscriptionStorage = InMemoryPushSubscriptionStorage(),
    alarms: DeviceAlarms = UnavailableDeviceAlarms(),
    sleepAlarmLedger: SleepAlarmLedger = InMemorySleepAlarmLedger(),
    wakeStorage: WakeStorage = InMemoryWakeStorage(),
    appPreferencesStorage: AppPreferencesStorage = InMemoryAppPreferencesStorage(),
    dataDirectory: String? = null,
    offersSpaces: Boolean = true,
) {
    private val offline: OfflineLayer? = dataDirectory?.let(OfflineLayer::shared)
    private val api = AuthenticatedApi(
        ApiClient(),
        sessionStorage,
        offline = offline,
        takesOverSender = false,
        onSessionRejected = {},
    )
    private val sleep = HttpSleepRepository(api)
    private val preferences = HttpAccountNotificationRepository(api)
    private val calendar = HttpCalendarRepository(api, CalendarChanges())
    private val spacesRepository = api.offeredSpaces(offersSpaces)

    /** The calendar of each space the person is an active member of, read over the space's own api. */
    private val spaceCalendars = SpaceReminderCalendars {
        spacesRepository.spaces().map { spaces ->
            spaces.map { SpaceReminderCalendar(it, HttpCalendarRepository(api.inSpace(it.id), CalendarChanges())) }
        }
    }

    val notifications: DeviceNotifications = DeviceNotificationsFactory(
        HttpPushRepository(api),
        preferences,
        calendar,
        sleep,
        subscriptions,
        merge(offline?.keptMayHaveChanged ?: emptyFlow(), api.lostSpaces.map { }),
        spaceCalendars,
    ).deviceNotifications()

    /** The wake settings and missions of this device, which every window's [HomeSDK] is given to guard them. */
    val wake: WakeMissions = WakeMissions(wakeStorage, alarms)

    val sleepAlarms: SleepAlarmSync = SleepAlarmSyncFactory(sleep, alarms, sleepAlarmLedger, wake)
        .sleepAlarmSync()

    /** The alarms of the reminders of tasks that ring as an alarm, through the same [alarms], ledger and lock. */
    val taskAlarms: TaskAlarmSync =
        TaskAlarmSyncFactory(calendar, sleep, preferences, alarms, sleepAlarmLedger, wake, spaceCalendars)
            .taskAlarmSync()

    /** Keeps the appearance and layout preferences on the server and the device's copy in step. */
    val appPreferences: AppPreferencesSync =
        AppPreferencesSyncFactory(HttpAppPreferencesRepository(api), appPreferencesStorage).appPreferencesSync()

    /** The alarms of the debug tool, which ring through the same [alarms], ledger and missions as the sleep alarms. */
    val debugAlarms: DebugAlarms = DebugAlarmsFactory(alarms, sleepAlarmLedger, wake).debugAlarms()
}
