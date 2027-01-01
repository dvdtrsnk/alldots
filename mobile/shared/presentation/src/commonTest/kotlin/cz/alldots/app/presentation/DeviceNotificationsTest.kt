package cz.alldots.app.presentation

import cz.alldots.app.core.AccountNotificationSwitch
import cz.alldots.app.core.AccountProblemsLevel
import cz.alldots.app.core.ApnsEnvironment
import cz.alldots.app.core.AppPlatform
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemoryPushSubscriptionStorage
import cz.alldots.app.domain.AccountNotificationPrefs
import cz.alldots.app.domain.AccountNotificationRepository
import cz.alldots.app.domain.BadgeCounts
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.LoadAppBadge
import cz.alldots.app.domain.LoadDeviceReminders
import cz.alldots.app.domain.LoadSleepSchedule
import cz.alldots.app.domain.PushRepository
import cz.alldots.app.domain.RegisterPushSubscription
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SleepShortcutTrigger
import cz.alldots.app.domain.SleepTriggerAnchor
import cz.alldots.app.domain.SleepTriggerKind
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import kotlinx.datetime.TimeZone
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

private val PREFS = AccountNotificationPrefs(
    approvals = true,
    invites = true,
    reminders = true,
    calendarChanges = true,
    problemsLevel = AccountProblemsLevel.CRITICAL,
    problemsSummary = true,
    badgeApprovals = true,
    badgeInvites = true,
    badgeInbox = false,
)

private class ScriptedPush(
    var registered: () -> RepositoryResult<String> = { RepositoryResult.Content("sub-1") },
    var counts: () -> RepositoryResult<BadgeCounts> = { RepositoryResult.Content(BadgeCounts(1, 2, 4)) },
) : PushRepository {
    override suspend fun register(deviceToken: String, environment: ApnsEnvironment, platform: AppPlatform) =
        heldBack() ?: registered()

    override suspend fun revoke(subscriptionId: String): RepositoryResult<Unit> = error("not used")

    override suspend fun badgeCounts() = heldBack() ?: counts()
}

private object StoredPrefs : AccountNotificationRepository {
    override suspend fun load() = heldBack() ?: RepositoryResult.Content(PREFS)

    override suspend fun setSwitch(switch: AccountNotificationSwitch, on: Boolean) = error("not used")

    override suspend fun setProblemsLevel(level: AccountProblemsLevel) = error("not used")
}

class DeviceNotificationsTest {
    private val storage = InMemoryPushSubscriptionStorage()

    private val calendar = FakeCalendarRepository().apply {
        val alerted = entry("e1").copy(alertMinutes = 15)
        val task = entry("t1", kind = CalendarEntryKind.TASK, schedule = schedule("14:00", null))
            .copy(notifications = true)
        onWindow = { _, _ -> RepositoryResult.Content(window(listOf(alerted, task))) }
    }
    private val sleep =
        FakeSleepRepository(sleepContent(sleepOverview(settings = sleepSettings().copy(enabled = false))))

    private fun notifications(push: ScriptedPush = ScriptedPush(), changes: Flow<Unit> = emptyFlow()) =
        DeviceNotifications(
            RegisterPushSubscription(push, storage),
            LoadDeviceReminders(calendar, sleep, StoredPrefs),
            LoadAppBadge(push, StoredPrefs),
            changes,
            zone = { TimeZone.UTC },
        )

    @Test fun `only what names a lost space belongs to it`() {
        val notifications = notifications()
        fun reminder(kind: DeviceReminderKind, space: String?) = notifications.payload(
            DeviceReminder("r", kind, "i1", "Plan", "2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z", space),
        )
        val cases = listOf(
            "event reminder of the space" to reminder(DeviceReminderKind.EVENT, "s1") to true,
            "task reminder of the space" to reminder(DeviceReminderKind.TASK, "s1") to true,
            "push whose link names it" to mapOf("link_href" to "/?page=project&id=p1&space=s1") to true,
            "personal reminder" to reminder(DeviceReminderKind.TASK, null) to false,
            "reminder of another space" to reminder(DeviceReminderKind.EVENT, "s2") to false,
            "removed or ended sharing" to mapOf("link_href" to "/?page=projects") to false,
        )

        for ((named, belongs) in cases) {
            assertEquals(belongs, notifications.belongs(named.second, "s1"), named.first)
        }
    }

    @Test fun `a registered token is reported and its subscription kept`() = runTest {
        assertTrue(notifications().register("ab12", ApnsEnvironment.SANDBOX, AppPlatform.IOS))
        assertEquals("sub-1", storage.load())
    }

    @Test fun `a refused or crashed registration is reported as not registered`() = runTest {
        val refused = ScriptedPush(registered = { RepositoryResult.Failure(FailureKind.UNAVAILABLE) })
        val crashed = ScriptedPush(registered = { error("boom") })
        assertFalse(notifications(refused).register("ab12", ApnsEnvironment.SANDBOX, AppPlatform.IOS))
        assertFalse(notifications(crashed).register("ab12", ApnsEnvironment.SANDBOX, AppPlatform.IOS))
        assertNull(storage.load())
    }

    @Test fun `reminders are planned from the device's day and keep their key and kind`() = runTest {
        // 10:00 and 14:00 in Prague on 16 October 2026 are 08:00Z and 12:00Z.
        assertEquals(
            listOf(
                DeviceReminder(
                    "e1:2026-10-16T07:45:00Z", DeviceReminderKind.EVENT, "e1", "Title e1",
                    "2026-10-16T07:45:00Z", "2026-10-16T08:00:00Z",
                ),
                DeviceReminder(
                    "t1:2026-10-16T12:00:00Z", DeviceReminderKind.TASK, "t1", "Title t1",
                    "2026-10-16T12:00:00Z", "2026-10-16T12:00:00Z",
                ),
            ),
            notifications().reminders("2026-10-16T00:00:00Z"),
        )
        assertEquals(CalendarDay(2026, 10, 15).calendarWindow(), calendar.ranges.first())
    }

    @Test fun `unreadable reminders and badge are null so the device keeps what it has`() = runTest {
        val failing = ScriptedPush(counts = { RepositoryResult.Failure(FailureKind.UNAUTHORIZED) })
        calendar.onWindow = { _, _ -> RepositoryResult.Failure(FailureKind.UNAVAILABLE) }
        assertNull(notifications(failing).reminders("2026-10-16T00:00:00Z"))
        assertNull(notifications(failing).badge())
        val crashing = ScriptedPush(counts = { error("boom") })
        calendar.onWindow = { _, _ -> error("boom") }
        assertNull(notifications(crashing).reminders("2026-10-16T00:00:00Z"))
        assertNull(notifications(crashing).badge())
    }

    @Test fun `a bedtime reminder carries no item and its payload leads nowhere`() = runTest {
        val withBedtime = FakeSleepRepository(
            sleepContent(sleepOverview()),
            nightsAnswer = RepositoryResult.Content(listOf(sleepFridayNight())),
        )
        val notifications = DeviceNotifications(
            RegisterPushSubscription(ScriptedPush(), storage),
            LoadDeviceReminders(FakeCalendarRepository(), withBedtime, StoredPrefs),
            LoadAppBadge(ScriptedPush(), StoredPrefs),
            emptyFlow(),
            zone = { TimeZone.UTC },
        )

        val bedtime = notifications.reminders("${sleepFridayNight().night}T00:00:00Z").orEmpty().single()

        assertEquals(DeviceReminderKind.BEDTIME, bedtime.kind)
        assertEquals("" to "", bedtime.itemId to bedtime.title)
        assertEquals(emptyMap(), notifications.payload(bedtime))
        assertNull(notifications.target(notifications.payload(bedtime)))
    }

    @Test fun `a start that is no instant reads nothing and keeps what the device has`() = runTest {
        assertNull(notifications().reminders("now"))
        assertTrue(calendar.ranges.isEmpty())
    }

    @Test fun `the changes are those the notifications were created with`() {
        val changes = flowOf(Unit)
        assertSame(changes, notifications(changes = changes).changes)
    }

    @Test fun `the badge counts the approvals and invitations the person counts`() = runTest {
        assertEquals(3, notifications().badge())
    }

    @Test fun `a tapped notification leads to what its payload names`() {
        val cases: List<Pair<Map<String, String>, NotificationTarget?>> = listOf(
            mapOf("event_id" to "e1", "calendar_id" to "c1") to NotificationTarget.Event("e1"),
            mapOf("invitation_id" to "i1") to NotificationTarget.Invitations,
            mapOf("invitation_id" to "i1", "event_id" to "e1") to NotificationTarget.Invitations,
            mapOf("task_id" to "t1") to NotificationTarget.Task("t1"),
            mapOf("event_id" to "") to null,
            mapOf("notification_id" to "n1", "link_href" to "/approvals") to null,
            mapOf("notification_id" to "n1", "link_href" to "?page=space-invitations") to null,
            mapOf("link_href" to "/?page=spaces", "space_id" to "s1", "space_name" to "Rodina") to null,
            mapOf("link_href" to "/inbox?x=1&page=spaces") to null,
            mapOf("link_href" to "?page=devices") to null,
            mapOf("link_href" to "") to null,
            mapOf("event_id" to "e1", "link_href" to "?page=spaces") to NotificationTarget.Event("e1"),
            mapOf("event_id" to "e1", "space_id" to "S1") to NotificationTarget.Event("e1", "S1"),
            mapOf("event_id" to "e1", "space_id" to " ") to NotificationTarget.Event("e1"),
            mapOf("task_id" to "t1", "space_id" to "S1") to NotificationTarget.Task("t1", "S1"),
            emptyMap<String, String>() to null,
        )
        val notifications = notifications()
        for ((payload, target) in cases) assertEquals(target, notifications.target(payload), "$payload")
    }

    @Test fun `a tapped assignment names the task and the space it is in`() {
        val cases: List<Pair<Map<String, String>, NotificationTarget?>> = listOf(
            mapOf(
                "link_href" to "?page=task&id=T1",
                "space_id" to "S1",
                "space_name" to "Rodina",
                "notification_id" to "n1",
            ) to NotificationTarget.Task("T1", "S1"),
            mapOf("link_href" to "/?x=1&id=T1&page=task", "space_id" to "S1") to NotificationTarget.Task("T1", "S1"),
            mapOf("link_href" to "?page=task&id=T1") to NotificationTarget.Task("T1", null),
            mapOf("link_href" to "?page=task&id=T1", "space_id" to "") to NotificationTarget.Task("T1", null),
            mapOf("link_href" to "?page=task&id=T1", "space_id" to " ") to NotificationTarget.Task("T1", null),
            mapOf("task_id" to "T2", "link_href" to "?page=task&id=T1", "space_id" to "S1") to
                NotificationTarget.Task("T2", "S1"),
            mapOf("link_href" to "?page=task", "space_id" to "S1") to null,
            mapOf("link_href" to "?page=task&id=", "space_id" to "S1") to null,
            mapOf("link_href" to "?page=tasks&id=T1", "space_id" to "S1") to null,
        )
        val notifications = notifications()
        for ((payload, target) in cases) assertEquals(target, notifications.target(payload), "$payload")
    }

    @Test fun `a tapped link of the sharing names the invitations the project or the projects`() {
        val cases: List<Pair<Map<String, String>, NotificationTarget?>> = listOf(
            mapOf("link_href" to "?page=project-invitations") to NotificationTarget.ProjectInvitations,
            mapOf("link_href" to "?page=project&id=P1&space=S1") to NotificationTarget.Project("P1", "S1"),
            mapOf("link_href" to "/?space=S1&id=P1&page=project", "space_id" to "S9") to
                NotificationTarget.Project("P1", "S1"),
            mapOf("link_href" to "?page=projects") to NotificationTarget.Projects,
            mapOf("link_href" to "?page=project&space=S1") to null,
            mapOf("link_href" to "?page=project&id=P1") to null,
            mapOf("link_href" to "?page=project&id=&space=S1") to null,
            mapOf("link_href" to "?page=project&id=P1&space=") to null,
            mapOf("link_href" to "?page=project&id= &space=S1") to null,
            mapOf("link_href" to "?page=project") to null,
            mapOf("link_href" to "?page=projects-archive") to null,
            mapOf("link_href" to "?page=space-invitations") to null,
            mapOf("link_href" to "?page=spaces") to null,
            mapOf("event_id" to "e1", "link_href" to "?page=projects") to NotificationTarget.Event("e1"),
            mapOf("link_href" to "?page=projects&approvalRequestId=A1") to NotificationTarget.Approval("A1"),
        )
        val notifications = notifications()
        for ((payload, target) in cases) assertEquals(target, notifications.target(payload), "$payload")
    }

    @Test fun `a tapped link of an item names it its database and its space`() {
        val cases: List<Pair<String, NotificationTarget?>> = listOf(
            "?page=item&id=I1&database=events" to NotificationTarget.Item("I1", "events"),
            "?page=item&id=I1&database=events&space=S1" to NotificationTarget.Item("I1", "events", "S1"),
            "/?space=S1&database=files&id=I1&page=item" to NotificationTarget.Item("I1", "files", "S1"),
            "?page=item&id=I1&database=events&space=" to NotificationTarget.Item("I1", "events"),
            "?page=item&database=events" to null,
            "?page=item&id=&database=events" to null,
            "?page=item&id= &database=events" to null,
            "?page=item&id=I1" to null,
            "?page=item&id=I1&database=" to null,
            "?page=item&id=I1&database= " to null,
        )
        val notifications = notifications()
        for ((link, target) in cases) assertEquals(target, notifications.target(mapOf("link_href" to link)), link)
    }

    @Test fun `a tapped approval names the request and the space it is in`() {
        val chat = "?page=semp-chats&tab=semp&approvalRequestId=A1"
        val cases: List<Pair<Map<String, String>, NotificationTarget?>> = listOf(
            mapOf("link_href" to chat, "notification_id" to "n1") to NotificationTarget.Approval("A1"),
            mapOf("link_href" to chat, "space_id" to "S1", "space_name" to "Rodina") to
                NotificationTarget.Approval("A1", "S1"),
            mapOf("link_href" to "?page=inbox&approvalRequestId=A1") to NotificationTarget.Approval("A1"),
            mapOf("link_href" to "?page=inbox&approvalRequestId=A1", "space_id" to "S1") to
                NotificationTarget.Approval("A1", "S1"),
            mapOf("link_href" to chat, "space_id" to " ") to NotificationTarget.Approval("A1"),
            mapOf("link_href" to "?page=inbox&approvalRequestId=", "space_id" to "S1") to null,
            mapOf("link_href" to "?page=inbox") to null,
        )
        val notifications = notifications()
        for ((payload, target) in cases) assertEquals(target, notifications.target(payload), "$payload")
    }

    @Test fun `the payload of a reminder leads back to its item`() {
        val notifications = notifications()
        val event = DeviceReminder("e1:a", DeviceReminderKind.EVENT, "e1", "Dinner", "f", "s")
        val task = DeviceReminder("t1:b", DeviceReminderKind.TASK, "t1", "Call", "f", "s")
        assertEquals(NotificationTarget.Event("e1"), notifications.target(notifications.payload(event)))
        assertEquals(NotificationTarget.Task("t1"), notifications.target(notifications.payload(task)))
    }

    @Test fun `the payload of a space reminder leads back to its item in the space`() {
        val notifications = notifications()
        val event = DeviceReminder("e1:a", DeviceReminderKind.EVENT, "e1", "Dinner", "f", "s", spaceId = "S1")
        val task = DeviceReminder("t1:b", DeviceReminderKind.TASK, "t1", "Call", "f", "s", spaceId = "S1")
        assertEquals("S1", notifications.payload(event)["space_id"])
        assertEquals(NotificationTarget.Event("e1", "S1"), notifications.target(notifications.payload(event)))
        assertEquals(NotificationTarget.Task("t1", "S1"), notifications.target(notifications.payload(task)))
    }

    @Test fun `a silent push asks for the reminders or the sleep alarms by its kind`() {
        val cases: List<Pair<Map<String, String>, DeviceResync?>> = listOf(
            mapOf("kind" to "remindersResync") to DeviceResync.REMINDERS,
            mapOf("kind" to "sleepResync") to DeviceResync.SLEEP_ALARMS,
            mapOf("kind" to "somethingElse") to null,
            mapOf("kind" to "") to null,
            mapOf("dismiss" to "n1") to null,
            emptyMap<String, String>() to null,
        )
        val notifications = notifications()
        for ((payload, resync) in cases) assertEquals(resync, notifications.resync(payload), "$payload")
    }

    @Test fun `the planned nights come with their bedtime and wake time in the device's zone`() = runTest {
        val trigger = SleepShortcutTrigger("t1", SleepTriggerAnchor.ALARM, -15, "wind-down", SleepTriggerKind.CUSTOM)
        val night = sleepFridayNight().copy(skippedTriggerIds = listOf("t1"))
        val settings = sleepSettings().copy(turnsOffSleepFocus = true, shortcutTriggers = listOf(trigger))
        val withNight = FakeSleepRepository(
            sleepContent(sleepOverview(settings = settings)),
            nightsAnswer = RepositoryResult.Content(listOf(night)),
        )
        val off = FakeSleepRepository(sleepContent(sleepOverview(settings = settings.copy(enabled = false))))
        val failing = FakeSleepRepository(
            sleepContent(sleepOverview(settings = settings)),
            nightsAnswer = RepositoryResult.Failure(FailureKind.UNAVAILABLE),
        )
        fun notifications(sleep: FakeSleepRepository) = DeviceNotifications(
            RegisterPushSubscription(ScriptedPush(), storage),
            LoadDeviceReminders(FakeCalendarRepository(), sleep, StoredPrefs),
            LoadAppBadge(ScriptedPush(), StoredPrefs),
            emptyFlow(),
            zone = { TimeZone.UTC },
            loadSleepSchedule = LoadSleepSchedule(sleep),
        )
        val items = listOf(
            SleepTriggerItem("t1", SleepTriggerMoment.ALARM, -15, "wind-down", SleepTriggerType.CUSTOM),
        )

        val schedule = notifications(withNight).sleepSchedule("${night.night}T00:00:00Z")

        val moment = DeviceSleepMoment(
            "${night.night}",
            "${night.night}T23:00:00Z",
            "${night.night.plusDays(1)}T06:45:00Z",
            true,
            listOf("t1"),
        )
        assertEquals(DeviceSleepSchedule(listOf(moment), items, true), schedule)
        assertEquals(
            DeviceSleepSchedule(emptyList(), items, true),
            notifications(off).sleepSchedule("${night.night}T00:00:00Z"),
            "the triggers and the focus switch come with the settings also while the plan is off",
        )
        assertNull(notifications(withNight).sleepSchedule("later"))
        assertNull(notifications(failing).sleepSchedule("${night.night}T00:00:00Z"))
        assertEquals(
            emptyList(),
            notifications(withNight).sleepSchedule("${night.night.plusDays(1)}T12:00:00Z")?.moments,
        )
        assertNull(notifications().sleepSchedule("${night.night}T00:00:00Z"))
    }
}
