import CoreKit
import DesignSystem
import SwiftUI

/// Everyone a meeting invites, the organizer first: the page behind the Invited section's "Show all" row.
struct InvitedPage: View {

    // MARK: - Dependencies
    /// `nil` once a read no longer finds attendees; the page is then empty.
    let attendance: ItemAttendance?

    // MARK: - Body
    var body: some View {
        List {
            if let organizer = attendance?.organizer {
                AttendeeRow(organizer: organizer)
            }
            ForEach(Array(attendees.enumerated()), id: \.offset) { index, attendee in
                AttendeeRow(attendee: attendee)
                    .accessibilityIdentifier(TasksIdentifiers.invitedAttendeePrefix + String(index))
            }
        }
        .navigationTitle(AttendanceFormatting.invitedTitle(count: attendees.count))
        .inlineNavigationTitle()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.invitedPage)
    }
}

// MARK: - Private
private extension InvitedPage {

    var attendees: [AttendanceAttendee] { attendance?.attendees ?? [] }
}

// MARK: - Preview
#Preview {
    NavigationStack {
        InvitedPage(attendance: ItemDetailsState.previewMeeting.attendance)
    }
}
