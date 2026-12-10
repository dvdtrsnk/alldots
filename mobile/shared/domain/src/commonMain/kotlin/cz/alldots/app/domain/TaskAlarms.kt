package cz.alldots.app.domain

import cz.alldots.app.core.DeviceAlarmPhase
import cz.alldots.app.core.HeldDeviceAlarm
import kotlinx.datetime.Instant

/**
 * One system alarm a task's reminder rings: [key] names it in the alarm ledger, [reminderKey] is the key of the
 * reminder it stands for ([UpcomingReminder.key]), [ringAt] the moment and [title] the task's title the alert shows.
 */
data class TaskAlarmRequest(val key: String, val reminderKey: String, val ringAt: Instant, val title: String)

/**
 * What the device does to match the task reminders that ring as alarms: [schedule] the alarms it does not hold,
 * soonest first, [cancel] the platform identifiers of the task alarms no reminder asks for any more, and [keep] the
 * ledger entries of task alarms that stay, as key to platform identifier.
 */
data class TaskAlarmPlan(
    val schedule: List<TaskAlarmRequest>,
    val cancel: List<String>,
    val keep: Map<String, String>,
)

/**
 * Decides which system alarms the device holds for the reminders of tasks that ring as an alarm. The reminders come
 * from [PlanDeviceReminders], so an alarm follows every rule a task's reminder follows: its time or the all-day
 * hour, the sleep plan moving it to the wake time, the person's `reminders` preference and the reminder horizon. A
 * reminder rings when it is a task's, marked [UpcomingReminder.alarm], and its moment has not passed; of those, the
 * [LIMIT] soonest ring.
 *
 * Only ledger entries whose key is a task key are this plan's; every other entry (the sleep plan's, the debug tool's)
 * is left to its owner. A task alarm the device no longer holds (it rang and was stopped) is forgotten; one whose
 * reminder moved, changed its title or is gone is cancelled, unless it rings now, which the person stops themselves.
 * The key holds the reminder's key and its title, so a task moved or renamed on another device rings anew.
 */
object PlanTaskAlarms {
    /** The most task alarms the device holds at once, so the sleep plan's alarms still fit beside them. */
    const val LIMIT: Int = 20

    private const val KEY_PREFIX = "task:"
    private const val TITLE_SEPARATOR = "|"
    private const val HASH_RADIX = 16

    /** Whether [key] names an alarm of a task's reminder. */
    fun isTaskKey(key: String): Boolean = key.startsWith(KEY_PREFIX)

    /** The key of the reminder the task alarm [key] stands for, or `null` when [key] is not a task key. */
    fun reminderKey(key: String): String? =
        if (isTaskKey(key)) key.removePrefix(KEY_PREFIX).substringBeforeLast(TITLE_SEPARATOR) else null

    /** The ledger key of the alarm of [reminder]. */
    fun key(reminder: UpcomingReminder): String =
        "$KEY_PREFIX${reminder.key}$TITLE_SEPARATOR${reminder.title.hashCode().toUInt().toString(HASH_RADIX)}"

    operator fun invoke(
        reminders: List<UpcomingReminder>,
        ledger: Map<String, String>,
        device: List<HeldDeviceAlarm>,
        now: Instant,
    ): TaskAlarmPlan {
        val wanted = reminders
            .filter { it.kind == ReminderKind.TASK && it.alarm && it.fireAt > now }
            .sortedWith(compareBy<UpcomingReminder> { it.fireAt }.thenBy { it.key })
            .take(LIMIT)
            .map { TaskAlarmRequest(key(it), it.key, it.fireAt, it.title) }
            .associateBy { it.key }
        val onDevice = device.associateBy { it.id }
        // A task alarm the device no longer holds is forgotten: it rang and was stopped, or was removed in Settings.
        val held = ledger.filter { (key, id) -> isTaskKey(key) && id in onDevice }
        val (keep, cancel) = held.entries.partition { (key, id) ->
            key in wanted || onDevice.getValue(id).phase == DeviceAlarmPhase.ALERTING
        }
        return TaskAlarmPlan(
            schedule = wanted.values.filter { request -> keep.none { it.key == request.key } },
            cancel = cancel.map { it.value },
            keep = keep.associate { it.key to it.value },
        )
    }
}
