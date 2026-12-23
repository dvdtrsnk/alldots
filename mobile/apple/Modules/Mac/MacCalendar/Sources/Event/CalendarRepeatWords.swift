import CoreKit
import Foundation

/// How the repeat of an event or a task reads: `Every week (Mon, Wed)`, `Every 2 months (15th)`.
@MainActor
enum CalendarRepeatWords {

    static func title(_ repeats: TaskRepeat, rule: RepeatRule?) -> String {
        guard repeats != .custom || rule != nil else { return String(localized: "repeat.custom", bundle: .module) }
        switch repeats {
        case .never: return String(localized: "newItem.repeat.never", bundle: .module)
        case .daily: return String(localized: "newItem.repeat.daily", bundle: .module)
        case .weekdays: return String(localized: "newItem.repeat.weekdays", bundle: .module)
        case .weekly, .monthly, .yearly, .custom: return rule.map(title) ?? preset(repeats)
        }
    }

    static func title(_ rule: RepeatRule) -> String {
        if rule.frequency == .weekly, rule.interval == 1, rule.weekdays.sorted() == [1, 2, 3, 4, 5] {
            return String(localized: "newItem.repeat.weekdays", bundle: .module)
        }
        guard let days = days(of: rule), !days.isEmpty else { return base(rule) }
        return "\(base(rule)) (\(days))"
    }

    private static func base(_ rule: RepeatRule) -> String {
        guard rule.interval > 1 || rule.frequency == .dates else {
            switch rule.frequency {
            case .daily: return String(localized: "newItem.repeat.daily", bundle: .module)
            case .weekly: return String(localized: "newItem.repeat.weekly", bundle: .module)
            case .monthly: return String(localized: "newItem.repeat.monthly", bundle: .module)
            case .yearly, .dates: return String(localized: "newItem.repeat.yearly", bundle: .module)
            }
        }
        switch rule.frequency {
        case .daily: return String(localized: "repeat.rule.days \(rule.interval)", bundle: .module)
        case .weekly: return String(localized: "repeat.rule.weeks \(rule.interval)", bundle: .module)
        case .monthly: return String(localized: "repeat.rule.months \(rule.interval)", bundle: .module)
        case .yearly: return String(localized: "repeat.rule.years \(rule.interval)", bundle: .module)
        case .dates: return String(localized: "repeat.rule.dates \(rule.dates.count)", bundle: .module)
        }
    }

    private static func preset(_ repeats: TaskRepeat) -> String {
        switch repeats {
        case .monthly: String(localized: "newItem.repeat.monthly", bundle: .module)
        case .yearly: String(localized: "newItem.repeat.yearly", bundle: .module)
        case .weekly, .never, .daily, .weekdays, .custom: String(localized: "newItem.repeat.weekly", bundle: .module)
        }
    }

    /// The days a rule falls on, where they say more than how often it repeats.
    private static func days(of rule: RepeatRule) -> String? {
        switch rule.frequency {
        case .weekly:
            rule.weekdays.sorted().map(CalendarFormats.weekday).joined(separator: ", ")
        case .monthly where rule.monthPattern == .days:
            // The last day of the month is -1.
            (rule.monthDays.filter { $0 > 0 }.sorted() + rule.monthDays.filter { $0 < 0 })
                .map { monthDay($0) }.joined(separator: ", ")
        case .daily, .monthly, .yearly, .dates:
            nil
        }
    }

    /// `15th` in English, `15.` in Czech.
    static func monthDay(_ day: Int, locale: Locale = .current) -> String {
        guard day > 0 else { return String(localized: "repeat.rule.lastDay", bundle: .module) }
        let formatter = NumberFormatter()
        formatter.locale = locale
        formatter.numberStyle = .ordinal
        return formatter.string(from: day as NSNumber) ?? "\(day)"
    }
}
