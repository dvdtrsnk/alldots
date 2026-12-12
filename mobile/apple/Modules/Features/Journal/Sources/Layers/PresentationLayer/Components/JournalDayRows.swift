import CoreKit
import DesignSystem
import SwiftUI

/// An event of the selected day: a dot in its project's color, its title, its place and its start time. The mark that
/// its transcript is ready shows only while the Transcripts app module is switched on.
struct JournalEventRow: View {

    // MARK: - Dependencies
    let event: JournalEvent
    let transcriptsEnabled: Bool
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

    private var meta: String {
        Self.meta(of: event, transcriptsEnabled: transcriptsEnabled)
    }

    /// The place, or what the row is when it has none, then whether the transcript is ready.
    static func meta(of event: JournalEvent, transcriptsEnabled: Bool) -> String {
        let first = event.place ?? String(localized: "journal.event.default", bundle: .module)
        guard transcriptsEnabled, event.hasTranscript else { return first }
        return "\(first) · \(String(localized: "journal.event.transcriptReady", bundle: .module))"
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
            transcriptsEnabled: true,
            onOpen: {}
        )
        JournalBirthdayRow(birthday: JournalBirthday(id: "b", personName: "Jana Kovářová"))
    }
    .padding()
}
