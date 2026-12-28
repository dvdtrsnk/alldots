import CoreKit
import Foundation

/// Reads the days the shared layer names as `YYYY-MM-DD` and formats them for the person's locale. The days are
/// calendar days without a zone, so every calculation here runs in GMT and never shifts a day.
@MainActor
enum JournalDates {

    // MARK: - Properties
    private static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        calendar.locale = .current
        return calendar
    }()
    private static var formatters: [String: DateFormatter] = [:]
    /// Made once: a formatter is costly to make, and a month asks for a range for each of its weeks.
    private static let weekRangeFormatter: DateIntervalFormatter = {
        let formatter = DateIntervalFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = .current
        formatter.dateTemplate = "dM"
        return formatter
    }()

    // MARK: - Parsing
    static func date(_ day: String) -> Date? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    // MARK: - Titles
    /// The name of a period: `Pondělí 21. prosince 2026`, `Prosinec 2026`, `2026`.
    static func title(of selection: JournalSelection) -> String {
        switch selection.kind {
        case .day, .week: formatted(selection.start, template: "EEEEdMMMMy")
        case .month: formatted(selection.start, template: "LLLLy")
        case .quarter, .year: String(selection.start.prefix(4))
        }
    }

    /// The title of the page of a period, without the weekday, which the axis shows: `21. prosince 2026`.
    static func pageTitle(of selection: JournalSelection) -> String {
        selection.kind == .day ? formatted(selection.start, template: "dMMMMy") : title(of: selection)
    }

    /// The months a quarter spans: `Říjen – Prosinec`.
    static func quarterSpan(start: String) -> String {
        guard let first = date(start), let last = calendar.date(byAdding: .month, value: 2, to: first) else {
            return start
        }
        return "\(formatted(first, template: "LLLL")) – \(formatted(last, template: "LLLL"))"
    }

    /// The week's days: `12.–18. 10.`.
    static func weekRange(first: String, last: String) -> String {
        guard let start = date(first), let end = date(last) else { return "\(first) – \(last)" }
        return weekRangeFormatter.string(from: start, to: end)
    }

    // MARK: - Axis labels
    /// `Po`, from the ISO weekday (1 for Monday up to 7 for Sunday).
    static func weekdayShort(_ isoWeekday: Int) -> String {
        let symbols = calendar.shortStandaloneWeekdaySymbols
        return capitalized(symbols[isoWeekday % symbols.count])
    }

    /// `Říj`, from the month number 1 to 12.
    static func monthShort(_ month: Int) -> String {
        let symbols = calendar.shortStandaloneMonthSymbols
        return capitalized(symbols[(month - 1) % symbols.count])
    }

    // MARK: - Times
    /// `9:05`, or `9:05 AM` where the region writes 12 hours, for minutes since midnight; 24:00 reads as midnight.
    static func clock(minutes: Int) -> String {
        let time = minutes % 1_440
        let parts = DateComponents(year: 2001, month: 1, day: 1, hour: time / 60, minute: time % 60)
        return calendar.date(from: parts).map { formatted($0, template: "jmm") }
            ?? String(format: "%d:%02d", time / 60, time % 60)
    }

    // MARK: - Private
    private static func formatted(_ day: String, template: String) -> String {
        date(day).map { formatted($0, template: template) } ?? day
    }

    private static func formatted(_ date: Date, template: String) -> String {
        let formatter = formatters[template] ?? {
            let made = DateFormatter()
            made.calendar = calendar
            made.timeZone = calendar.timeZone
            made.locale = .current
            made.setLocalizedDateFormatFromTemplate(template)
            formatters[template] = made
            return made
        }()
        return capitalized(formatter.string(from: date))
    }

    private static func capitalized(_ text: String) -> String {
        text.prefix(1).localizedUppercase + text.dropFirst()
    }
}
