package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class CalendarInvitationTest {
    private val first = CalendarDay(2026, 10, 28)

    @Test fun `an all-day invitation takes place on its days in UTC up to its last one`() {
        val cases = listOf(
            null to first,
            "2026-10-28T00:00:00.000Z" to first,
            "2026-10-30T00:00:00.000Z" to CalendarDay(2026, 10, 30),
            "2026-10-27T00:00:00.000Z" to first,
            "later" to first,
            "9999-12-31T23:59:59.000Z" to CalendarDay(9999, 12, 31),
            "+10000-01-01T00:00:00.000Z" to first,
            "0000-12-31T00:00:00.000Z" to first,
        )
        for ((endsAt, last) in cases) {
            // Neither a zone east nor one west of UTC moves the days.
            for (zone in listOf("Europe/Prague", "America/New_York")) {
                val invitation = invitation("2026-10-28T00:00:00.000Z", endsAt, zone, allDay = true)
                assertEquals(first to last, invitation.firstDay to invitation.lastDay, "$endsAt in $zone")
            }
        }
    }

    @Test fun `a timed invitation and one without a readable start have no days`() {
        val timed = invitation("2026-10-28T10:00:00Z", null, "Europe/Prague", allDay = false)
        assertEquals(null to null, timed.firstDay to timed.lastDay)
        val outside = listOf("0000-01-01T00:00:00.000Z", "-0044-03-15T00:00:00Z", "+10000-01-01T00:00:00Z")
        for (start in listOf(null, "soon") + outside) {
            val unreadable = invitation(start, "2026-10-28T00:00:00Z", null, allDay = true)
            assertEquals(null to null, unreadable.firstDay to unreadable.lastDay)
        }
    }

    private fun invitation(startsAt: String?, endsAt: String?, timeZone: String?, allDay: Boolean) = CalendarInvitation(
        id = "i1",
        kind = InvitationKind.INVITE,
        status = InvitationStatus.PENDING,
        title = "Review",
        startsAt = startsAt,
        endsAt = endsAt,
        timeZone = timeZone,
        allDay = allDay,
        place = null,
        organizerName = null,
        organizerEmail = null,
    )
}
