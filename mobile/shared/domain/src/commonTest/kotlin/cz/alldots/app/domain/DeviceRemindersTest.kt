package cz.alldots.app.domain

import cz.alldots.app.core.AccountNotificationSwitch
import cz.alldots.app.core.AccountProblemsLevel
import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Instant
import kotlinx.datetime.TimeZone
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private val PRAGUE = TimeZone.of("Europe/Prague")
private val NOW = Instant.parse("2026-10-16T00:00:00Z")
private val TODAY = CalendarDay(2026, 10, 16)

private fun day(text: String) = requireNotNull(CalendarDay.parse(text))

private fun event(
    id: String,
    date: String = "2026-10-16",
    at: String? = "10:00",
    alert: Int? = 15,
    travel: Int? = null,
    calendarId: String? = "work",
) = entry(id = id, calendarId = calendarId, schedule = CalendarSchedule(day(date), null, at?.let(::time), null))
    .copy(alertMinutes = alert, travelMinutes = travel)

private fun task(
    id: String,
    date: String = "2026-10-16",
    at: String? = "14:00",
    notifications: Boolean = true,
    status: String? = CalendarEntry.STATUS_OPEN,
    carriedFrom: String? = null,
    alarm: Boolean = false,
) = entry(
    id = id,
    kind = CalendarEntryKind.TASK,
    calendarId = "tasks",
    schedule = CalendarSchedule(day(date), null, at?.let(::time), null),
    status = status,
).copy(notifications = notifications, carriedFrom = carriedFrom?.let(::day), alarm = alarm)

private fun night(evening: String, bed: String = "23:00", wake: String = "06:45") =
    SleepNight(day(evening), "p1", "Weekdays", time(bed), time(wake), alarm = true, changed = false, 0)

private fun sources(
    vararg entries: CalendarEntry,
    muted: Set<String> = emptySet(),
    eventsAndTasks: Boolean = true,
    sleep: ReminderSleep? = null,
) = ReminderSources(PRAGUE, entries.toList(), muted, eventsAndTasks, sleep)

private fun plan(sources: ReminderSources, now: Instant = NOW) = PlanDeviceReminders(sources, now)

private fun fires(sources: ReminderSources, now: Instant = NOW) = plan(sources, now).map { it.itemId to "${it.fireAt}" }

class PlanDeviceRemindersTest {

    @Test
    fun aTimedEventRemindsItsAlertAndTravelBeforeItsStartInTheTenantZone() {
        val planned = plan(sources(event("e1", alert = 15, travel = 30))).single()

        // 10:00 in Prague on 16 October 2026 is 08:00Z; 45 minutes before it is 07:15Z.
        assertEquals(
            UpcomingReminder(
                key = "e1:2026-10-16T07:15:00Z",
                itemId = "e1",
                kind = ReminderKind.EVENT,
                title = "Title e1",
                fireAt = Instant.parse("2026-10-16T07:15:00Z"),
                startsAt = Instant.parse("2026-10-16T08:00:00Z"),
            ),
            planned,
        )
    }

    @Test
    fun anAllDayEventCountsItsAlertBackFromNineOClockOnTheWallClockAcrossADaylightSavingChange() {
        // Prague leaves summer time on 25 October 2026. 09:00 that day (CET, 08:00Z) less 1440 minutes on the wall
        // clock is 09:00 on 24 October (CEST, 07:00Z), not the 08:00Z that 24 elapsed hours would give.
        val now = Instant.parse("2026-10-23T00:00:00Z")
        val planned = plan(sources(event("e1", date = "2026-10-25", at = null, alert = 1_440, travel = 30)), now)

        assertEquals(listOf("e1" to "2026-10-24T07:00:00Z"), planned.map { it.itemId to "${it.fireAt}" })
        assertEquals(Instant.parse("2026-10-25T08:00:00Z"), planned.single().startsAt)
    }

    @Test
    fun aTimeTheDaylightSavingChangeSkipsMovesForward() {
        val now = Instant.parse("2027-03-27T00:00:00Z")
        // 02:30 does not exist in Prague on 28 March 2027; it is read as 03:30 CEST, 01:30Z.
        assertEquals(
            listOf("e1" to "2027-03-28T01:30:00Z"),
            fires(sources(event("e1", date = "2027-03-28", at = "02:30", alert = 0)), now),
        )
    }

    @Test
    fun anEventWithoutAnAlertOrInAMutedCalendarDoesNotRemind() {
        val planned = fires(
            sources(
                event("silent", alert = null),
                event("muted", calendarId = "family"),
                event("default", calendarId = null),
                muted = setOf("family"),
            ),
        )

        assertEquals(listOf("default" to "2026-10-16T07:45:00Z"), planned)
    }

    @Test
    fun aTaskRemindsAtItsTimeOrAtNineWhileItsNotificationsAreOnAndItIsOpen() {
        val planned = fires(
            sources(
                task("timed"),
                task("untimed", at = null),
                task("off", notifications = false),
                task("done", status = CalendarEntry.STATUS_DONE),
                task("skipped", status = CalendarEntry.STATUS_WONT_DO),
                task("carried", carriedFrom = "2026-10-14"),
            ),
        )

        assertEquals(listOf("untimed" to "2026-10-16T07:00:00Z", "timed" to "2026-10-16T12:00:00Z"), planned)
    }

    @Test
    fun derivedEntriesDoNotRemind() {
        val birthday = entry(id = "b1", kind = CalendarEntryKind.BIRTHDAY).copy(alertMinutes = 0, notifications = true)

        assertTrue(plan(sources(birthday)).isEmpty())
    }

    @Test
    fun onlyTheRemindersFromNowWithinTheHorizonArePlannedSoonestFirstAndEachEntryOnce() {
        val now = Instant.parse("2026-10-16T08:00:00Z")
        val planned = fires(
            sources(
                event("later", date = "2026-10-22", at = "12:00", alert = 0),
                event("past", at = "09:00", alert = 0),
                event("now", at = "10:00", alert = 0),
                event("beyond", date = "2026-10-23", at = "12:00", alert = 0),
                event("now", at = "10:00", alert = 0),
            ),
            now,
        )

        assertEquals(listOf("now" to "2026-10-16T08:00:00Z", "later" to "2026-10-22T10:00:00Z"), planned)
    }

    @Test
    fun noMoreThanTheLimitIsPlannedAndTiesAreOrderedByKey() {
        val entries = (1..PlanDeviceReminders.LIMIT + 5)
            .map { event("e${it.toString().padStart(3, '0')}", alert = 0) }
            .reversed()

        val planned = plan(sources(*entries.toTypedArray()))

        assertEquals(PlanDeviceReminders.LIMIT, planned.size)
        assertEquals(planned.sortedBy { it.key }, planned)
        assertEquals("e001", planned.first().itemId)
    }

    @Test
    fun withEventsAndTasksTurnedOffOnlyBedtimeRemindersArePlanned() {
        val sleep = ReminderSleep(muteSemp = false, prepMinutes = 30, nights = listOf(night("2026-10-16")))

        val planned = plan(sources(event("e1"), task("t1"), eventsAndTasks = false, sleep = sleep))

        assertEquals(listOf(ReminderKind.BEDTIME), planned.map { it.kind })
    }

    @Test
    fun aBedtimeReminderComesItsMinutesBeforeTheBedtimeOfTheEveningOrOfTheMorningAfterIt() {
        val sleep = ReminderSleep(
            muteSemp = false,
            prepMinutes = 30,
            nights = listOf(night("2026-10-16", bed = "23:00"), night("2026-10-17", bed = "00:30", wake = "08:30")),
        )

        val planned = plan(sources(sleep = sleep))

        assertEquals(
            listOf(
                Triple("bedtime:2026-10-16:2026-10-16T20:30:00Z", "2026-10-16T20:30:00Z", "2026-10-16T21:00:00Z"),
                Triple("bedtime:2026-10-17:2026-10-17T22:00:00Z", "2026-10-17T22:00:00Z", "2026-10-17T22:30:00Z"),
            ),
            planned.map { Triple(it.key, "${it.fireAt}", "${it.startsAt}") },
        )
        assertTrue(planned.all { it.itemId.isEmpty() && it.title.isEmpty() && it.kind == ReminderKind.BEDTIME })
    }

    @Test
    fun onlyTheReminderOfATaskThatRingsAsAnAlarmIsMarkedAndAMovedOneStaysMarked() {
        val nights = listOf(night("2026-10-16", bed = "23:00", wake = "06:45"))
        val ringing = task("ring", at = "15:00", alarm = true)
        val quiet = task("quiet", at = "16:00")
        val silentAlarm = task("silent", at = "17:00", notifications = false, alarm = true)
        val alerted = event("e1").copy(alarm = true)
        val inTheNight = task("night", date = "2026-10-16", at = "23:30", alarm = true)

        val planned = plan(
            sources(
                ringing,
                quiet,
                silentAlarm,
                alerted,
                inTheNight,
                sleep = ReminderSleep(muteSemp = true, prepMinutes = null, nights),
            ),
        )

        assertEquals(
            listOf("e1" to false, "ring" to true, "quiet" to false, "night" to true),
            planned.map { it.itemId to it.alarm },
        )
        assertEquals(Instant.parse("2026-10-17T04:45:00Z"), planned.last().fireAt)
    }

    @Test
    fun aReminderInsideANightMovesToItsWakeTimeOnlyWhileNotificationsAreMutedInSleep() {
        val entries = arrayOf(event("night", at = "23:30", alert = 0), event("evening", at = "22:00", alert = 0))
        val nights = listOf(night("2026-10-16", bed = "23:00", wake = "06:45"))

        val muted = plan(sources(*entries, sleep = ReminderSleep(muteSemp = true, prepMinutes = null, nights)))
        val loud = fires(sources(*entries, sleep = ReminderSleep(muteSemp = false, prepMinutes = null, nights)))

        // Bed at 23:00 (21:00Z) on 16 October, wake at 06:45 on 17 October (04:45Z).
        assertEquals(
            listOf("evening:2026-10-16T20:00:00Z", "night:2026-10-17T04:45:00Z"),
            muted.map { it.key },
        )
        assertEquals(Instant.parse("2026-10-16T21:30:00Z"), muted.last().startsAt)
        assertEquals(listOf("evening" to "2026-10-16T20:00:00Z", "night" to "2026-10-16T21:30:00Z"), loud)
    }
}

private val INVALID = FailureKind.INVALID_DATA

private val ALL_ON = AccountNotificationPrefs(
    approvals = true,
    invites = true,
    reminders = true,
    calendarChanges = true,
    problemsLevel = AccountProblemsLevel.CRITICAL,
    problemsSummary = true,
    badgeApprovals = true,
    badgeInvites = true,
    badgeInbox = true,
)

private class Prefs(val prefs: RepositoryResult<AccountNotificationPrefs>) : AccountNotificationRepository {
    override suspend fun load() = prefs

    override suspend fun setSwitch(switch: AccountNotificationSwitch, on: Boolean) = error("not used")

    override suspend fun setProblemsLevel(level: AccountProblemsLevel) = error("not used")
}

private fun window(vararg entries: CalendarEntry, zone: String = "Europe/Prague", notify: Boolean = true) =
    CalendarWindow(
        CalendarTimeline(zone, TODAY, 0, TODAY, TODAY, entries.toList()),
        listOf(calendar("work").copy(notify = notify)),
        0,
    )

private fun sleepWith(settings: SleepSettings) = RecordingSleepRepository(
    overviewResult = RepositoryResult.Content(SleepOverview(settings, emptyList(), null)),
).apply { nightsResult = RepositoryResult.Content(listOf(night("2026-10-16"))) }

class LoadDeviceRemindersTest {

    private val off = sampleSettings().copy(enabled = false)

    @Test
    fun theCalendarIsReadInTheMonthWindowsFromTheDayBeforeTodayToTheLastDayThatCanRemindWithinTheHorizon() = runTest {
        val calendar = RecordingCalendarRepository(window(event("e1")))

        LoadDeviceReminders(calendar, sleepWith(off), Prefs(RepositoryResult.Content(ALL_ON)))(NOW, TODAY)

        // From 15 October to 21 November (16 October + 7 + 29 days): the windows of October and November.
        assertEquals(listOf(TODAY.plusDays(-1).calendarWindow(), day("2026-11-01").calendarWindow()), calendar.ranges)
    }

    @Test
    fun theRemindersArePlannedFromTheTimelineTheMutedCalendarsThePreferencesAndTheSleepSettings() = runTest {
        val load = { prefs: AccountNotificationPrefs, notify: Boolean, settings: SleepSettings ->
            LoadDeviceReminders(
                RecordingCalendarRepository(window(event("e1"), notify = notify)),
                sleepWith(settings),
                Prefs(RepositoryResult.Content(prefs)),
            )
        }
        val muteOnly = sampleSettings().copy(prepReminder = false)

        val kinds = listOf(
            load(ALL_ON, true, off)(NOW, TODAY),
            load(ALL_ON, false, off)(NOW, TODAY),
            load(ALL_ON.copy(reminders = false), true, off)(NOW, TODAY),
            load(ALL_ON, true, sampleSettings())(NOW, TODAY),
            load(ALL_ON, true, muteOnly)(NOW, TODAY),
        ).map { result -> assertIs<RepositoryResult.Content<List<UpcomingReminder>>>(result).value.map { it.kind } }

        assertEquals(
            listOf(
                listOf(ReminderKind.EVENT),
                emptyList(),
                emptyList(),
                listOf(ReminderKind.EVENT, ReminderKind.BEDTIME),
                listOf(ReminderKind.EVENT),
            ),
            kinds,
        )
    }

    @Test
    fun theNightsAreReadOnlyWhileTheSleepPlanIsOnAndMovesOrAddsReminders() = runTest {
        val cases = listOf(
            off to emptyList(),
            sampleSettings().copy(muteSemp = false, prepReminder = false) to emptyList(),
            sampleSettings() to listOf("nights:2026-10-15..2026-10-23"),
            sampleSettings().copy(prepReminder = false) to listOf("nights:2026-10-15..2026-10-23"),
            sampleSettings().copy(muteSemp = false) to listOf("nights:2026-10-15..2026-10-23"),
        )
        for ((settings, nights) in cases) {
            val sleep = sleepWith(settings)

            LoadDeviceReminders(RecordingCalendarRepository(window()), sleep, Prefs(RepositoryResult.Content(ALL_ON)))(
                NOW,
                TODAY,
            )

            assertEquals(listOf("overview:null") + nights, sleep.calls, "$settings")
        }
    }

    @Test
    fun anyReadThatFailsFailsThePlan() = runTest {
        val unavailable = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        val prefs = Prefs(RepositoryResult.Content(ALL_ON))
        val nightsFail = sleepWith(sampleSettings()).apply { nightsResult = unavailable }

        assertEquals(
            listOf(unavailable, unavailable, unavailable, unavailable, RepositoryResult.Failure(INVALID)),
            listOf(
                LoadDeviceReminders(RecordingCalendarRepository(window()), sleepWith(off), Prefs(unavailable)),
                LoadDeviceReminders(RecordingCalendarRepository(null), sleepWith(off), prefs),
                LoadDeviceReminders(RecordingCalendarRepository(window()), RecordingSleepRepository(), prefs),
                LoadDeviceReminders(RecordingCalendarRepository(window()), nightsFail, prefs),
                LoadDeviceReminders(RecordingCalendarRepository(window(zone = "Not/AZone")), sleepWith(off), prefs),
            ).map { it(NOW, TODAY) },
        )
    }
}
