import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Attendance
extension ItemDetailsScreen {

    /// Sends what a row of an invited person asks for; opening their person closes the sheet, so that asks first.
    func sendFromInvited(_ action: ItemDetailsAction) {
        guard case .openPerson = action else { return viewModel.send(action) }
        askingBeforeClosing { [viewModel] in viewModel.send(action) }
    }

    /// `Invited (N)`: the organizer and the first attendees with their answers, a row to all of them when there are
    /// more, and Add Invitees when the person may invite, also before anyone is invited.
    func invitedSection(_ attendance: ItemAttendance) -> some View {
        let preview = AttendanceFormatting.preview(attendance.attendees)
        return Section {
            if let organizer = attendance.organizer {
                AttendeeRow(organizer: organizer)
                    .accessibilityIdentifier(TasksIdentifiers.invitedOrganizer)
            }
            ForEach(Array(preview.shown.enumerated()), id: \.offset) { index, attendee in
                InvitedAttendeeRow(
                    attendee: attendee,
                    opensPeople: viewModel.opensPeople,
                    send: sendFromInvited,
                    change: { requestChange($0, in: attendance) }
                )
                .accessibilityIdentifier(TasksIdentifiers.invitedAttendeePrefix + String(index))
            }
            if preview.hasMore {
                NavigationLink(value: ItemDetailsPage.invited) {
                    Text("details.invited.all", bundle: .module)
                }
                .accessibilityIdentifier(TasksIdentifiers.invitedAll)
            }
            if attendance.canInvite {
                Button { showingInvitees = true } label: {
                    Label {
                        Text("details.invitees.add", bundle: .module)
                    } icon: {
                        Image(systemName: "person.badge.plus")
                    }
                }
                .listRowButton()
                .accessibilityIdentifier(TasksIdentifiers.invitedAdd)
            }
        } header: {
            Text(AttendanceFormatting.invitedTitle(count: attendance.attendees.count))
                .accessibilityIdentifier(TasksIdentifiers.invitedSection)
        }
    }

    /// The picker of whom to invite, as a sheet over the Podrobnosti; what it confirms is asked for once it closed.
    func inviteePicker(invitesByMail: Bool) -> some View {
        InviteePickerScreen(
            viewModel: InviteePickerViewModel(model: makeInvitees(invitesByMail)) { invitees, mailboxId in
                confirmedInvite = .invite(invitees, mailboxId: mailboxId)
                showingInvitees = false
            },
            message: InviteeFormatting.message(for: state)
        )
    }

    /// Sends `change` at once, or asks first whether it is for this event only or for all events.
    func requestChange(_ change: InviteeChange, in attendance: ItemAttendance) {
        if let action = change.immediateAction(in: attendance) {
            viewModel.send(action)
        } else {
            pendingChange = change
        }
    }

    /// After the picker closed: the invitees it confirmed, asked for now that no sheet covers the dialog.
    func inviteePickerClosed() {
        guard let change = confirmedInvite, let attendance = state.attendance else { return }
        confirmedInvite = nil
        requestChange(change, in: attendance)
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
            answer: .accept,
            canInvite: true,
            canRemove: true,
            changeAsksOccurrence: true
        )
        return state
    }
}

// MARK: - Preview
#Preview("Meeting") {
    ItemDetailsScreen(
        viewModel: ItemDetailsViewModel(model: ScriptedItemDetailsScreenModel(state: .previewMeeting)),
        makeNote: ItemDetailsState.previewNote,
        makeInvitees: ItemDetailsState.previewInvitees,
        makeMembers: ItemDetailsState.previewMembers
    )
}
