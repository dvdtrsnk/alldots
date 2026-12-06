import CoreKit
import DesignSystem
import SwiftUI

/// The history of a task, over its Podrobnosti rather than in place of them: when it was planned for, the days it was
/// not done, what changed, the events it was put into and how it ended. A quiet extra; the calendar is where the days
/// are seen.
struct ItemHistorySheet: View {

    // MARK: - Dependencies
    let entries: [ItemHistoryEntry]

    // MARK: - State
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Body
    var body: some View {
        NavigationStack {
            List {
                ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                    Label {
                        Text(HistoryWords.text(for: entry))
                    } icon: {
                        Image(systemName: HistoryWords.symbol(for: entry.kind))
                            .foregroundStyle(HistoryWords.tint(for: entry.kind))
                    }
                }
            }
            .groupedListStyle()
            .navigationTitle(Text("details.history.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button { dismiss() } label: { Image(systemName: "checkmark") }
                        .accessibilityLabel(Text("details.close", bundle: .module))
                        .accessibilityIdentifier(TasksIdentifiers.historyClose)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.historySheet)
        .presentationDetents([.medium, .large])
    }
}

/// The words and symbols of a history line.
enum HistoryWords {

    static func text(for entry: ItemHistoryEntry) -> String {
        let day = entry.day.map(dayText) ?? ""
        switch entry.kind {
        case .planned:
            return String(
                format: String(localized: "history.planned", bundle: .module),
                locale: .current,
                when(day, entry.time)
            )
        case .notDone:
            let last = entry.otherDay.map(dayText) ?? ""
            let key = entry.otherDay == entry.day ? "history.notDone.one" : "history.notDone.range"
            return String(
                format: String(localized: String.LocalizationValue(key), bundle: .module),
                locale: .current,
                day, last
            )
        case .dateChanged:
            let from = entry.otherDay.map(dayText) ?? ""
            return String(
                format: String(localized: "history.dateChanged", bundle: .module),
                locale: .current,
                from, day
            )
        case .timeChanged:
            return String(
                format: String(localized: "history.timeChanged", bundle: .module),
                locale: .current,
                day, timeText(entry.time)
            )
        case .reopened:
            return String(format: String(localized: "history.reopened", bundle: .module), locale: .current, day)
        case .hosted:
            return String(
                format: String(localized: "history.hosted", bundle: .module),
                locale: .current,
                entry.eventName ?? "", day
            )
        case .unhosted:
            return String(
                format: String(localized: "history.unhosted", bundle: .module),
                locale: .current,
                entry.eventName ?? ""
            )
        case .done:
            return String(format: String(localized: "history.done", bundle: .module), locale: .current, day)
        case .wontDo:
            return String(format: String(localized: "history.wontDo", bundle: .module), locale: .current, day)
        }
    }

    static func symbol(for kind: ItemHistoryKind) -> String {
        switch kind {
        case .planned: "calendar"
        case .notDone: "exclamationmark.circle"
        case .dateChanged, .timeChanged: "arrow.triangle.2.circlepath"
        case .reopened: "arrow.uturn.backward.circle"
        case .hosted, .unhosted: "calendar.badge.clock"
        case .done: "checkmark.circle"
        case .wontDo: "xmark.circle"
        }
    }

    static func tint(for kind: ItemHistoryKind) -> Color {
        switch kind {
        case .notDone: .orange
        case .done: Theme.Colors.accent
        case .planned, .dateChanged, .timeChanged, .reopened, .hosted, .unhosted, .wontDo: Theme.Colors.secondaryText
        }
    }

    private static func when(_ day: String, _ time: String?) -> String {
        time == nil ? day : "\(day) \(timeText(time))"
    }

    private static func timeText(_ time: String?) -> String {
        guard let time else { return String(localized: "history.allDay", bundle: .module) }
        return time.replacingOccurrences(of: "-", with: "\u{2013}")
    }

    /// `yyyy-MM-dd` as the person reads a day: `30. 11.`.
    static func dayText(_ iso: String) -> String {
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return iso }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .gmt
        guard let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else {
            return iso
        }
        let formatter = DateFormatter()
        formatter.timeZone = calendar.timeZone
        formatter.setLocalizedDateFormatFromTemplate("EEEdM")
        return formatter.string(from: date)
    }
}
