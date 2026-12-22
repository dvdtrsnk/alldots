package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class EventSpanRulesTest {
    private val meeting = Schedule("2026-12-22", "14:00", "15:30")
    private val party = Schedule("2026-12-31", "19:00", "01:30", endDate = "2027-01-01")
    private val trip = Schedule("2026-12-22", "10:00", "12:00", endDate = "2026-12-24")
    private val allDay = Schedule("2026-12-22", null, null)

    @Test fun `the length counts the days between`() {
        assertEquals(90, EventSpanRules.lengthMinutes(meeting))
        assertEquals(390, EventSpanRules.lengthMinutes(party))
        assertEquals(2 * 1440 + 120, EventSpanRules.lengthMinutes(trip))
        assertNull(EventSpanRules.lengthMinutes(allDay))
    }

    @Test fun `a new day takes the last day along`() {
        assertEquals(meeting.copy(date = "2027-01-05"), EventSpanRules.withDay(meeting, "2027-01-05"))
        assertEquals(party.copy(date = "2027-01-05", endDate = "2027-01-06"), EventSpanRules.withDay(party, "2027-01-05"))
        assertEquals(trip.copy(date = "2026-12-20", endDate = "2026-12-22"), EventSpanRules.withDay(trip, "2026-12-20"))
        assertEquals(meeting, EventSpanRules.withDay(meeting, "soon"))
    }

    @Test fun `an end before the start is on the following day`() {
        assertEquals(meeting.copy(timeTo = "00:30", endDate = "2026-12-23"), EventSpanRules.withEnd(meeting, "0:30"))
        assertEquals(party.copy(timeTo = "23:00", endDate = null), EventSpanRules.withEnd(party, "23:00"))
        assertEquals(party.copy(timeTo = "02:00"), EventSpanRules.withEnd(party, "02:00"))
        assertEquals(meeting.copy(timeTo = "23:59"), EventSpanRules.withEnd(meeting, "23:59"))
    }

    @Test fun `midnight ends the day before it`() {
        assertEquals(meeting.copy(timeTo = "24:00"), EventSpanRules.withEnd(meeting, "00:00"))
        assertEquals(party.copy(timeTo = "24:00", endDate = null), EventSpanRules.withEnd(party, "00:00"))
    }

    @Test fun `an event of a day or longer ends on its last day`() {
        assertEquals(trip.copy(timeTo = "09:00"), EventSpanRules.withEnd(trip, "09:00"))
        assertEquals(trip.copy(timeTo = "18:00"), EventSpanRules.withEnd(trip, "18:00"))
    }

    @Test fun `an end that is the start or no time changes nothing`() {
        assertEquals(meeting, EventSpanRules.withEnd(meeting, "14:00"))
        assertEquals(meeting, EventSpanRules.withEnd(meeting, "later"))
        assertEquals(allDay, EventSpanRules.withEnd(allDay, "10:00"))
    }

    @Test fun `a new start keeps the length over midnight and back`() {
        assertEquals(Schedule("2026-12-22", "16:00", "17:30"), EventSpanRules.withStart(meeting, "16:00"))
        val late = Schedule("2026-12-22", "23:00", "00:30", endDate = "2026-12-23")
        assertEquals(late, EventSpanRules.withStart(meeting, "23:00"))
        assertEquals(meeting, EventSpanRules.withStart(late, "14:00"))
        assertEquals(Schedule("2026-12-22", "09:00", null), EventSpanRules.withStart(allDay, "09:00"))
        assertEquals(meeting, EventSpanRules.withStart(meeting, "24:00"))
    }

    @Test fun `a last day is set and taken back`() {
        assertEquals(meeting.copy(endDate = "2026-12-23"), EventSpanRules.withLastDay(meeting, "2026-12-23"))
        assertEquals(allDay.copy(endDate = "2026-12-24"), EventSpanRules.withLastDay(allDay, "2026-12-24"))
        assertEquals(trip.copy(endDate = null), EventSpanRules.withLastDay(trip, null))
        assertEquals(trip.copy(endDate = null), EventSpanRules.withLastDay(trip, "2026-12-22"))
        assertEquals(trip, EventSpanRules.withLastDay(trip, "2026-12-21"))
    }

    @Test fun `an event taken back to one day still ends after its start`() {
        assertEquals(Schedule("2026-12-31", "19:00", "20:00"), EventSpanRules.withLastDay(party, null))
        val late = Schedule("2026-12-31", "23:30", "01:30", endDate = "2027-01-01")
        assertEquals(Schedule("2026-12-31", "23:30", "24:00"), EventSpanRules.withLastDay(late, null))
    }
}
