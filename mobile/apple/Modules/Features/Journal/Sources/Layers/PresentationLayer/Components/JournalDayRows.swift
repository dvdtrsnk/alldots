import CoreKit
import DesignSystem
import SwiftUI

/// An event of the selected day: a dot in its project's color, its title, the line under it (`JournalState.meta(of:)`)
/// and its start time.
struct JournalEventRow: View {

    // MARK: - Dependencies
    let event: JournalEvent
    let meta: String
    let onOpen: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: 14) {
                Circle().fill(color).frame(width: 12, height: 12)
                VStack(alignment: .leading, spacing: 2) {
                    Text(event.title).font(.body.weight(.semibold)).foregroundStyle(.primary)
                    Text(meta).font(.subheadline).foregroundStyle(Theme.Colors.secondaryText)
                }
                Spacer(minLength: Theme.Spacing.small)
                Text(time).font(.body).monospacedDigit().foregroundStyle(Theme.Colors.secondaryText)
            }
            .padding(.vertical, 2)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(JournalIdentifiers.eventPrefix + event.id)
    }

    private var color: Color {
        event.projectColor.flatMap(Color.init(hex:)) ?? Theme.Colors.accent
    }

    private var time: String {
        guard !event.allDay, let start = event.startMinutes else {
            return String(localized: "journal.event.allDay", bundle: .module)
        }
        return JournalDates.clock(minutes: start)
    }
}

/// A person's birthday on the selected day.
struct JournalBirthdayRow: View {

    // MARK: - Dependencies
    let birthday: JournalBirthday

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.small) {
            Image(systemName: "gift.fill").foregroundStyle(.green).frame(width: 10)
            VStack(alignment: .leading, spacing: 2) {
                Text(birthday.personName)
                Text("journal.birthday", bundle: .module).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
            }
            Spacer(minLength: 0)
        }
    }
}

// MARK: - Preview
#Preview("Rows") {
    VStack(alignment: .leading, spacing: 12) {
        JournalEventRow(
            event: JournalEvent(
                id: "e1", title: "Schůzka s klientem", startMinutes: 600, endMinutes: 690, place: "Kancelář, Karlín",
                projectColor: "#AF52DE", hasTranscript: true
            ),
            meta: "Kancelář, Karlín",
            onOpen: {}
        )
        JournalBirthdayRow(birthday: JournalBirthday(id: "b", personName: "Jana Kovářová"))
    }
    .padding()
}
