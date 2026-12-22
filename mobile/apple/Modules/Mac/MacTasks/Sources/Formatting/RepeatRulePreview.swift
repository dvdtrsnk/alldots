import CoreKit
import Foundation

/// The first days a composed rule gives from a task's day, for the custom repeat editor to show before it is saved.
/// Mirrors the server's date maths (`backend/packages/data/src/tasks/nextDueDate.ts`) closely enough for a preview;
/// the server stays the one that decides. A rule counted after completion is shown as if each one is done on its day.
enum RepeatRulePreview {

    private static let walkLimit = 4 * 366

    static func days(_ rule: RepeatRule, from start: String, limit: Int = 5) -> [String] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .current
        guard let anchor = WorkFormatting.date(start, calendar: calendar) else { return [] }
        let until = rule.until.flatMap { WorkFormatting.date($0, calendar: calendar) }
        let maxCount = rule.count ?? Int.max
        var found: [Date] = []
        if rule.frequency == .dates {
            return rule.dates.sorted().filter { $0 >= start }.prefix(limit).map { $0 }
        }
        if rule.afterCompletion {
            // Like the server, a series skipping weekends starts on the Monday after a weekend day.
            var day = rule.skipWeekends && isWeekend(anchor, calendar) ? nextMonday(anchor, calendar) : anchor
            while found.count < min(limit, maxCount) {
                if let until, day > until { break }
                found.append(day)
                day = calendar.date(byAdding: step(rule), value: rule.interval, to: day) ?? day
                if rule.skipWeekends, isWeekend(day, calendar) { day = nextMonday(day, calendar) }
            }
            return found.map { format($0, calendar) }
        }
        var offset = 0
        while found.count < min(limit, maxCount), offset <= walkLimit {
            defer { offset += 1 }
            guard let day = calendar.date(byAdding: .day, value: offset, to: anchor) else { break }
            if let until, day > until { break }
            // Like the server, a series starts on the rule's first own day on or after the task's day.
            if matches(rule, day: day, anchor: anchor, calendar: calendar) { found.append(day) }
        }
        return found.map { format($0, calendar) }
    }

    // MARK: - Private
    private static func step(_ rule: RepeatRule) -> Calendar.Component {
        switch rule.frequency {
        case .daily, .dates: .day
        case .weekly: .weekOfYear
        case .monthly: .month
        case .yearly: .year
        }
    }

    private static func matches(_ rule: RepeatRule, day: Date, anchor: Date, calendar: Calendar) -> Bool {
        if rule.skipWeekends, isWeekend(day, calendar) { return false }
        let parts = calendar.dateComponents([.year, .month, .day], from: day)
        let year = parts.year ?? 0, month = parts.month ?? 0, dayOfMonth = parts.day ?? 0
        let start = calendar.dateComponents([.year, .month], from: anchor)
        let monthSteps = (year - (start.year ?? 0)) * 12 + month - (start.month ?? 0)
        switch rule.frequency {
        case .daily:
            let days = calendar.dateComponents([.day], from: anchor, to: day).day ?? 0
            return days % rule.interval == 0
        case .weekly:
            let days = calendar.dateComponents([.day], from: monday(anchor, calendar), to: monday(day, calendar)).day
            let weeks = (days ?? 0) / 7
            return weeks % rule.interval == 0 && rule.weekdays.contains(isoWeekday(day, calendar))
        case .monthly:
            guard monthSteps % rule.interval == 0 else { return false }
            return matchesMonth(rule, day: day, dayOfMonth: dayOfMonth, calendar: calendar)
        case .yearly:
            guard (year - (start.year ?? 0)) % rule.interval == 0, month == rule.month else { return false }
            if rule.ordinal != nil { return isNthWeekday(rule, day: day, calendar: calendar) }
            return dayOfMonth == rule.day
        case .dates:
            return false
        }
    }

    private static func matchesMonth(_ rule: RepeatRule, day: Date, dayOfMonth: Int, calendar: Calendar) -> Bool {
        let length = calendar.range(of: .day, in: .month, for: day)?.count ?? 31
        switch rule.monthPattern {
        case .days:
            return rule.monthDays.contains { $0 == -1 ? dayOfMonth == length : $0 == dayOfMonth }
        case .weekday:
            return isNthWeekday(rule, day: day, calendar: calendar)
        case .workday:
            if isWeekend(day, calendar) { return false }
            // The first (last) workday has no other weekday before (after) it in its month.
            let others = rule.ordinal == -1 ? Array(stride(from: dayOfMonth + 1, through: length, by: 1))
                : Array(stride(from: 1, to: dayOfMonth, by: 1))
            return !others.contains { other in
                guard let date = calendar.date(byAdding: .day, value: other - dayOfMonth, to: day) else { return false }
                return !isWeekend(date, calendar)
            }
        }
    }

    private static func isNthWeekday(_ rule: RepeatRule, day: Date, calendar: Calendar) -> Bool {
        guard isoWeekday(day, calendar) == (rule.weekday ?? 1) else { return false }
        let dayOfMonth = calendar.component(.day, from: day)
        let length = calendar.range(of: .day, in: .month, for: day)?.count ?? 31
        let ordinal = rule.ordinal ?? 1
        return ordinal == -1 ? dayOfMonth + 7 > length : (dayOfMonth - 1) / 7 + 1 == ordinal
    }

    private static func isoWeekday(_ day: Date, _ calendar: Calendar) -> Int {
        (calendar.component(.weekday, from: day) + 5) % 7 + 1
    }

    private static func isWeekend(_ day: Date, _ calendar: Calendar) -> Bool { isoWeekday(day, calendar) >= 6 }

    private static func nextMonday(_ day: Date, _ calendar: Calendar) -> Date {
        calendar.date(byAdding: .day, value: 8 - isoWeekday(day, calendar), to: day) ?? day
    }

    private static func monday(_ day: Date, _ calendar: Calendar) -> Date {
        calendar.date(byAdding: .day, value: 1 - isoWeekday(day, calendar), to: day) ?? day
    }

    private static func format(_ day: Date, _ calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: day)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}
