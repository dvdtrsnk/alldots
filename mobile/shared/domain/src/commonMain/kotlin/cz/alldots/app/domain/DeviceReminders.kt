package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.datetime.IllegalTimeZoneException
import kotlinx.datetime.Instant
import kotlinx.datetime.LocalDateTime
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toInstant
import kotlinx.datetime.toLocalDateTime
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.minutes

enum class ReminderKind { EVENT, TASK, BEDTIME }

/**
 * One reminder the device shows itself. [key] is the same for the same reminder at the same moment on every plan;
 * [itemId] is the event or task it reminds of (empty for a bedtime reminder), [startsAt] the moment the item starts
 * or the bedtime. [alarm] is a task's reminder that rings as a system alarm (`PlanTaskAlarms`). [spaceId] names the
 * shared space the item is in, `null` for the personal tenant.
 */
data class UpcomingReminder(
    val key: String,
    val itemId: String,
    val kind: ReminderKind,
    val title: String,
    val fireAt: Instant,
    val startsAt: Instant,
    val alarm: Boolean = false,
    val spaceId: String? = null,
)

/**
 * The sleep settings that move or add reminders, and the nights they apply to: while the sleep plan is on, [muteSemp]
 * moves a reminder of an event or a task that falls into a night to its wake time, and [prepMinutes] (`null` while the
 * bedtime reminder is off) adds a reminder that long before each bedtime.
 */
data class ReminderSleep(val muteSemp: Boolean, val prepMinutes: Int?, val nights: List<SleepNight>)

/**
 * What the device plans its reminders from: the calendar [entries] of every tenant, read in the personal tenant's
 * [zone] or, for an entry of a space, in the zone [spaceZones] gives for the space, the calendars whose reminders are
 * off ([mutedCalendars]), whether the person wants reminders of events and tasks at all ([eventsAndTasks]) and the
 * [sleep] settings, `null` while the sleep plan is off.
 */
data class ReminderSources(
    val zone: TimeZone,
    val entries: List<CalendarEntry>,
    val mutedCalendars: Set<String>,
    val eventsAndTasks: Boolean,
    val sleep: ReminderSleep?,
    val spaceZones: Map<String, TimeZone> = emptyMap(),
) {
    /** The zone the wall-clock times of [entry] are read in. */
    fun zoneOf(entry: CalendarEntry): TimeZone = when (val tenant = entry.tenant) {
        Tenant.Personal -> zone
        is Tenant.Space -> spaceZones[tenant.id] ?: zone
    }
}

private const val NOON_MINUTES = 12 * 60

/**
 * Decides which reminders the device shows, as the server's reminders feed decides them for a stored event or task,
 * and for every occurrence the calendar shows. A timed event reminds its alert and travel minutes before its start,
 * an all-day one its alert minutes before [ALL_DAY_HOUR] counted on the wall clock; an event without an alert and an
 * event of a muted calendar do not remind. A task reminds at its time, or at [ALL_DAY_HOUR] without one, while its
 * notifications are on and it is neither done nor given up; a task carried over from an earlier day does not, as its
 * time has passed. A task's reminder is marked [UpcomingReminder.alarm] when the task rings as an alarm. Wall-clock
 * times are read in the tenant's zone: a time a daylight-saving change skips moves forward, a repeated one takes its
 * first occurrence.
 *
 * With the sleep plan on, a reminder of an event or a task that falls into a night (from its bedtime to its wake
 * time) moves to the wake time while the person mutes notifications in their sleep, and a bedtime reminder comes
 * the chosen minutes before each bedtime. Of the reminders from the moment it is given for [HORIZON_DAYS] days, the [LIMIT] soonest
 * are planned, ordered by moment and then key.
 */
object PlanDeviceReminders {
    /** How many days ahead the device plans; it plans again whenever the app opens or something changes. */
    const val HORIZON_DAYS: Int = 7

    /** The most reminders the device holds at once: a system keeps a limited number of scheduled notifications. */
    const val LIMIT: Int = 60

    /** The tenant-zone hour that stands in for the time of an untimed item. */
    const val ALL_DAY_HOUR: Int = 9

    /** The longest alert plus travel time an event may store, so an event this far after the horizon can remind in it. */
    const val LONGEST_OFFSET_DAYS: Int = 29

    private const val BEDTIME_KEY = "bedtime"

    operator fun invoke(sources: ReminderSources, now: Instant): List<UpcomingReminder> {
        val end = now + HORIZON_DAYS.days
        val windows = sources.sleep?.takeIf { it.muteSemp }?.nights.orEmpty().mapNotNull { it.window(sources.zone) }
        val items = if (sources.eventsAndTasks) {
            sources.entries.distinctBy { it.id }.mapNotNull { reminder(it, sources) }.map { it.afterSleep(windows) }
        } else {
            emptyList()
        }
        val bedtimes = sources.sleep?.prepMinutes?.let { minutes ->
            sources.sleep.nights.map { bedtime(it, minutes, sources.zone) }
        }.orEmpty()
        return (items + bedtimes)
            .filter { it.fireAt >= now && it.fireAt < end }
            .sortedWith(compareBy<UpcomingReminder> { it.fireAt }.thenBy { it.key })
            .take(LIMIT)
    }

    private fun reminder(entry: CalendarEntry, sources: ReminderSources): UpcomingReminder? {
        val fireAt = fireAt(entry, sources) ?: return null
        val kind = if (entry.kind == CalendarEntryKind.EVENT) ReminderKind.EVENT else ReminderKind.TASK
        return UpcomingReminder(
            key = "${entry.id}:$fireAt",
            itemId = entry.id,
            kind = kind,
            title = entry.title,
            fireAt = fireAt,
            startsAt = start(entry, sources.zoneOf(entry)),
            alarm = kind == ReminderKind.TASK && entry.alarm,
            spaceId = (entry.tenant as? Tenant.Space)?.id,
        )
    }

    private fun fireAt(entry: CalendarEntry, sources: ReminderSources): Instant? = when (entry.kind) {
        CalendarEntryKind.EVENT -> eventFireAt(entry, sources)
        CalendarEntryKind.TASK -> entry.takeIf { it.remindsAsTask }?.let { start(it, sources.zoneOf(it)) }
        CalendarEntryKind.BIRTHDAY,
        CalendarEntryKind.HOLIDAY,
        CalendarEntryKind.SLEEP,
        CalendarEntryKind.TRACE,
        -> null
    }

    private fun eventFireAt(entry: CalendarEntry, sources: ReminderSources): Instant? {
        val alert = entry.alertMinutes
        val time = entry.timeFrom
        return when {
            alert == null || entry.calendarId in sources.mutedCalendars -> null
            time == null -> allDayMoment(entry.date, alert, sources.zoneOf(entry))
            else -> {
                val lead = (alert + (entry.travelMinutes ?: 0)).minutes
                wallClock(entry.date, time).toInstant(sources.zoneOf(entry)) - lead
            }
        }
    }

    /** An open task with its notifications on that is still on its own day. */
    private val CalendarEntry.remindsAsTask: Boolean
        get() = notifications && !isDone && !isSkipped && carriedFrom == null

    private fun start(entry: CalendarEntry, zone: TimeZone): Instant =
        wallClock(entry.date, entry.timeFrom ?: ClockTime(ALL_DAY_HOUR * MINUTES_PER_HOUR)).toInstant(zone)

    /** [minutes] before the all-day hour of [day], counted on the wall clock so a daylight-saving change does not shift it. */
    private fun allDayMoment(day: CalendarDay, minutes: Int, zone: TimeZone): Instant {
        val allDayHour = wallClock(day, ClockTime(ALL_DAY_HOUR * MINUTES_PER_HOUR)).toInstant(TimeZone.UTC)
        return (allDayHour - minutes.minutes).toLocalDateTime(TimeZone.UTC).toInstant(zone)
    }

    private fun UpcomingReminder.afterSleep(windows: List<Pair<Instant, Instant>>): UpcomingReminder {
        val wake = windows.filter { (bed, wake) -> fireAt >= bed && fireAt < wake }.maxOfOrNull { it.second }
        return if (wake == null) this else copy(key = "$itemId:$wake", fireAt = wake)
    }

    private fun bedtime(night: SleepNight, prepMinutes: Int, zone: TimeZone): UpcomingReminder {
        val bedAt = night.bedAt(zone)
        val fireAt = bedAt - prepMinutes.minutes
        return UpcomingReminder("$BEDTIME_KEY:${night.night}:$fireAt", "", ReminderKind.BEDTIME, "", fireAt, bedAt)
    }

    private const val MINUTES_PER_HOUR = 60
}

/**
 * One planned night as the device holds it: it goes to bed at [bedAt] and wakes at [wakeAt], and [alarm] says whether
 * the plan rings at [wakeAt]. [night] is the date of its evening, and [skippedTriggerIds] are the shortcut triggers the
 * person turned off for it.
 */
data class SleepMoment(
    val night: CalendarDay,
    val bedAt: Instant,
    val wakeAt: Instant,
    val alarm: Boolean,
    val skippedTriggerIds: List<String> = emptyList(),
)

/**
 * What the device posts its shortcut notifications from: the [moments] they are posted around, the [triggers] the
 * person set up, and whether the Sleep Focus is turned off when the alarm stops.
 */
data class SleepSchedule(
    val moments: List<SleepMoment>,
    val triggers: List<SleepShortcutTrigger>,
    val turnsOffSleepFocus: Boolean,
)

/**
 * The nights the device plans around from [now] on: the resolved nights from the evening before [today] through
 * [PlanDeviceReminders.HORIZON_DAYS] days after it, read in [zone], whose wake time is not before [now], with the
 * shortcut triggers and the Sleep Focus switch of the settings. While the sleep plan is off there is no night.
 */
class LoadSleepSchedule(private val sleep: SleepRepository) {
    suspend operator fun invoke(now: Instant, today: CalendarDay, zone: TimeZone): RepositoryResult<SleepSchedule> =
        sleep.overview(null).then { overview ->
            val settings = overview.settings
            if (!settings.enabled) {
                RepositoryResult.Content(
                    SleepSchedule(emptyList(), settings.shortcutTriggers, settings.turnsOffSleepFocus),
                )
            } else {
                sleep.nights(today.plusDays(-1), today.plusDays(PlanDeviceReminders.HORIZON_DAYS)).map { nights ->
                    val moments = nights.mapNotNull { night ->
                        night.window(zone)?.let { (bedAt, wakeAt) ->
                            SleepMoment(night.night, bedAt, wakeAt, night.alarm, night.skippedTriggerIds)
                        }
                    }.filter { it.wakeAt >= now }.sortedBy { it.bedAt }
                    SleepSchedule(moments, settings.shortcutTriggers, settings.turnsOffSleepFocus)
                }
            }
        }
}

/** The night from its bedtime to its wake time, or `null` when it does not wake after it goes to bed. */
private fun SleepNight.window(zone: TimeZone): Pair<Instant, Instant>? {
    val bedAt = bedAt(zone)
    val wakeAt = wallClock(night.plusDays(1), wake).toInstant(zone)
    return if (wakeAt > bedAt) bedAt to wakeAt else null
}

/** A bedtime from noon on is on the night's own evening, an earlier one on the morning after it. */
private fun SleepNight.bedAt(zone: TimeZone): Instant =
    wallClock(if (bed.minutes >= NOON_MINUTES) night else night.plusDays(1), bed).toInstant(zone)

/** [time] on [day]; `24:00` is midnight at the start of the next day. */
private fun wallClock(day: CalendarDay, time: ClockTime): LocalDateTime {
    val (date, clock) = if (time.isEndOfDay) day.plusDays(1) to ClockTime(0) else day to time
    return LocalDateTime(date.year, date.month, date.day, clock.hour, clock.minute)
}

private typealias SpaceRead = Pair<Space, RepositoryResult<List<CalendarWindow>>>

/** The calendar of one shared space the person is an active member of, which the device plans reminders from too. */
class SpaceReminderCalendar(val space: Space, val calendar: CalendarRepository)

/** The calendars of the shared spaces the person is an active member of; none where only the personal tenant counts. */
fun interface SpaceReminderCalendars {
    /** A spaces list that cannot be read fails, so the reminders already planned for spaces are not dropped. */
    suspend fun active(): RepositoryResult<List<SpaceReminderCalendar>>

    /** Runs [reads] of the calendars, the personal one among them, the way the tenants are best read together. */
    suspend fun <T> together(reads: suspend () -> T): T = reads()

    companion object {
        val None = SpaceReminderCalendars { RepositoryResult.Content(emptyList()) }
    }
}

/**
 * Reads what the device plans its reminders from, all of it from what the device keeps when it has no connection,
 * the calendars of all tenants side by side, and plans them ([PlanDeviceReminders]) from the moment it is given, with the device's day. The calendar of the
 * personal tenant and that of each active space are read in the windows the calendar screen loads, from the day before
 * the device's day through the last day whose events can still remind within the horizon; a space's windows hold the
 * items in the member's day with the member's own values, and its entries and calendars keep the space apart from the
 * personal tenant. Every read that fails fails the plan, so the device keeps the reminders it holds.
 */
class LoadDeviceReminders(
    private val calendar: CalendarRepository,
    private val sleep: SleepRepository,
    private val preferences: AccountNotificationRepository,
    private val spaces: SpaceReminderCalendars = SpaceReminderCalendars.None,
) {
    suspend operator fun invoke(now: Instant, today: CalendarDay): RepositoryResult<List<UpcomingReminder>> =
        preferences.load().then { prefs ->
            readTenants(today).then { (windows, ofSpaces) ->
                sleepSources(today).then { sleep -> plan(now, prefs, windows, ofSpaces, sleep) }
            }
        }

    /**
     * The windows of the personal tenant and of each space, all read side by side. A failed personal read is told
     * before a failed spaces list or a failed read of a space.
     */
    private suspend fun readTenants(today: CalendarDay): RepositoryResult<TenantWindows> {
        val active = spaces.active()
        val asked = (active as? RepositoryResult.Content)?.value.orEmpty()
        val reads: suspend () -> Pair<RepositoryResult<List<CalendarWindow>>, List<SpaceRead>> = {
            coroutineScope {
                val personal = async { readWindows(calendar, today) }
                val ofSpaces = asked.map { space -> async { space.space to readWindows(space.calendar, today) } }
                personal.await() to ofSpaces.awaitAll()
            }
        }
        val (personal, ofSpaces) = if (asked.isEmpty()) reads() else spaces.together(reads)
        return personal.then { windows ->
            active.then {
                val read = mutableListOf<Pair<Space, List<CalendarWindow>>>()
                for ((space, spaceWindows) in ofSpaces) {
                    when (spaceWindows) {
                        is RepositoryResult.Failure -> return@then spaceWindows
                        is RepositoryResult.Content -> read += space to spaceWindows.value
                    }
                }
                RepositoryResult.Content(TenantWindows(windows, read))
            }
        }
    }

    private data class TenantWindows(
        val personal: List<CalendarWindow>,
        val ofSpaces: List<Pair<Space, List<CalendarWindow>>>,
    )

    private fun plan(
        now: Instant,
        prefs: AccountNotificationPrefs,
        windows: List<CalendarWindow>,
        ofSpaces: List<Pair<Space, List<CalendarWindow>>>,
        sleep: ReminderSleep?,
    ): RepositoryResult<List<UpcomingReminder>> {
        val zone = windows.zone()
        val spaceZones = ofSpaces.mapNotNull { (space, spaceWindows) -> spaceWindows.zone()?.let { space.id to it } }
            .toMap()
        if (zone == null || spaceZones.size != ofSpaces.size) return RepositoryResult.Failure(FailureKind.INVALID_DATA)
        val all = windows + ofSpaces.flatMap { it.second }
        val sources = ReminderSources(
            zone = zone,
            // The spaces first: of two entries with one id the first is planned, and a kept personal answer can still
            // hold an item that a space has now.
            entries = ofSpaces.flatMap { (space, spaceWindows) ->
                spaceWindows.flatMap { it.timeline.entries }.map { it.copy(tenant = Tenant.Space(space.id)) }
            } + windows.flatMap { it.timeline.entries },
            mutedCalendars = all.flatMap { it.calendars }.filterNot { it.notify }.map { it.id }.toSet(),
            eventsAndTasks = prefs.reminders,
            sleep = sleep,
            spaceZones = spaceZones,
        )
        return RepositoryResult.Content(PlanDeviceReminders(sources, now))
    }

    /** The zone the first of [this] names, `null` when there is none or it is not a zone. */
    private fun List<CalendarWindow>.zone(): TimeZone? = firstOrNull()?.timeline?.timezone?.let(::zoneOf)

    /** The windows of one tenant, read side by side; the first of them that failed fails the tenant. */
    private suspend fun readWindows(
        source: CalendarRepository,
        today: CalendarDay,
    ): RepositoryResult<List<CalendarWindow>> = coroutineScope {
        val reads = windows(today).map { (from, to) -> async { source.window(from, to) } }.awaitAll()
        val failure = reads.firstOrNull { it is RepositoryResult.Failure } as? RepositoryResult.Failure
        val windows = reads.filterIsInstance<RepositoryResult.Content<CalendarWindow>>().map { it.value }
        failure ?: RepositoryResult.Content(windows)
    }

    /** The calendar windows of every month from the day before [today] to the last day an event can remind from. */
    private fun windows(today: CalendarDay): List<Pair<CalendarDay, CalendarDay>> {
        val last = today.plusDays(PlanDeviceReminders.HORIZON_DAYS + PlanDeviceReminders.LONGEST_OFFSET_DAYS)
        val windows = mutableListOf<Pair<CalendarDay, CalendarDay>>()
        var day = today.plusDays(-1)
        while (day <= last) {
            windows += day.calendarWindow()
            day = day.startOfMonth().plusMonths(1)
        }
        return windows
    }

    /** The sleep settings and nights that move or add reminders; `null` while the sleep plan is off. */
    private suspend fun sleepSources(today: CalendarDay): RepositoryResult<ReminderSleep?> =
        sleep.overview(null).then { overview ->
            val settings = overview.settings
            val prepMinutes = settings.prepReminderMinutes.takeIf { settings.prepReminder }
            if (!settings.enabled || (!settings.muteSemp && prepMinutes == null)) {
                RepositoryResult.Content(null)
            } else {
                sleep.nights(today.plusDays(-1), today.plusDays(PlanDeviceReminders.HORIZON_DAYS))
                    .map { ReminderSleep(settings.muteSemp, prepMinutes, it) }
            }
        }

    private fun zoneOf(name: String): TimeZone? = try {
        TimeZone.of(name)
    } catch (_: IllegalTimeZoneException) {
        null
    }
}
