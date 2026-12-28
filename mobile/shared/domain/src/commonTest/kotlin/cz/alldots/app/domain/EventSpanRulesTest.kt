package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class EventSpanRulesTest {
    @Test fun `a new start moves the end as far past midnight and over days`() {
        val party = Schedule("2026-10-16", "19:00", "01:30", "2026-10-17")
        assertEquals(
            Schedule("2026-10-18", "20:00", "02:30", "2026-10-19"),
            EventSpanRules.withStart(party, "2026-10-18", "20:00"),
        )
        assertEquals(Schedule("2026-10-16", "10:00", "16:30"), EventSpanRules.withStart(party, "2026-10-16", "10:00"))
        val trip = Schedule("2026-10-16", null, null, "2026-10-18")
        assertEquals(
            Schedule("2026-10-20", null, null, "2026-10-22"),
            EventSpanRules.withStart(trip, "2026-10-20", null),
        )
        assertEquals(trip, EventSpanRules.withStart(trip, "someday", null))
    }

    @Test fun `a new end may be on another day and stays after the start`() {
        val event = Schedule("2026-10-16", "19:00", "20:00")
        assertEquals(event.copy(timeTo = "01:30", endDate = "2026-10-17"), end(event, "2026-10-17", "01:30"))
        assertEquals(event.copy(timeTo = "24:00"), end(event, "2026-10-17", "00:00"))
        assertEquals(event.copy(timeTo = "19:05"), end(event, "2026-10-16", "18:00"))
        val party = event.copy(timeTo = "01:30", endDate = "2026-10-17")
        assertEquals(party.copy(endDate = "2026-10-18"), end(party, "2026-10-18", null), "Keeps its time")
        assertEquals(event.copy(timeTo = "19:05"), end(party, "2026-10-16", null), "Its time is before the start")
        val allDay = Schedule("2026-10-16", null, null)
        assertEquals(allDay.copy(endDate = "2026-10-18"), end(allDay, "2026-10-18", null))
        assertEquals(allDay, end(allDay, "2026-10-01", null))
        assertEquals(allDay, end(allDay, "someday", null))
    }

    @Test fun `an end typed as a time is the first such time after the start`() {
        val evening = Schedule("2026-12-22", "19:00", "20:00")
        val night = Schedule("2026-12-22", "19:00", "01:30", "2026-12-23")
        assertEquals(evening.copy(timeTo = "21:00"), EventSpanRules.withEndTime(evening, "21:00"))
        assertEquals(night, EventSpanRules.withEndTime(evening, "01:30"))
        assertEquals(evening.copy(timeTo = "24:00"), EventSpanRules.withEndTime(evening, "00:00"))
        assertEquals(evening.copy(timeTo = "23:00"), EventSpanRules.withEndTime(night, "23:00"))
        assertEquals(night, EventSpanRules.withEndTime(evening.copy(timeTo = null), "01:30"))
        assertEquals(evening, EventSpanRules.withEndTime(evening, "19:00"))
        val trip = Schedule("2026-12-22", "10:00", "12:00", "2026-12-24")
        assertEquals(trip.copy(timeTo = "09:00"), EventSpanRules.withEndTime(trip, "09:00"), "Keeps its last day")
        val allDay = Schedule("2026-12-22", null, null)
        assertEquals(allDay, EventSpanRules.withEndTime(allDay, "09:00"))
    }

    @Test fun `without an end day only an event of one night takes its end along`() {
        val night = Schedule("2026-12-10", "23:30", "00:30", "2026-12-11")
        assertEquals(night.copy("2026-12-14", endDate = "2026-12-15"), EventSpanRules.withDayAlone(night, "2026-12-14"))
        assertEquals(Schedule("2026-12-10", "20:00", "21:00"), EventSpanRules.withStartAlone(night, "20:00"))
        assertEquals(night.copy(timeTo = "00:45"), EventSpanRules.withEndAlone(night, "00:45"))

        val evening = Schedule("2026-12-10", "20:00", "21:00")
        val wholeDay = Schedule("2026-12-10", "10:00", "10:00", "2026-12-11")
        val allDay = Schedule("2026-12-10", null, null, "2026-12-12")
        for (other in listOf(evening, wholeDay, allDay)) {
            assertEquals(ScheduleRules.withDate(other, "2026-12-11"), EventSpanRules.withDayAlone(other, "2026-12-11"))
            assertEquals(ScheduleRules.withTimeFrom(other, "09:00"), EventSpanRules.withStartAlone(other, "09:00"))
            assertEquals(ScheduleRules.withTimeTo(other, "08:00"), EventSpanRules.withEndAlone(other, "08:00"))
        }
    }

    private fun end(schedule: Schedule, date: String, time: String?): Schedule =
        EventSpanRules.withEnd(schedule, date, time)
}
