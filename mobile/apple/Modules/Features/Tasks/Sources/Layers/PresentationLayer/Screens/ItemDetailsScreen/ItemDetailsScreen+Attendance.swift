import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Attendance
extension ItemDetailsScreen {

    /// `Invited (N)`: the organizer and the first attendees with their answers, and a row to all of them when there
    /// are more.
    func invitedSection(_ attendance: ItemAttendance) -> some View {
        let preview = AttendanceFormatting.preview(attendance.attendees)
        return Section {
            if let organizer = attendance.organizer {
                AttendeeRow(organizer: organizer)
                    .accessibilityIdentifier(TasksIdentifiers.invitedOrganizer)
            }
            ForEach(Array(preview.shown.enumerated()), id: \.offset) { index, attendee in
                AttendeeRow(attendee: attendee)
                    .accessibilityIdentifier(TasksIdentifiers.invitedAttendeePrefix + String(index))
            }
            if preview.hasMore {
                NavigationLink(value: ItemDetailsPage.invited) {
                    Text("details.invited.all", bundle: .module)
                }
                .accessibilityIdentifier(TasksIdentifiers.invitedAll)
            }
        } header: {
            Text(AttendanceFormatting.invitedTitle(count: attendance.attendees.count))
                .accessibilityIdentifier(TasksIdentifiers.invitedSection)
        }
    }

    /// The answer bar under the sheet, while the person may answer the meeting.
    @ViewBuilder var attendanceBar: some View {
        if let attendance = state.attendance, attendance.canRespond {
            AttendanceAnswerBar(attendance: attendance, send: viewModel.send)
        }
    }
}

// MARK: - Preview content
extension ItemDetailsState {

    /// A recurring meeting someone else organizes, with more attendees than the section lists.
    static var previewMeeting: ItemDetailsState {
        var state = previewEvent
        state.attendance = ItemAttendance(
            organizer: AttendanceOrganizer(name: "Daniel Novák", address: "daniel@example.test"),
            attendees: [
                AttendanceAttendee(name: "Me", address: "me@example.test", status: .accepted, isSelf: true),
                AttendanceAttendee(name: "Eva Malá", address: nil, status: .accepted),
                AttendanceAttendee(name: nil, address: "petr@example.test", status: .tentative),
                AttendanceAttendee(name: "Jana Veselá", address: nil, status: .declined),
                AttendanceAttendee(name: "Karel Zlatý", address: nil, status: .needsAction)
            ],
            canRespond: true,
            recurring: true,
            answer: .accept
        )
        return state
    }
}

// MARK: - Preview
#Preview("Meeting") {
    ItemDetailsScreen(
        viewModel: ItemDetailsViewModel(model: ScriptedItemDetailsScreenModel(state: .previewMeeting)),
        makeNote: ItemDetailsState.previewNote
    )
}
