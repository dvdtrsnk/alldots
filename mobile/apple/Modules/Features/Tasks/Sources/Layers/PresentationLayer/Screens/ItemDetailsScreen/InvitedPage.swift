import CoreKit
import DesignSystem
import SwiftUI

/// Everyone a meeting invites, the organizer first: the page behind the Invited section's "Show all" row. An attendee
/// opens their person and can be swiped away as in the section.
struct InvitedPage: View {

    // MARK: - Dependencies
    /// `nil` once a read no longer finds attendees; the page is then empty.
    let attendance: ItemAttendance?
    let opensPeople: Bool
    let send: (ItemDetailsAction) -> Void

    // MARK: - State
    @State private var pending: InviteeChange?

    // MARK: - Body
    var body: some View {
        List {
            if let organizer = attendance?.organizer {
                AttendeeRow(organizer: organizer)
            }
            if let attendance {
                ForEach(Array(attendance.attendees.enumerated()), id: \.offset) { index, attendee in
                    InvitedAttendeeRow(
                        attendee: attendee,
                        attendance: attendance,
                        opensPeople: opensPeople,
                        send: send,
                        change: { request($0, in: attendance) }
                    )
                    .accessibilityIdentifier(TasksIdentifiers.invitedAttendeePrefix + String(index))
                }
            }
        }
        .navigationTitle(AttendanceFormatting.invitedTitle(count: attendance?.attendees.count ?? 0))
        .inlineNavigationTitle()
        .inviteeChangeScope($pending, send: send)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.invitedPage)
    }
}

// MARK: - Private
private extension InvitedPage {

    func request(_ change: InviteeChange, in attendance: ItemAttendance) {
        if let action = change.immediateAction(in: attendance) {
            send(action)
        } else {
            pending = change
        }
    }
}

// MARK: - Preview
#Preview {
    NavigationStack {
        InvitedPage(attendance: ItemDetailsState.previewMeeting.attendance, opensPeople: true) { _ in }
    }
}
