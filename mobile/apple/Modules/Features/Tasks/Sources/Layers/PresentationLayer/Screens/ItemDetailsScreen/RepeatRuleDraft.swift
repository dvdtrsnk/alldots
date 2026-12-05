import CoreKit
import Foundation

/// The pure parts of the custom repeat editor: the rule it starts from, and the rule it saves.
enum RepeatRuleDraft {

    /// How a series ends: never, on a date, or after a number of times.
    enum Ending: Hashable { case never, onDate, afterCount }

    /// `draft` without the fields its frequency and pattern do not use, with the end `ending` picks, as it is saved.
    static func normalized(_ draft: RepeatRule, ending: Ending, pickedDates: Set<DateComponents>, start: String)
        -> RepeatRule {
        var rule = RepeatRule(
            frequency: draft.frequency,
            interval: draft.interval,
            afterCompletion: draft.afterCompletion
        )
        if draft.frequency == .dates {
            rule.afterCompletion = false
            rule.interval = 1
            rule.dates = pickedDates.compactMap(day).sorted()
            return rule
        }
        if !draft.afterCompletion {
            switch draft.frequency {
            case .weekly: rule.weekdays = draft.weekdays.sorted()
            case .monthly:
                rule.monthPattern = draft.monthPattern
                switch draft.monthPattern {
                case .days: rule.monthDays = draft.monthDays
                case .weekday:
                    rule.ordinal = draft.ordinal ?? 1
                    rule.weekday = draft.weekday ?? 1
                case .workday: rule.ordinal = draft.ordinal == -1 ? -1 : 1
                }
            case .yearly:
                rule.month = draft.month ?? 1
                if let ordinal = draft.ordinal {
                    rule.ordinal = ordinal
                    rule.weekday = draft.weekday ?? 1
                } else {
                    rule.day = min(draft.day ?? 1, daysInMonth(draft.month ?? 1))
                }
            case .daily, .dates: break
            }
        }
        if allowsSkippingWeekends(draft) { rule.skipWeekends = draft.skipWeekends }
        switch ending {
        case .never: break
        case .onDate: rule.until = draft.until ?? start
        case .afterCount: rule.count = draft.count ?? 1
        }
        return rule
    }

    static func allowsSkippingWeekends(_ draft: RepeatRule) -> Bool {
        draft.frequency == .daily
            || (!draft.afterCompletion && draft.frequency == .monthly && draft.monthPattern == .days)
    }

    static func daysInMonth(_ month: Int) -> Int {
        [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][(month - 1 + 12) % 12]
    }

    /// The task's own rule when it was composed; otherwise a rule that starts like its preset, from its day.
    static func initialRule(_ state: ItemDetailsState) -> RepeatRule {
        if state.repeats == .custom, let rule = state.repeatRule { return rule }
        let calendar = Calendar.current
        let date = state.date.flatMap { WorkFormatting.date($0, calendar: calendar) } ?? Date()
        let parts = calendar.dateComponents([.month, .day, .weekday], from: date)
        let isoWeekday = ((parts.weekday ?? 2) + 5) % 7 + 1
        let day = parts.day ?? 1
        var rule = RepeatRule(
            frequency: .weekly,
            weekdays: [isoWeekday],
            monthDays: [day],
            weekday: isoWeekday,
            month: parts.month ?? 1,
            day: day
        )
        switch state.repeats {
        case .daily: rule.frequency = .daily
        case .weekdays: rule.weekdays = [1, 2, 3, 4, 5]
        case .monthly: rule.frequency = .monthly
        case .yearly: rule.frequency = .yearly
        case .never, .weekly, .custom: break
        }
        return rule
    }

    static func isoWeekdays() -> [Int] {
        // The locale's first weekday leads (Sunday in the US), as the calendar shows the week.
        let first = (Calendar.current.firstWeekday + 5) % 7 + 1
        return (0..<7).map { (first - 1 + $0) % 7 + 1 }
    }

    static func frequencyTitle(_ frequency: RepeatRule.Frequency) -> String {
        switch frequency {
        case .daily: String(localized: "repeat.editor.frequency.daily", bundle: .module)
        case .weekly: String(localized: "repeat.editor.frequency.weekly", bundle: .module)
        case .monthly: String(localized: "repeat.editor.frequency.monthly", bundle: .module)
        case .yearly: String(localized: "repeat.editor.frequency.yearly", bundle: .module)
        case .dates: String(localized: "repeat.editor.frequency.dates", bundle: .module)
        }
    }

    static func components(_ day: String) -> DateComponents? {
        let numbers = day.split(separator: "-").compactMap { Int($0) }
        guard numbers.count == 3 else { return nil }
        return DateComponents(calendar: .current, year: numbers[0], month: numbers[1], day: numbers[2])
    }

    static func day(_ components: DateComponents) -> String? {
        guard let year = components.year, let month = components.month, let day = components.day else { return nil }
        return String(format: "%04d-%02d-%02d", year, month, day)
    }
}
