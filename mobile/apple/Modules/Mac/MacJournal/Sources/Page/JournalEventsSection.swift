import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The birthdays and the events of a day.
struct JournalEventsSection: View {

    // MARK: - Dependencies
    let content: JournalPeriodContent
    /// Whether the Transcripts app module is switched on, which the mark of a ready transcript belongs to.
    let transcriptsEnabled: Bool
    @Binding var isOpen: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            JournalFoldHeader(
                title: Text("journal.events", bundle: .module),
                count: content.events.count,
                isOpen: isOpen,
                identifier: MacJournalIdentifiers.eventsToggle
            ) { isOpen.toggle() }
            if isOpen {
                rows
                    .padding(.horizontal, -MacMetrics.Spacing.small)
                    .padding(.bottom, MacMetrics.Spacing.medium)
                    .transition(.opacity)
            }
        }
    }

    @ViewBuilder private var rows: some View {
        VStack(alignment: .leading, spacing: 0) {
            if content.events.isEmpty && content.birthdays.isEmpty {
                JournalEmptyRow(text: Text("journal.events.none", bundle: .module))
            }
            ForEach(content.birthdays) { JournalBirthdayRow(birthday: $0) }
            ForEach(content.events) { event in
                JournalEventRow(event: event, day: content.shown.start, showsTranscript: transcriptsEnabled)
            }
        }
    }
}

/// What a section says when it has no rows.
struct JournalEmptyRow: View {

    let text: Text

    var body: some View {
        text
            .font(MacTypography.body)
            .foregroundStyle(.secondary)
            .padding(.horizontal, MacMetrics.Spacing.small)
            .frame(minHeight: MacMetrics.rowHeight)
    }
}

extension JournalEvent {

    /// The event's page, in the tenant it lies in.
    var destination: MacDestination { .item(kind: .event, id: id, spaceId: spaceId) }
}

/// An event of the day: a dot in its project's color, its title, its place (or what the row is) and whether its
/// transcript is ready, and its times.
struct JournalEventRow: View {

    // MARK: - Dependencies
    let event: JournalEvent
    let day: String
    let showsTranscript: Bool
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        Button { navigator.follow(destination) } label: {
            HStack(spacing: 10) {
                Circle()
                    .fill(Color(macHex: event.projectColor) ?? Theme.Colors.appAccent)
                    .frame(width: 9, height: 9)
                    .frame(width: JournalRowMetrics.symbolWidth)
                Text(verbatim: event.title)
                    .font(MacTypography.bodyStrong)
                    .lineLimit(1)
                    .layoutPriority(1)
                Text(verbatim: meta).font(MacTypography.body).foregroundStyle(.secondary).lineLimit(1)
                Spacer(minLength: MacMetrics.Spacing.medium)
                Text(verbatim: time)
                    .font(MacTypography.body)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .fixedSize()
            }
            .padding(.horizontal, MacMetrics.Spacing.small)
            .frame(minHeight: MacMetrics.tallRowHeight)
            .macRow()
        }
        .buttonStyle(.plain)
        .help(Text(verbatim: "\(event.title)\n\(meta)"))
        .contextMenu { menu }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(MacJournalIdentifiers.eventPrefix + event.id)
    }
}

// MARK: - Subviews
private extension JournalEventRow {

    var destination: MacDestination { event.destination }

    @ViewBuilder var menu: some View {
        Button { navigator.open(destination, .peek) } label: { Text("journal.event.open", bundle: .module) }
        Button { navigator.open(destination, .newTab) } label: { Text("journal.openInNewTab", bundle: .module) }
        Divider()
        Button { navigator.open(.calendar(MacCalendarPlace(day: day, mode: .day, selectedItemId: event.id))) } label: {
            Text("journal.showInCalendar", bundle: .module)
        }
    }

    var meta: String {
        let place = event.place ?? String(localized: "journal.event.default", bundle: .module)
        guard showsTranscript, event.hasTranscript else { return place }
        return "\(place) · \(String(localized: "journal.event.transcriptReady", bundle: .module))"
    }

    var time: String {
        guard !event.allDay, let start = event.startMinutes else {
            return String(localized: "journal.event.allDay", bundle: .module)
        }
        guard let end = event.endMinutes, end != start else { return JournalDates.clock(minutes: start) }
        return "\(JournalDates.clock(minutes: start)) – \(JournalDates.clock(minutes: end))"
    }
}

/// A person's birthday on the day.
struct JournalBirthdayRow: View {

    // MARK: - Dependencies
    let birthday: JournalBirthday

    // MARK: - Body
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "gift.fill")
                .font(.system(size: 12))
                .foregroundStyle(.green)
                .frame(width: JournalRowMetrics.symbolWidth)
            Text(verbatim: birthday.personName).font(MacTypography.bodyStrong).lineLimit(1)
            Text("journal.birthday", bundle: .module).font(MacTypography.body).foregroundStyle(.secondary)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, MacMetrics.Spacing.small)
        .frame(minHeight: MacMetrics.tallRowHeight)
        .help(birthday.personName)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(MacJournalIdentifiers.birthdayPrefix + birthday.id)
    }
}

/// The measures the rows of a day share, so that their texts line up.
enum JournalRowMetrics {

    /// The column of an event's dot and a birthday's gift.
    static let symbolWidth: CGFloat = 14
}
