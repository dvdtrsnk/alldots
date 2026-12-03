package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class EventAttendanceTest {
    private fun attendance(vararg attendees: EventAttendee) =
        EventAttendance(EventOrganizer("Daniel", null, isSelf = false), attendees.toList(), true, false)

    @Test fun `every status records its answer and only an answer has one`() {
        assertEquals(AttendanceAnswer.ACCEPT, AttendanceStatus.ACCEPTED.answer())
        assertEquals(AttendanceAnswer.TENTATIVE, AttendanceStatus.TENTATIVE.answer())
        assertEquals(AttendanceAnswer.DECLINE, AttendanceStatus.DECLINED.answer())
        assertNull(AttendanceStatus.NEEDS_ACTION.answer())
        assertNull(AttendanceStatus.UNKNOWN.answer())
        AttendanceAnswer.entries.forEach { assertEquals(it, it.status().answer()) }
    }

    @Test fun `the own answer is the answer of the own attendee`() {
        val other = EventAttendee("Eva", null, AttendanceStatus.ACCEPTED, isSelf = false)
        assertNull(attendance(other).ownAnswer, "Not invited")
        val own = EventAttendee("Me", null, AttendanceStatus.NEEDS_ACTION, isSelf = true)
        assertNull(attendance(other, own).ownAnswer, "Not answered")
        assertEquals(
            AttendanceAnswer.DECLINE,
            attendance(other, own.copy(status = AttendanceStatus.DECLINED)).ownAnswer,
        )
    }

    @Test fun `an answer being sent shows on the own attendee only`() {
        val other = EventAttendee("Eva", null, AttendanceStatus.ACCEPTED, isSelf = false)
        val own = EventAttendee("Me", null, AttendanceStatus.NEEDS_ACTION, isSelf = true)
        val shown = attendance(other, own).answered(AttendanceAnswer.TENTATIVE)
        assertEquals(listOf(AttendanceStatus.ACCEPTED, AttendanceStatus.TENTATIVE), shown.attendees.map { it.status })
        assertEquals(AttendanceAnswer.TENTATIVE, shown.ownAnswer)
    }

    @Test fun `an event invites by mail when the person organizes it without an address or nobody is there yet`() {
        listOf(
            EventOrganizer("Me", null, isSelf = true) to true,
            EventOrganizer("Me", "me@example.test", isSelf = true) to false,
            EventOrganizer("Daniel", null, isSelf = false) to false,
        ).forEach { (organizer, byMail) ->
            assertEquals(byMail, EventAttendance(organizer, emptyList(), false, false).invitesByMail, "$organizer")
        }
        val other = EventAttendee("Eva", "eva@example.test", AttendanceStatus.ACCEPTED, isSelf = false)
        assertTrue(EventAttendance(null, emptyList(), false, false).invitesByMail)
        assertFalse(EventAttendance(null, listOf(other), false, false).invitesByMail)
    }

    @Test fun `a change adds new invitees as not answered and removes addresses ignoring case`() {
        val eva = EventAttendee("Eva", "Eva@Example.test", AttendanceStatus.ACCEPTED, isSelf = false, "p-eva")
        val jana = EventAttendee("Jana", null, AttendanceStatus.DECLINED, isSelf = false)
        val shown = attendance(eva, jana).changed(
            add = listOf(
                EventInvitee("eva@example.test", "Eva again", null),
                EventInvitee("petr@example.test", "Petr", "p-petr"),
                EventInvitee("PETR@example.test", "Petr twice", null),
            ),
            remove = emptyList(),
        )
        assertEquals(
            listOf(
                eva,
                jana,
                EventAttendee("Petr", "petr@example.test", AttendanceStatus.NEEDS_ACTION, false, "p-petr"),
            ),
            shown.attendees,
        )
        assertEquals(listOf(jana), attendance(eva, jana).changed(emptyList(), listOf("EVA@example.TEST")).attendees)
    }
}
