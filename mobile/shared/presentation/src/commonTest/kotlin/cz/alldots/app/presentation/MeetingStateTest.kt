package cz.alldots.app.presentation

import kotlin.test.Test
import kotlin.test.assertEquals

class MeetingStateTest {

    @Test fun `a shared event names who it invites besides its people, each once`() {
        fun attendee(name: String?, address: String?, personId: String? = null) =
            AttendanceAttendee(name, address, AttendeeStatus.ACCEPTED, isSelf = false, personId = personId)
        val state = MeetingState(
            inSpace = true,
            people = listOf(MeetingPersonRow("p1", "Ann")),
            attendance = ItemAttendance(
                organizer = AttendanceOrganizer("Bob", "bob@example.test", isSelf = false),
                attendees = listOf(
                    attendee("Ann", null),
                    attendee("Bob", "bob@example.test"),
                    attendee(null, "cy@example.test"),
                    attendee("Ann B.", null, personId = "p1"),
                ),
                canRespond = false,
                recurring = false,
                answer = null,
            ),
        )

        assertEquals(listOf("Bob", "cy@example.test"), state.invitedNames)
        assertEquals(emptyList(), state.copy(inSpace = false).invitedNames)
        assertEquals(emptyList(), state.copy(attendance = null).invitedNames)
    }
}
