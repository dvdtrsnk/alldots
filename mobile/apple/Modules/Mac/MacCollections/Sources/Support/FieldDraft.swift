import CoreKit
import Foundation

/// The text a value is edited as, and the edit that saves it. A text that means no value of its kind saves nothing.
enum FieldDraft {

    /// The text editing starts from.
    static func text(of content: FieldContent, format: FieldFormat) -> String {
        switch content {
        case .text(let text), .link(let text): text
        case .number(let number): format.draft(for: number)
        case .clock(let time): format.time(time)
        case .day(let iso): format.dayDraft(iso)
        case .empty, .flag, .choices, .targets, .blob: ""
        }
    }

    /// The edit that saves `draft` as the value of the property; nil when it is the stored value already or means
    /// none. An empty draft clears the value.
    static func edit(
        saving draft: String,
        propertyKey: String,
        kind: FieldKind,
        content: FieldContent,
        format: FieldFormat
    ) -> ItemAction.Edit? {
        guard draft != text(of: content, format: format) else { return nil }
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        switch kind {
        case .number:
            if trimmed.isEmpty { return .setNumber(propertyKey: propertyKey, number: nil) }
            return number(trimmed).map { .setNumber(propertyKey: propertyKey, number: $0) }
        case .time:
            if trimmed.isEmpty { return .setText(propertyKey: propertyKey, text: "") }
            return time(trimmed).map { .setText(propertyKey: propertyKey, text: $0) }
        case .url:
            return .setText(propertyKey: propertyKey, text: link(trimmed))
        case .text, .longText, .select, .multiSelect, .date, .checkbox, .relation, .file:
            return .setText(propertyKey: propertyKey, text: draft)
        }
    }

    /// A number typed with a decimal point or a comma, with or without spaces between the thousands.
    static func number(_ text: String) -> Double? {
        let digits = text.filter { !$0.isWhitespace }.replacingOccurrences(of: ",", with: ".")
        return Double(digits).flatMap { $0.isFinite ? $0 : nil }
    }

    /// `HH:mm` of a time typed as "9", "930", "9:30", "9.30" or "9:30 PM"; nil for anything else.
    static func time(_ text: String) -> String? {
        let lowered = text.lowercased()
        let isAfternoon = lowered.contains("pm")
        let isMorning = lowered.contains("am")
        let digits = lowered.split { !$0.isNumber }.map(String.init)
        guard let first = digits.first, digits.count <= 3 else { return nil }
        var hour: Int?
        var minute: Int? = 0
        if digits.count == 1, first.count > 2 {
            hour = Int(first.dropLast(2))
            minute = Int(first.suffix(2))
        } else {
            hour = Int(first)
            if digits.count > 1 { minute = Int(digits[1]) }
        }
        guard var hour, let minute, (0..<60).contains(minute) else { return nil }
        if isAfternoon, hour < 12 { hour += 12 }
        if isMorning, hour == 12 { hour = 0 }
        guard (0..<24).contains(hour) else { return nil }
        return String(format: "%02d:%02d", hour, minute)
    }

    /// A typed address with the scheme it needs to open.
    static func link(_ text: String) -> String {
        guard !text.isEmpty, !text.contains("://"), !text.hasPrefix("mailto:") else { return text }
        return "https://" + text
    }

    /// The day a person typed, as `YYYY-MM-DD`: "24. 12.", "24.12.2026", "2026-12-24" or what the locale's own order
    /// writes. A day without a year is the one nearest to today.
    static func day(_ text: String, calendar: Calendar = .current, locale: Locale = .current, now: Date = Date())
        -> String? {
        let parts = text.split { !$0.isNumber }.compactMap { Int($0) }
        let year = calendar.component(.year, from: now)
        var components = DateComponents(year: year, hour: 12)
        switch parts.count {
        case 3 where parts[0] > 31:
            (components.year, components.month, components.day) = (parts[0], parts[1], parts[2])
        case 2, 3:
            let isMonthFirst = DateFormatter.dateFormat(fromTemplate: "dM", options: 0, locale: locale)?
                .hasPrefix("M") ?? false
            components.day = isMonthFirst ? parts[1] : parts[0]
            components.month = isMonthFirst ? parts[0] : parts[1]
            if parts.count == 3 { components.year = parts[2] < 100 ? 2000 + parts[2] : parts[2] }
        default: return nil
        }
        if parts.count == 2 {
            components.year = nearestYear(of: components, around: year, calendar: calendar, now: now)
        }
        guard let date = calendar.date(from: components), components.isValidDate(in: calendar) else { return nil }
        return FieldFormat(calendar: calendar, locale: locale, now: now).iso(from: date)
    }

    private static func nearestYear(of day: DateComponents, around year: Int, calendar: Calendar, now: Date) -> Int {
        [year, year + 1, year - 1].min { first, second in
            distance(of: day, in: first, calendar: calendar, now: now)
                < distance(of: day, in: second, calendar: calendar, now: now)
        } ?? year
    }

    private static func distance(of day: DateComponents, in year: Int, calendar: Calendar, now: Date) -> TimeInterval {
        var components = day
        components.year = year
        // 29 February is no day of most years, which are then no candidates.
        guard components.isValidDate(in: calendar), let date = calendar.date(from: components) else { return .infinity }
        return abs(date.timeIntervalSince(now))
    }
}
