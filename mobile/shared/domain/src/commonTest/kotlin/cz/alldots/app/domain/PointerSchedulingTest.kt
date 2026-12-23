package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class PointerSchedulingTest {
    private val day = CalendarDay(2026, 10, 16)
    private val nextDay = CalendarDay(2026, 10, 17)

    private fun timed(from: String, to: String?) =
        CalendarSchedule(day, null, ClockTime.parse(from), to?.let { ClockTime.parse(it) })

    @Test fun `an event dragged late in the day ends past midnight and keeps its length`() {
        val moved = PointerScheduling.startAt(CalendarEntryKind.EVENT, timed("10:00", "12:00"), nextDay, 23 * 60)
        assertEquals(CalendarSchedule(nextDay, nextDay.plusDays(1), ClockTime(23 * 60), ClockTime(60)), moved)
        val back = PointerScheduling.startAt(CalendarEntryKind.EVENT, moved, day, 20 * 60)
        assertEquals(timed("20:00", "22:00"), back)
        val closing = PointerScheduling.startAt(CalendarEntryKind.EVENT, timed("10:00", "12:00"), day, 22 * 60)
        assertEquals(timed("22:00", "24:00"), closing)
    }

    @Test fun `an item dragged to a day without a time keeps its times and days`() {
        val trip = CalendarSchedule(day, day.plusDays(2), null, null)
        val moved = PointerScheduling.startAt(CalendarEntryKind.EVENT, trip, nextDay, null)
        assertEquals(CalendarSchedule(nextDay, nextDay.plusDays(2), null, null), moved)
    }

    @Test fun `a task dragged late in the day stays on it and an all day event gets an hour`() {
        val task = PointerScheduling.startAt(CalendarEntryKind.TASK, timed("10:00", null), day, 24 * 60)
        assertEquals(timed("23:30", null), task)
        val allDay = CalendarSchedule(day, null, null, null)
        val event = PointerScheduling.startAt(CalendarEntryKind.EVENT, allDay, day, 600)
        assertEquals(timed("10:00", "11:00"), event)
    }

    @Test fun `an edge stretches an event over midnight and stays a step from the other`() {
        val event = timed("22:00", "23:00")
        val longer = PointerScheduling.stretch(CalendarEntryKind.EVENT, event, ScheduleEdge.END, nextDay, 90)
        assertEquals(CalendarSchedule(day, nextDay, ClockTime(22 * 60), ClockTime(90)), longer)
        val shorter = PointerScheduling.stretch(CalendarEntryKind.EVENT, longer, ScheduleEdge.END, day, 60)
        assertEquals(timed("22:00", "22:15"), shorter)
        val later = PointerScheduling.stretch(CalendarEntryKind.EVENT, longer, ScheduleEdge.START, nextDay, 30)
        assertEquals(CalendarSchedule(nextDay, null, ClockTime(30), ClockTime(90)), later)
        val crossed = PointerScheduling.stretch(CalendarEntryKind.EVENT, event, ScheduleEdge.START, nextDay, 0)
        assertEquals(timed("22:45", "23:00"), crossed)
    }

    @Test fun `an edge of an all day event moves by days and never past the other`() {
        val trip = CalendarSchedule(day, day.plusDays(2), null, null)
        fun stretched(edge: ScheduleEdge, to: CalendarDay) =
            PointerScheduling.stretch(CalendarEntryKind.EVENT, trip, edge, to, null)
        assertEquals(CalendarSchedule(day, nextDay, null, null), stretched(ScheduleEdge.END, nextDay))
        assertEquals(CalendarSchedule(day, null, null, null), stretched(ScheduleEdge.END, day.plusDays(-3)))
        val shortest = CalendarSchedule(day.plusDays(2), null, null, null)
        assertEquals(shortest, stretched(ScheduleEdge.START, day.plusDays(9)))
    }

    @Test fun `an edge moved by days leaves a midnight before an end that is earlier in the day`() {
        fun night(from: String, to: String, last: CalendarDay = nextDay) =
            CalendarSchedule(day, last, ClockTime.parse(from), ClockTime.parse(to))
        fun stretched(schedule: CalendarSchedule, edge: ScheduleEdge, to: CalendarDay) =
            PointerScheduling.stretch(CalendarEntryKind.EVENT, schedule, edge, to, null)
        for (over in listOf(night("22:00", "01:30"), night("22:00", "22:00"))) {
            assertEquals(over, stretched(over, ScheduleEdge.END, day))
            assertEquals(over, stretched(over, ScheduleEdge.START, nextDay))
            assertEquals(over.copy(endDate = day.plusDays(3)), stretched(over, ScheduleEdge.END, day.plusDays(3)))
        }
        val byDay = night("10:00", "12:00")
        assertEquals(timed("10:00", "12:00"), stretched(byDay, ScheduleEdge.END, day))
    }

    @Test fun `an edge of a task stays on its day`() {
        val task = timed("10:00", null)
        val end = PointerScheduling.stretch(CalendarEntryKind.TASK, task, ScheduleEdge.END, nextDay, 11 * 60)
        assertEquals(timed("10:00", "11:00"), end)
        val start = PointerScheduling.stretch(CalendarEntryKind.TASK, task, ScheduleEdge.START, day, 9 * 60)
        assertEquals(timed("09:00", "10:30"), start)
        val allDay = CalendarSchedule(day, null, null, null)
        for ((schedule, minutes) in listOf(task to null, allDay to null, allDay to 600)) {
            for (edge in ScheduleEdge.entries) {
                val kept = PointerScheduling.stretch(CalendarEntryKind.TASK, schedule, edge, nextDay, minutes)
                assertEquals(schedule, kept)
            }
        }
    }
}
