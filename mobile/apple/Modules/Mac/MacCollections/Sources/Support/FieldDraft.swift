import CoreKit
import Foundation

/// The text a value is edited as, and the edit that saves it. The shared layer reads the text by the kind of the
/// property; only a day is read here, because its order is the locale's.
enum FieldDraft {

    /// The text editing starts from.
    static func text(of content: FieldContent, format: FieldFormat) -> String {
        switch content {
        case .text(let text), .link(let text): text
        case .number(let number): format.draft(for: number)
        case .clock(let time): format.time(time)
        case .day(let iso): format.dayDraft(iso)
        case .empty, .flag, .choices, .targets, .members, .blob: ""
        }
    }

    /// The edit that saves `draft` as the value of the property; nil when it is the stored value already. It names
    /// `original`, the text the typing began over, when the stored value is another by now.
    static func edit(
        saving draft: String,
        over original: String? = nil,
        propertyKey: String,
        content: FieldContent,
        format: FieldFormat
    ) -> ItemAction.Edit? {
        let stored = text(of: content, format: format)
        guard draft != stored else { return nil }
        return .setText(propertyKey: propertyKey, text: draft, shown: original == stored ? nil : original)
    }

    /// The edit that sets `day`, nil for none. It names `shown`, the day the person replaces, when the value is another
    /// by now.
    static func edit(
        picking day: String?,
        over shown: String?,
        propertyKey: String,
        content: FieldContent
    ) -> ItemAction.Edit {
        let stored: String? = if case .day(let iso) = content { iso } else { nil }
        return .setText(propertyKey: propertyKey, text: day ?? "", shown: shown == stored ? nil : shown ?? "")
    }

    /// The day a person typed, as `YYYY-MM-DD`: "24. 12.", "24.12.2026", "2026-12-24" or what the locale's own order
    /// writes. A day without a year is the one nearest to today.
    static func day(
        _ text: String,
        calendar: Calendar = IsoDay.calendar,
        locale: Locale = .current,
        now: Date = Date()
    ) -> String? {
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
