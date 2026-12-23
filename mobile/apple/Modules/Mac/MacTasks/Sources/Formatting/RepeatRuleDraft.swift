import CoreKit
import Foundation

/// The pure parts of the custom repeat editor: the rule it starts from, and the rule it saves.
enum RepeatRuleDraft {

    /// How a series ends: never, on a date, or after a number of times.
    enum Ending: Hashable { case never, onDate, afterCount }

    /// `draft` without the fields its frequency and pattern do not use, with the end `ending` picks, as it is saved.
    static func normalized(_ draft: RepeatRule, ending: Ending, pickedDates: Set<String>, start: String)
        -> RepeatRule {
        var rule = RepeatRule(
            frequency: draft.frequency,
            interval: draft.interval,
            afterCompletion: draft.afterCompletion
        )
        if draft.frequency == .dates {
            rule.afterCompletion = false
            rule.interval = 1
            rule.dates = pickedDates.sorted()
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
        let start = TaskDay(state.date)
        var rule = RepeatRule(
            frequency: .weekly,
            weekdays: [start.isoWeekday],
            monthDays: [start.day],
            weekday: start.isoWeekday,
            month: start.month,
            day: start.day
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

    /// `draft` switched to `frequency`: a pattern the rule has no day for yet starts on the task's day (`date`), so
    /// the switched rule can be saved as it is and a year does not start on 1 January.
    static func switched(_ draft: RepeatRule, to frequency: RepeatRule.Frequency, date: String?) -> RepeatRule {
        var rule = draft
        rule.frequency = frequency
        let start = TaskDay(date)
        switch frequency {
        case .weekly where rule.weekdays.isEmpty:
            rule.weekdays = [start.isoWeekday]
        case .monthly:
            if rule.monthDays.isEmpty { rule.monthDays = [start.day] }
            if rule.weekday == nil { rule.weekday = start.isoWeekday }
        case .yearly where rule.month == nil:
            // A monthly n-th weekday does not carry over: the year starts on the task's date.
            rule.ordinal = nil
            rule.month = start.month
            rule.day = start.day
        case .daily, .dates, .weekly, .yearly:
            break
        }
        return rule
    }

    /// `draft` repeating by the task's day or, with `afterCompletion`, after it is completed. Specific dates have no
    /// completion to wait for, so choosing that basis for them switches to a daily repeat.
    static func settingBasis(_ draft: RepeatRule, afterCompletion: Bool, date: String?) -> RepeatRule {
        var rule = afterCompletion && draft.frequency == .dates ? switched(draft, to: .daily, date: date) : draft
        rule.afterCompletion = afterCompletion
        return rule
    }

    /// The ISO weekdays in the order the week is shown: it starts on Monday everywhere in the app.
    static let isoWeekdays = Array(1...7)

    static func frequencyTitle(_ frequency: RepeatRule.Frequency) -> String {
        switch frequency {
        case .daily: String(localized: "repeat.editor.frequency.daily", bundle: .module)
        case .weekly: String(localized: "repeat.editor.frequency.weekly", bundle: .module)
        case .monthly: String(localized: "repeat.editor.frequency.monthly", bundle: .module)
        case .yearly: String(localized: "repeat.editor.frequency.yearly", bundle: .module)
        case .dates: String(localized: "repeat.editor.frequency.dates", bundle: .module)
        }
    }

    /// How the series of `rule` ends.
    static func ending(of rule: RepeatRule) -> Ending {
        if rule.until != nil { return .onDate }
        return rule.count == nil ? .never : .afterCount
    }

    /// The periods `draft` can count in; specific dates have no completion to wait for.
    static func frequencies(of draft: RepeatRule) -> [RepeatRule.Frequency] {
        draft.afterCompletion ? [.daily, .weekly, .monthly, .yearly] : RepeatRule.Frequency.allCases
    }

    static func maxInterval(_ frequency: RepeatRule.Frequency) -> Int {
        switch frequency {
        case .daily, .dates: 365
        case .weekly: 52
        case .monthly: 24
        case .yearly: 10
        }
    }

    /// Whether `rule`, normalized, falls on any day at all.
    static func isValid(_ rule: RepeatRule) -> Bool {
        switch rule.frequency {
        case .weekly where !rule.afterCompletion: !rule.weekdays.isEmpty
        case .monthly where !rule.afterCompletion && rule.monthPattern == .days: !rule.monthDays.isEmpty
        case .dates: !rule.dates.isEmpty
        case .daily, .weekly, .monthly, .yearly: true
        }
    }
}

// MARK: - Private
/// The task's day a new pattern starts from, today when the task has none.
private struct TaskDay {

    let isoWeekday: Int
    let day: Int
    let month: Int

    init(_ date: String?) {
        let calendar = IsoDay.calendar
        let value = date.flatMap { WorkFormatting.date($0, calendar: calendar) } ?? Date()
        let parts = calendar.dateComponents([.month, .day, .weekday], from: value)
        isoWeekday = ((parts.weekday ?? 2) + 5) % 7 + 1
        day = parts.day ?? 1
        month = parts.month ?? 1
    }
}
