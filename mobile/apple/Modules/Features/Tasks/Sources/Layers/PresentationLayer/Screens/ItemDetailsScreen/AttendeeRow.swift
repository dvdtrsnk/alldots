import CoreKit
import DesignSystem
import SwiftUI

/// One person of a meeting: a round avatar with their initials, their name and, for the organizer, the word
/// Organizer. An attendee's answer is a small symbol on the avatar: a green check, a red cross, an orange question
/// mark, or a grey empty circle for no answer.
struct AttendeeRow: View {

    // MARK: - Dependencies
    let name: String?
    let address: String?
    /// `nil` for the organizer, whose answer the meeting does not ask.
    let status: AttendeeStatus?

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.small) {
            avatar
            VStack(alignment: .leading, spacing: 2) {
                Text(AttendanceFormatting.displayName(name: name, address: address))
                    .lineLimit(1)
                if status == nil {
                    Text("details.organizer", bundle: .module)
                        .font(.footnote)
                        .foregroundStyle(Theme.Colors.secondaryText)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(status.map(AttendanceFormatting.statusLabel) ?? "")
    }
}

// MARK: - Init
extension AttendeeRow {

    init(organizer: AttendanceOrganizer) {
        self.init(name: organizer.name, address: organizer.address, status: nil)
    }

    init(attendee: AttendanceAttendee) {
        self.init(name: attendee.name, address: attendee.address, status: attendee.status)
    }
}

// MARK: - Subviews
private extension AttendeeRow {

    var avatar: some View {
        Text(AttendanceFormatting.initials(name: name, address: address))
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.white)
            .frame(width: 34, height: 34)
            .background(Color.gray, in: Circle())
            .overlay(alignment: .bottomTrailing) {
                if let status {
                    Image(systemName: AttendanceFormatting.symbol(status))
                        .font(.caption.weight(.bold))
                        .foregroundStyle(AttendanceFormatting.tint(status))
                        .background(Theme.Colors.card, in: Circle())
                        .offset(x: 3, y: 3)
                        .accessibilityHidden(true)
                }
            }
            .accessibilityHidden(true)
    }
}

// MARK: - Preview
#Preview {
    List {
        AttendeeRow(organizer: AttendanceOrganizer(name: "Daniel Novák", address: "daniel@example.test"))
        AttendeeRow(attendee: AttendanceAttendee(name: "Eva Malá", address: nil, status: .accepted))
        AttendeeRow(attendee: AttendanceAttendee(name: nil, address: "petr@example.test", status: .tentative))
        AttendeeRow(attendee: AttendanceAttendee(name: "Jana", address: nil, status: .declined))
        AttendeeRow(attendee: AttendanceAttendee(name: "Karel", address: nil, status: .needsAction))
    }
}
