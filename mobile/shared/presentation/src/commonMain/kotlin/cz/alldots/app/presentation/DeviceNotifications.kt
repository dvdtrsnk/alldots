package cz.alldots.app.presentation

import cz.alldots.app.core.ApnsEnvironment
import cz.alldots.app.core.AppPlatform
import cz.alldots.app.domain.LoadAppBadge
import cz.alldots.app.domain.LoadDeviceReminders
import cz.alldots.app.domain.LoadSleepSchedule
import cz.alldots.app.domain.PlanSleepAlarms
import cz.alldots.app.domain.RegisterPushSubscription
import cz.alldots.app.domain.ReminderKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.UpcomingReminder
import kotlinx.coroutines.flow.Flow
import kotlinx.datetime.Instant
import kotlinx.datetime.TimeZone

enum class DeviceReminderKind { EVENT, TASK, BEDTIME }

/**
 * A reminder the device shows itself. [identifier] names its local notification and is the same for the same
 * reminder at the same moment on every read; [fireAt] and [startsAt] are ISO 8601 instants. A bedtime reminder has
 * an empty [itemId] and [title]; its [startsAt] is the bedtime. [spaceId] is the shared space of an event or task
 * that is one of a space, `null` for a personal one.
 */
data class DeviceReminder(
    val identifier: String,
    val kind: DeviceReminderKind,
    val itemId: String,
    val title: String,
    val fireAt: String,
    val startsAt: String,
    val spaceId: String? = null,
)

/**
 * One planned night: [bedAt] and [wakeAt] are ISO 8601 instants, [alarm] says whether the plan rings at [wakeAt], and
 * [skippedTriggerIds] are the shortcut triggers the person turned off for it.
 */
data class DeviceSleepMoment(
    val night: String,
    val bedAt: String,
    val wakeAt: String,
    val alarm: Boolean,
    val skippedTriggerIds: List<String> = emptyList(),
)

/**
 * What the device posts its shortcut notifications from: the planned [moments], the shortcut [triggers] the person
 * set up and whether the Sleep Focus is turned off when the alarm stops.
 */
data class DeviceSleepSchedule(
    val moments: List<DeviceSleepMoment>,
    val triggers: List<SleepTriggerItem>,
    val turnsOffSleepFocus: Boolean,
)

/** What a silent push asks the device to read again. */
enum class DeviceResync { REMINDERS, SLEEP_ALARMS }

/** Where a tapped notification leads. */
sealed interface NotificationTarget {
    /** A personal event; with a [spaceId] an event of that space, which a reminder of the space names. */
    data class Event(val eventId: String, val spaceId: String? = null) : NotificationTarget

    /** A personal task; with a [spaceId] a task of that space, which a notification of the space names. */
    data class Task(val taskId: String, val spaceId: String? = null) : NotificationTarget

    data object Invitations : NotificationTarget

    /** The approval request [approvalId] of the person's own tenant; with a [spaceId] one of that space. */
    data class Approval(val approvalId: String, val spaceId: String? = null) : NotificationTarget

    /** The spaces the person belongs to and the invitations to them. */
    data object Spaces : NotificationTarget

    /** The invitations to projects that wait for an answer. */
    data object ProjectInvitations : NotificationTarget

    /** The shared project [projectId], whose content is in the space [spaceId]. */
    data class Project(val projectId: String, val spaceId: String) : NotificationTarget

    /** The list of projects. */
    data object Projects : NotificationTarget

    /**
     * The item [itemId] of the database [databaseKey], which a move that failed left where it was: with a [spaceId]
     * in that space.
     */
    data class Item(val itemId: String, val databaseKey: String, val spaceId: String? = null) : NotificationTarget
}

/**
 * What the device does with notifications, apart from showing them: it registers its APNs token for the
 * signed-in person, plans the reminders it schedules itself from what it keeps, reads the number on its icon, and
 * tells where a tapped notification leads. Every call answers a value; a failed read is `null`, and cancellation is
 * rethrown. [changes] emits whenever what the reminders are planned from may have changed, so they are read again.
 */
class DeviceNotifications internal constructor(
    private val registerSubscription: RegisterPushSubscription,
    private val loadReminders: LoadDeviceReminders,
    private val loadBadge: LoadAppBadge,
    val changes: Flow<Unit>,
    private val zone: () -> TimeZone = { TimeZone.currentSystemDefault() },
    private val loadSleepSchedule: LoadSleepSchedule? = null,
) {
    /** Uploads [deviceToken] (the token's bytes in lower-case hex); answers whether the server registered it. */
    suspend fun register(deviceToken: String, environment: ApnsEnvironment, platform: AppPlatform): Boolean =
        guarded { registerSubscription(deviceToken, environment, platform) } is RepositoryResult.Content

    /**
     * The reminders to schedule from [from] (an ISO 8601 instant) on, soonest first, at most as many as the device
     * holds; they replace every reminder scheduled before. `null` when they could not be read or [from] is no instant,
     * so the scheduled ones stay.
     */
    suspend fun reminders(from: String): List<DeviceReminder>? {
        val now = parseInstant(from) ?: return null
        val today = PlanSleepAlarms.today(now, zone())
        return when (val read = guarded { loadReminders(now, today) }) {
            is RepositoryResult.Content -> read.value.map { it.toDeviceReminder() }
            is RepositoryResult.Failure, null -> null
        }
    }

    /**
     * The nights the device plans around, from the one whose wake time is not before [from] (an ISO 8601 instant) for
     * a week, soonest first, with the shortcut triggers and the Sleep Focus switch of the settings; no night while the
     * sleep plan is off. `null` when they could not be read or [from] is no instant, so what was scheduled from them
     * stays.
     */
    suspend fun sleepSchedule(from: String): DeviceSleepSchedule? {
        val load = loadSleepSchedule
        val now = parseInstant(from)
        if (load == null || now == null) return null
        val zone = zone()
        val today = PlanSleepAlarms.today(now, zone)
        return when (val read = guarded { load(now, today, zone) }) {
            is RepositoryResult.Content -> DeviceSleepSchedule(
                moments = read.value.moments.map {
                    DeviceSleepMoment(
                        it.night.toString(),
                        it.bedAt.toString(),
                        it.wakeAt.toString(),
                        it.alarm,
                        it.skippedTriggerIds,
                    )
                },
                triggers = read.value.triggers.map { it.toItem() },
                turnsOffSleepFocus = read.value.turnsOffSleepFocus,
            )
            is RepositoryResult.Failure, null -> null
        }
    }

    /** The number for the app icon, `0` for none; `null` when it could not be read, so the icon keeps its number. */
    suspend fun badge(): Int? = when (val read = guarded { loadBadge() }) {
        is RepositoryResult.Content -> read.value
        is RepositoryResult.Failure, null -> null
    }

    /**
     * Where a notification with [payload] (its custom keys with their string values) leads: an invitation opens
     * the invitations, a change of an event or an event's reminder opens the event, a task's reminder the task,
     * a notification whose link (`link_href`) names an approval request opens that request, one whose link is the
     * page of the project invitations, of a project (with its `id` and `space`) or of the projects opens those, one
     * whose link is the page of the space invitations or of the spaces opens the spaces, and one whose link is the
     * page of a task opens that task, and one whose link is the page of an item (with its `id`, `database` and, in a
     * shared project, `space`) opens that item. An event, a task and a request are the ones of the space `space_id` names when
     * it names one.
     * `null` for a notification that leads nowhere in particular.
     */
    fun target(payload: Map<String, String>): NotificationTarget? {
        fun named(key: String): String? = payload[key]?.takeIf { it.isNotBlank() }
        val eventId = named(EVENT_ID)
        val taskId = named(TASK_ID)
        val approvalId = linkParameter(named(LINK_HREF), APPROVAL_REQUEST_ID)
        return when {
            named(INVITATION_ID) != null -> NotificationTarget.Invitations
            eventId != null -> NotificationTarget.Event(eventId, named(SPACE_ID))
            taskId != null -> NotificationTarget.Task(taskId, named(SPACE_ID))
            approvalId != null -> NotificationTarget.Approval(approvalId, named(SPACE_ID))
            else -> pageTarget(named(LINK_HREF), named(SPACE_ID))
        }
    }

    /** Where the link [href] of a notification leads by its page; [spaceId] is the space of the task it names. */
    private fun pageTarget(href: String?, spaceId: String?): NotificationTarget? =
        when (val page = linkParameter(href, PAGE)) {
            PROJECT_INVITATIONS_PAGE -> NotificationTarget.ProjectInvitations
            PROJECT_PAGE -> projectTarget(href)
            PROJECTS_PAGE -> NotificationTarget.Projects
            ITEM_PAGE -> itemTarget(href)
            TASK_PAGE -> linkParameter(href, ID)?.let { NotificationTarget.Task(it, spaceId) }
            else -> NotificationTarget.Spaces.takeIf { page in SPACES_PAGES }
        }

    /** A link to a project names both the project and its space. */
    private fun projectTarget(href: String?): NotificationTarget? {
        val project = linkParameter(href, ID)?.takeIf { it.isNotBlank() }
        val space = linkParameter(href, SPACE_PARAMETER)?.takeIf { it.isNotBlank() }
        return if (project == null || space == null) null else NotificationTarget.Project(project, space)
    }

    /** The custom keys of the local notification of [reminder], which [target] reads back when it is tapped. */
    fun payload(reminder: DeviceReminder): Map<String, String> = when (reminder.kind) {
        DeviceReminderKind.EVENT -> mapOf(EVENT_ID to reminder.itemId) + spaceOf(reminder)
        DeviceReminderKind.TASK -> mapOf(TASK_ID to reminder.itemId) + spaceOf(reminder)
        DeviceReminderKind.BEDTIME -> emptyMap()
    }

    private fun spaceOf(reminder: DeviceReminder): Map<String, String> =
        reminder.spaceId?.let { mapOf(SPACE_ID to it) }.orEmpty()

    /** What a silent push with [payload] asks the device to read again, or `null` when it asks for nothing. */
    fun resync(payload: Map<String, String>): DeviceResync? = when (payload[KIND]) {
        REMINDERS_RESYNC -> DeviceResync.REMINDERS
        SLEEP_RESYNC -> DeviceResync.SLEEP_ALARMS
        else -> null
    }

    private companion object {
        const val INVITATION_ID = "invitation_id"
        const val EVENT_ID = "event_id"
        const val TASK_ID = "task_id"
        const val LINK_HREF = "link_href"
        const val SPACE_ID = "space_id"
        const val PAGE = "page"
        const val ID = "id"
        const val APPROVAL_REQUEST_ID = "approvalRequestId"
        const val TASK_PAGE = "task"
        const val PROJECT_INVITATIONS_PAGE = "project-invitations"
        const val PROJECT_PAGE = "project"
        const val PROJECTS_PAGE = "projects"
        const val SPACE_PARAMETER = "space"
        const val ITEM_PAGE = "item"
        const val DATABASE_PARAMETER = "database"
        const val KIND = "kind"
        const val REMINDERS_RESYNC = "remindersResync"
        const val SLEEP_RESYNC = "sleepResync"

        fun itemTarget(href: String?): NotificationTarget? {
            val item = linkParameter(href, ID)?.takeIf { it.isNotBlank() }
            val database = linkParameter(href, DATABASE_PARAMETER)?.takeIf { it.isNotBlank() }
            val space = linkParameter(href, SPACE_PARAMETER)?.takeIf { it.isNotBlank() }
            return if (item == null || database == null) null else NotificationTarget.Item(item, database, space)
        }

        /** The `page` of the links of the notifications about membership of a space. */
        val SPACES_PAGES = setOf("space-invitations", "spaces")
    }
}

/** The value of the parameter [name] in the query of [href], or `null` when it has none or an empty one. */
private fun linkParameter(href: String?, name: String): String? =
    href?.substringAfter('?', "")?.split('&')?.firstOrNull { it.startsWith("$name=") }?.removePrefix("$name=")
        ?.takeIf { it.isNotEmpty() }

private fun UpcomingReminder.toDeviceReminder() = DeviceReminder(
    identifier = key,
    kind = when (kind) {
        ReminderKind.EVENT -> DeviceReminderKind.EVENT
        ReminderKind.TASK -> DeviceReminderKind.TASK
        ReminderKind.BEDTIME -> DeviceReminderKind.BEDTIME
    },
    itemId = itemId,
    title = title,
    fireAt = fireAt.toString(),
    startsAt = startsAt.toString(),
    spaceId = spaceId,
)

private fun parseInstant(text: String): Instant? = try {
    Instant.parse(text)
} catch (_: IllegalArgumentException) {
    null
}
