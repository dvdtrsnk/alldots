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

    private fun end(schedule: Schedule, date: String, time: String?): Schedule =
        EventSpanRules.withEnd(schedule, date, time)
}
