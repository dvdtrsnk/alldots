package cz.alldots.app.presentation

import cz.alldots.app.core.DeviceAlarmAuthorization
import cz.alldots.app.core.DeviceAlarmScheduling
import cz.alldots.app.core.DeviceAlarms
import cz.alldots.app.core.HeldDeviceAlarm
import cz.alldots.app.core.SleepAlarmLedger
import cz.alldots.app.domain.AccountNotificationRepository
import cz.alldots.app.domain.CalendarRepository
import cz.alldots.app.domain.LoadDeviceReminders
import cz.alldots.app.domain.PlanSleepAlarms
import cz.alldots.app.domain.PlanTaskAlarms
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SleepRepository
import cz.alldots.app.domain.SpaceReminderCalendars
import cz.alldots.app.domain.TaskAlarmPlan
import cz.alldots.app.domain.UpcomingReminder
import kotlinx.coroutines.sync.withLock
import kotlinx.datetime.Clock
import kotlinx.datetime.Instant
import kotlinx.datetime.TimeZone
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * How one run of [TaskAlarmSync] ended: [result] as the sleep alarm sync tells it, and [ringing], the identifiers of
 * the reminders ([DeviceReminder.identifier]) whose alarm the device holds after it, so their local notification is
 * not shown beside the alarm. A reminder whose alarm the device refused or could not ring is not in [ringing] and
 * reminds by its notification instead.
 */
data class TaskAlarmSyncOutcome(val result: SleepAlarmSyncResult, val ringing: List<String>)

/**
 * Keeps the system alarms of the device in step with the reminders of tasks that ring as an alarm, for the whole
 * process rather than one window. The reminders are planned exactly as the device's notifications are
 * ([LoadDeviceReminders]), from what the device keeps offline, the queued writes included, so a task moved, renamed,
 * done or switched to a plain notification here or on another device moves or removes its alarm at the next run.
 * Which alarms that means is decided by `PlanTaskAlarms`; this class hands the decision to the device and keeps the
 * task entries of the shared alarm ledger, leaving every other entry to its owner.
 *
 * It takes the lock of [wake], the one writer of the device's alarms and the ledger, for a whole run. A device without
 * alarms does nothing. Nothing is asked of the device while no task rings as an alarm and the ledger holds no task
 * alarm, so the person is asked to allow alarms only once a task asks for one. A read that fails changes nothing, and
 * cancellation is rethrown.
 */
class TaskAlarmSync internal constructor(
    private val load: LoadDeviceReminders,
    private val alarms: DeviceAlarms,
    private val ledger: SleepAlarmLedger,
    private val wake: WakeMissions,
    private val now: () -> Instant,
    private val zone: () -> TimeZone,
) {
    /** Reads the task reminders and brings the alarms of the device in step with them. */
    suspend fun sync(): TaskAlarmSyncOutcome = exclusively {
        val now = now()
        val today = PlanSleepAlarms.today(now, zone())
        when (val read = guarded { load(now, today) }) {
            is RepositoryResult.Content -> hold(read.value, now)
            is RepositoryResult.Failure, null -> TaskAlarmSyncOutcome(SleepAlarmSyncResult.READ_FAILED, emptyList())
        }
    }

    /** Nobody is signed in: removes the task alarms of the person who was, apart from one that rings now. */
    suspend fun signedOut(): TaskAlarmSyncOutcome = exclusively { hold(emptyList(), now()) }

    private suspend fun exclusively(run: suspend () -> TaskAlarmSyncOutcome): TaskAlarmSyncOutcome =
        wake.lock.withLock {
            val authorization = onDevice { alarms.authorization() }
            if (authorization == DeviceAlarmAuthorization.UNSUPPORTED) {
                TaskAlarmSyncOutcome(SleepAlarmSyncResult.UNSUPPORTED, emptyList())
            } else {
                run()
            }
        }

    private suspend fun hold(reminders: List<UpcomingReminder>, now: Instant): TaskAlarmSyncOutcome = onDevice {
        val entries = ledger.load()
        val asks = reminders.any { it.alarm }
        if (!asks && entries.keys.none(PlanTaskAlarms::isTaskKey)) {
            return@onDevice TaskAlarmSyncOutcome(SleepAlarmSyncResult.SYNCED, emptyList())
        }
        val device: List<HeldDeviceAlarm> = alarms.heldAlarms()
            ?: return@onDevice TaskAlarmSyncOutcome(SleepAlarmSyncResult.DEVICE_FAILED, emptyList())
        apply(PlanTaskAlarms(reminders, entries, device, now), entries)
    }

    /**
     * Removes, then rings. Whatever got done is in the ledger when this ends, also when it is cancelled half way: an
     * alarm whose answer never arrived is one the ledger does not know, which the next sleep alarm sync removes.
     */
    private suspend fun apply(plan: TaskAlarmPlan, entries: Map<String, String>): TaskAlarmSyncOutcome {
        var result = SleepAlarmSyncResult.SYNCED
        val tasks = plan.keep.toMutableMap()
        try {
            for (id in plan.cancel) {
                if (!alarms.cancel(id)) result = SleepAlarmSyncResult.DEVICE_FAILED
            }
            for (request in plan.schedule) {
                when (val scheduling = alarms.ringReminder(request.ringAt.epochSeconds, request.title)) {
                    is DeviceAlarmScheduling.Scheduled -> tasks[request.key] = scheduling.id
                    is DeviceAlarmScheduling.Refused -> {
                        result = scheduling.failure.toResult()
                        break
                    }
                    DeviceAlarmScheduling.Failed -> result = SleepAlarmSyncResult.DEVICE_FAILED
                }
            }
        } finally {
            ledger.save(entries.filterKeys { !PlanTaskAlarms.isTaskKey(it) } + tasks)
        }
        return TaskAlarmSyncOutcome(result, tasks.keys.mapNotNull(PlanTaskAlarms::reminderKey).distinct())
    }
}

/**
 * Creates [TaskAlarmSync], whose constructor is internal, for the SDK in the umbrella module. Hidden from Objective-C
 * and Swift so that the repository ports it takes stay out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class TaskAlarmSyncFactory(
    private val calendar: CalendarRepository,
    private val sleep: SleepRepository,
    private val preferences: AccountNotificationRepository,
    private val alarms: DeviceAlarms,
    private val ledger: SleepAlarmLedger,
    private val wake: WakeMissions,
    private val spaces: SpaceReminderCalendars = SpaceReminderCalendars.None,
) {
    fun taskAlarmSync(): TaskAlarmSync = TaskAlarmSync(
        LoadDeviceReminders(calendar, sleep, preferences, spaces),
        alarms,
        ledger,
        wake,
        now = { Clock.System.now() },
        zone = { TimeZone.currentSystemDefault() },
    )
}
