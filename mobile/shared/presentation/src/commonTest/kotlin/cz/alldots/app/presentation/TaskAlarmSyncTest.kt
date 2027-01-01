package cz.alldots.app.presentation

import cz.alldots.app.core.AccountNotificationSwitch
import cz.alldots.app.core.AccountProblemsLevel
import cz.alldots.app.core.DeviceAlarmAuthorization
import cz.alldots.app.core.DeviceAlarmFailure
import cz.alldots.app.core.DeviceAlarmPhase
import cz.alldots.app.core.DeviceAlarmScheduling
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySleepAlarmLedger
import cz.alldots.app.core.InMemoryWakeStorage
import cz.alldots.app.domain.AccountNotificationPrefs
import cz.alldots.app.domain.AccountNotificationRepository
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.LoadDeviceReminders
import cz.alldots.app.domain.LoadSleepAlarmNights
import cz.alldots.app.domain.PlanTaskAlarms
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.Instant
import kotlinx.datetime.TimeZone
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private val ALARM_ZONE = TimeZone.of("Europe/Prague")

/** Eight in the morning in Prague on [DAY_ZERO]. */
private val ALARM_NOW = Instant.parse("2026-10-16T06:00:00Z")

/** 14:00 in Prague on [DAY_ZERO], and the key of the reminder of task `t1` at that moment. */
private const val T1_AT_TWO = "t1:2026-10-16T12:00:00Z"

private class AlarmPrefs(var reminders: Boolean = true) : AccountNotificationRepository {
    override suspend fun load() = heldBack() ?: RepositoryResult.Content(
        AccountNotificationPrefs(
            approvals = true,
            invites = true,
            reminders = reminders,
            calendarChanges = true,
            problemsLevel = AccountProblemsLevel.CRITICAL,
            problemsSummary = true,
            badgeApprovals = true,
            badgeInvites = true,
            badgeInbox = false,
        ),
    )

    override suspend fun setSwitch(switch: AccountNotificationSwitch, on: Boolean) = error("not used")

    override suspend fun setProblemsLevel(level: AccountProblemsLevel) = error("not used")
}

private fun alarmTask(
    id: String = "t1",
    at: String = "14:00",
    title: String = "Call the doctor",
    alarm: Boolean = true,
    notifications: Boolean = true,
    status: String = CalendarEntry.STATUS_OPEN,
) = entry(id, kind = CalendarEntryKind.TASK, schedule = schedule(at, null), status = status)
    .copy(title = title, notifications = notifications, alarm = alarm)

@OptIn(ExperimentalCoroutinesApi::class)
class TaskAlarmSyncTest : MainDispatcherTest() {
    private val device = ScriptedAlarms()
    private val ledger = InMemorySleepAlarmLedger()
    private val wake = WakeMissions(InMemoryWakeStorage(), device)
    private val prefs = AlarmPrefs()
    private val sleep =
        FakeSleepRepository(sleepContent(sleepOverview(settings = sleepSettings().copy(enabled = false))))
    private var tasks: List<CalendarEntry> = listOf(alarmTask())
    private val calendar = FakeCalendarRepository().apply {
        onWindow = { _, _ -> RepositoryResult.Content(window(tasks)) }
    }

    private fun sync() = TaskAlarmSync(
        LoadDeviceReminders(calendar, sleep, prefs),
        device,
        ledger,
        wake,
        now = { ALARM_NOW },
        zone = { ALARM_ZONE },
    )

    @Test fun `a task that rings as an alarm rings at its time with its title and is kept in the ledger`() =
        runTest(dispatcher) {
            val outcome = sync().sync()

            assertEquals(TaskAlarmSyncOutcome(SleepAlarmSyncResult.SYNCED, listOf(T1_AT_TWO)), outcome)
            assertEquals(listOf(Instant.parse("2026-10-16T12:00:00Z").epochSeconds), device.scheduledAt)
            assertEquals(listOf("Call the doctor"), device.reminderTitles)
            assertEquals(listOf("d1"), ledger.load().values.toList())
            assertTrue(ledger.load().keys.single().let(PlanTaskAlarms::isTaskKey))
        }

    @Test fun `a second run keeps the alarm it rang and rings nothing again`() = runTest(dispatcher) {
        sync().sync()

        val outcome = sync().sync()

        assertEquals(listOf(T1_AT_TWO), outcome.ringing)
        assertEquals(1, device.scheduledAt.size)
        assertEquals(emptyList(), device.cancelled)
    }

    @Test fun `a task moved on another device moves its alarm`() = runTest(dispatcher) {
        sync().sync()
        tasks = listOf(alarmTask(at = "15:30"))

        val outcome = sync().sync()

        assertEquals(listOf("d1"), device.cancelled)
        assertEquals(Instant.parse("2026-10-16T13:30:00Z").epochSeconds, device.scheduledAt.last())
        assertEquals(listOf("t1:2026-10-16T13:30:00Z"), outcome.ringing)
        assertEquals(listOf("d2"), ledger.load().values.toList())
    }

    @Test fun `a task done or switched to a notification or with reminders turned off loses its alarm`() =
        runTest(dispatcher) {
            val changes = listOf<() -> Unit>(
                { tasks = listOf(alarmTask(status = CalendarEntry.STATUS_DONE)) },
                { tasks = listOf(alarmTask(alarm = false)) },
                { tasks = listOf(alarmTask(notifications = false)) },
                { prefs.reminders = false },
            )
            for (change in changes) {
                tasks = listOf(alarmTask())
                prefs.reminders = true
                sync().sync()
                val id = ledger.load().values.single()
                change()

                val outcome = sync().sync()

                assertEquals(TaskAlarmSyncOutcome(SleepAlarmSyncResult.SYNCED, emptyList()), outcome)
                assertTrue(id in device.cancelled, "$id")
                assertEquals(emptyMap(), ledger.load())
            }
        }

    @Test fun `the device is not asked anything while no task rings and no task alarm is held`() =
        runTest(dispatcher) {
            tasks = listOf(alarmTask(alarm = false))

            val outcome = sync().sync()

            assertEquals(TaskAlarmSyncOutcome(SleepAlarmSyncResult.SYNCED, emptyList()), outcome)
            assertEquals(0, device.heldReads)
            assertEquals(emptyList(), device.scheduledAt)
        }

    @Test fun `a refused alarm is reported and its reminder is left to its notification`() = runTest(dispatcher) {
        device.scheduleAnswers.add(DeviceAlarmScheduling.Refused(DeviceAlarmFailure.NOT_AUTHORIZED))

        val outcome = sync().sync()

        assertEquals(TaskAlarmSyncOutcome(SleepAlarmSyncResult.NOT_AUTHORIZED, emptyList()), outcome)
        assertEquals(emptyMap(), ledger.load())
    }

    @Test fun `an alarm the device fails to ring is reported and not counted as ringing`() = runTest(dispatcher) {
        device.scheduleAnswers.add(DeviceAlarmScheduling.Failed)

        val outcome = sync().sync()

        assertEquals(TaskAlarmSyncOutcome(SleepAlarmSyncResult.DEVICE_FAILED, emptyList()), outcome)
    }

    @Test fun `alarms the device cannot list or remove are reported`() = runTest(dispatcher) {
        device.unreadable = true
        assertEquals(SleepAlarmSyncResult.DEVICE_FAILED, sync().sync().result)

        device.unreadable = false
        sync().sync()
        device.failToCancel = setOf("d1")
        tasks = listOf(alarmTask(at = "16:00"))
        assertEquals(SleepAlarmSyncResult.DEVICE_FAILED, sync().sync().result)
    }

    @Test fun `a read that fails keeps the alarms the device holds`() = runTest(dispatcher) {
        sync().sync()
        val before = ledger.load()
        calendar.onWindow = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }

        val outcome = sync().sync()

        assertEquals(TaskAlarmSyncOutcome(SleepAlarmSyncResult.READ_FAILED, emptyList()), outcome)
        assertEquals(before, ledger.load())
        assertEquals(emptyList(), device.cancelled)
    }

    @Test fun `a device without alarms is not touched`() = runTest(dispatcher) {
        device.authorization = DeviceAlarmAuthorization.UNSUPPORTED

        val outcome = sync().sync()

        assertEquals(TaskAlarmSyncOutcome(SleepAlarmSyncResult.UNSUPPORTED, emptyList()), outcome)
        assertEquals(emptyList(), calendar.calls)
        assertEquals(0, device.heldReads)
    }

    @Test fun `signing out removes the task alarms and leaves the sleep plan's and a ringing one`() =
        runTest(dispatcher) {
            tasks = listOf(alarmTask(), alarmTask(id = "t2", at = "16:00"))
            sync().sync()
            val ringingId = ledger.load().values.first()
            device.phases[ringingId] = DeviceAlarmPhase.ALERTING
            device.phases["s1"] = DeviceAlarmPhase.SCHEDULED
            ledger.save(ledger.load() + ("sleep:2026-10-17T04:45:00Z" to "s1"))

            val outcome = sync().signedOut()

            assertEquals(SleepAlarmSyncResult.SYNCED, outcome.result)
            assertEquals(listOf("d2"), device.cancelled)
            assertEquals(setOf(ringingId, "s1"), ledger.load().values.toSet())
        }

    @Test fun `the sleep alarm sync keeps a task alarm it does not own`() = runTest(dispatcher) {
        sync().sync()
        val sleepSync = SleepAlarmSync(
            LoadSleepAlarmNights(sleep),
            device,
            ledger,
            wake,
            now = { ALARM_NOW },
            zone = { ALARM_ZONE },
        )

        sleepSync.sync()

        assertEquals(emptyList(), device.cancelled)
        assertEquals(listOf("d1"), ledger.load().values.toList())
    }
}
