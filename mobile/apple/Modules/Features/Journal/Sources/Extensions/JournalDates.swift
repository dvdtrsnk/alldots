import CoreKit
import Foundation

/// Reads and writes the days the shared layer names as `YYYY-MM-DD` and formats them for the person's locale. The
/// days are calendar days without a zone, so every calculation here runs in UTC and never shifts a day.
@MainActor
enum JournalDates {

    // MARK: - Properties
    private static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .gmt
        calendar.locale = .current
        return calendar
    }()
    private static var formatters: [String: DateFormatter] = [:]
    /// Made once: a formatter is costly to make, and the cards of a month ask for a range each.
    private static let weekRangeFormatter: DateIntervalFormatter = {
        let formatter = DateIntervalFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = .current
        formatter.dateTemplate = "dM"
        return formatter
    }()

    // MARK: - Parsing
    /// The device's current day. The server answers with its own today, which the diary adopts once it is loaded.
    static func deviceToday(now: Date = Date()) -> String {
        IsoDay.string(from: now)
    }

    static func date(_ key: String) -> Date? {
        let parts = key.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    // MARK: - Titles
    /// `pátek 16. října 2026`, capitalized.
    static func dayTitle(_ key: String) -> String {
        format(key, template: "EEEEdMMMMy")
    }

    /// `Říjen 2026`.
    static func monthTitle(_ key: String) -> String {
        format(key, template: "LLLLy")
    }

    /// The calendar year of a day.
    static func year(_ key: String) -> Int {
        date(key).map { calendar.component(.year, from: $0) } ?? 0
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

    /// `9:05`, or `9:05 AM` where the region writes 12 hours, for minutes since midnight; 24:00 reads as midnight.
    static func clock(minutes: Int) -> String {
        let time = minutes % 1_440
        let parts = DateComponents(year: 2001, month: 1, day: 1, hour: time / 60, minute: time % 60)
        return calendar.date(from: parts).map { formatted($0, template: "jmm") }
            ?? String(format: "%d:%02d", time / 60, time % 60)
    }

    // MARK: - Private
    private static func format(_ key: String, template: String) -> String {
        guard let date = date(key) else { return key }
        return formatted(date, template: template)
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
