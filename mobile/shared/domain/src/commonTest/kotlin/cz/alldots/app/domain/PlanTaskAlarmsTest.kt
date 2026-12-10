package cz.alldots.app.domain

import cz.alldots.app.core.DeviceAlarmPhase
import cz.alldots.app.core.HeldDeviceAlarm
import kotlinx.datetime.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val ALARM_NOW = Instant.parse("2026-12-10T08:00:00Z")

private fun reminder(
    itemId: String,
    fireAt: String,
    alarm: Boolean = true,
    kind: ReminderKind = ReminderKind.TASK,
    title: String = "Title $itemId",
) = UpcomingReminder(
    key = "$itemId:$fireAt",
    itemId = itemId,
    kind = kind,
    title = title,
    fireAt = Instant.parse(fireAt),
    startsAt = Instant.parse(fireAt),
    alarm = alarm,
)

private fun scheduled(id: String) = HeldDeviceAlarm(id, DeviceAlarmPhase.SCHEDULED)

private fun alerting(id: String) = HeldDeviceAlarm(id, DeviceAlarmPhase.ALERTING)

class PlanTaskAlarmsTest {

    @Test
    fun aTaskReminderMarkedAsAnAlarmRingsWithTheTaskTitleAtItsMoment() {
        val ring = reminder("t1", "2026-12-10T13:00:00Z")

        val plan = PlanTaskAlarms(listOf(ring), emptyMap(), emptyList(), ALARM_NOW)

        assertEquals(
            listOf(TaskAlarmRequest(PlanTaskAlarms.key(ring), ring.key, ring.fireAt, "Title t1")),
            plan.schedule,
        )
        assertEquals(emptyList(), plan.cancel)
        assertEquals(emptyMap(), plan.keep)
    }

    @Test
    fun aPlainReminderAnEventABedtimeAndAPassedMomentRingNothing() {
        val reminders = listOf(
            reminder("plain", "2026-12-10T13:00:00Z", alarm = false),
            reminder("event", "2026-12-10T13:00:00Z", kind = ReminderKind.EVENT),
            reminder("", "2026-12-10T21:00:00Z", kind = ReminderKind.BEDTIME),
            reminder("past", "2026-12-10T07:59:00Z"),
            reminder("now", "2026-12-10T08:00:00Z"),
        )

        assertEquals(emptyList(), PlanTaskAlarms(reminders, emptyMap(), emptyList(), ALARM_NOW).schedule)
    }

    @Test
    fun anAlarmTheDeviceHoldsForAReminderStillPlannedStaysAndIsNotRungAgain() {
        val ring = reminder("t1", "2026-12-10T13:00:00Z")
        val key = PlanTaskAlarms.key(ring)

        val plan = PlanTaskAlarms(listOf(ring), mapOf(key to "a1"), listOf(scheduled("a1")), ALARM_NOW)

        assertEquals(emptyList(), plan.schedule)
        assertEquals(emptyList(), plan.cancel)
        assertEquals(mapOf(key to "a1"), plan.keep)
    }

    @Test
    fun aTaskMovedToAnotherMomentCancelsItsOldAlarmAndRingsTheNewOne() {
        val before = reminder("t1", "2026-12-10T13:00:00Z")
        val after = reminder("t1", "2026-12-10T15:30:00Z")

        val plan = PlanTaskAlarms(
            listOf(after),
            mapOf(PlanTaskAlarms.key(before) to "a1"),
            listOf(scheduled("a1")),
            ALARM_NOW,
        )

        assertEquals(listOf(after.fireAt), plan.schedule.map { it.ringAt })
        assertEquals(listOf("a1"), plan.cancel)
        assertEquals(emptyMap(), plan.keep)
    }

    @Test
    fun aRenamedTaskRingsAnewWithItsNewTitle() {
        val before = reminder("t1", "2026-12-10T13:00:00Z", title = "Call mum")
        val after = reminder("t1", "2026-12-10T13:00:00Z", title = "Call dad")

        val plan = PlanTaskAlarms(
            listOf(after),
            mapOf(PlanTaskAlarms.key(before) to "a1"),
            listOf(scheduled("a1")),
            ALARM_NOW,
        )

        assertEquals(listOf("Call dad"), plan.schedule.map { it.title })
        assertEquals(listOf("a1"), plan.cancel)
    }

    @Test
    fun anAlarmNoReminderAsksForAnyMoreIsCancelledUnlessItRingsNow() {
        val gone = reminder("gone", "2026-12-10T13:00:00Z")
        val ringing = reminder("ringing", "2026-12-10T07:59:00Z")

        val plan = PlanTaskAlarms(
            emptyList(),
            mapOf(PlanTaskAlarms.key(gone) to "a1", PlanTaskAlarms.key(ringing) to "a2"),
            listOf(scheduled("a1"), alerting("a2")),
            ALARM_NOW,
        )

        assertEquals(listOf("a1"), plan.cancel)
        assertEquals(mapOf(PlanTaskAlarms.key(ringing) to "a2"), plan.keep)
    }

    @Test
    fun anAlarmTheDeviceNoLongerHoldsIsForgottenAndRungAgainWhileItsReminderIsStillAhead() {
        val ring = reminder("t1", "2026-12-10T13:00:00Z")
        val stopped = reminder("t2", "2026-12-10T07:00:00Z")

        val plan = PlanTaskAlarms(
            listOf(ring),
            mapOf(PlanTaskAlarms.key(ring) to "a1", PlanTaskAlarms.key(stopped) to "a2"),
            emptyList(),
            ALARM_NOW,
        )

        assertEquals(listOf(ring.key), plan.schedule.map { it.reminderKey })
        assertEquals(emptyList(), plan.cancel)
        assertEquals(emptyMap(), plan.keep)
    }

    @Test
    fun theAlarmsOfOtherOwnersAreLeftAlone() {
        val plan = PlanTaskAlarms(
            emptyList(),
            mapOf("sleep:2026-12-11T05:45:00Z" to "s1", "debug:2026-12-10T09:00:00Z:d1" to "d1"),
            listOf(scheduled("s1"), scheduled("d1")),
            ALARM_NOW,
        )

        assertEquals(TaskAlarmPlan(emptyList(), emptyList(), emptyMap()), plan)
    }

    @Test
    fun noMoreThanTheLimitRingsSoonestFirstAndTiesAreOrderedByKey() {
        val reminders = (1..PlanTaskAlarms.LIMIT + 5).map {
            val day = (10 + it / 10).toString().padStart(2, '0')
            reminder("t${it.toString().padStart(2, '0')}", "2026-12-${day}T13:00:00Z")
        }.reversed()

        val plan = PlanTaskAlarms(reminders, emptyMap(), emptyList(), ALARM_NOW)

        val expected = reminders.sortedWith(compareBy<UpcomingReminder> { it.fireAt }.thenBy { it.key })
            .take(PlanTaskAlarms.LIMIT)
            .map { it.key }
        assertEquals(expected, plan.schedule.map { it.reminderKey })
    }

    @Test
    fun aTaskKeyNamesTheReminderItStandsForAndNoOtherKeyIsATaskKey() {
        val ring = reminder("t1", "2026-12-10T13:00:00Z", title = "With | a bar")
        val key = PlanTaskAlarms.key(ring)

        assertTrue(PlanTaskAlarms.isTaskKey(key))
        assertEquals("t1:2026-12-10T13:00:00Z", PlanTaskAlarms.reminderKey(key))
        assertFalse(PlanTaskAlarms.isTaskKey("sleep:2026-12-11T05:45:00Z"))
        assertNull(PlanTaskAlarms.reminderKey("debug:x"))
    }
}
