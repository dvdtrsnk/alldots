package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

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
}
