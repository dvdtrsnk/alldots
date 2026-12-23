import CoreKit
import Foundation

/// The rule of an automatic task while the person edits it: every kind keeps its values, so switching the kind and
/// back loses nothing.
struct SempTaskRuleDraft: Equatable {

    // MARK: - Kind
    enum Kind: CaseIterable {

        case dailyTime
        case weekly
        case everyDays
        case interval

        var title: String {
            switch self {
            case .dailyTime: String(localized: "semp.agent.rule.daily", bundle: .module)
            case .weekly: String(localized: "semp.agent.rule.weekly", bundle: .module)
            case .everyDays: String(localized: "semp.agent.rule.everyDays", bundle: .module)
            case .interval: String(localized: "semp.agent.rule.interval", bundle: .module)
            }
        }
    }

    // MARK: - Properties
    var kind: Kind
    var time = "08:00"
    /// ISO numbers, 1 (Monday) to 7 (Sunday).
    var weekdays = [1]
    var days = 2
    var minutes = 60

    // MARK: - Init
    init(_ rule: SempTaskRule) {
        switch rule {
        case .dailyTime(let time):
            kind = .dailyTime
            self.time = time
        case .weekly(let weekdays, let time):
            kind = .weekly
            self.weekdays = weekdays
            self.time = time
        case .everyDays(let days, let time):
            kind = .everyDays
            self.days = days
            self.time = time
        case .interval(let minutes):
            kind = .interval
            self.minutes = minutes
        }
    }

    // MARK: - Derived
    var rule: SempTaskRule {
        switch kind {
        case .dailyTime: .dailyTime(time: time)
        case .weekly: .weekly(weekdays: weekdays, time: time)
        case .everyDays: .everyDays(days: days, time: time)
        case .interval: .interval(minutes: minutes)
        }
    }

    /// The intervals offered, with `current` among them.
    static func intervals(including current: Int) -> [Int] {
        let offered = [5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1_440]
        return offered.contains(current) ? offered : (offered + [current]).sorted()
    }

    // MARK: - Methods
    mutating func toggle(weekday: Int) {
        if weekdays.contains(weekday) {
            weekdays.removeAll { $0 == weekday }
        } else {
            weekdays = (weekdays + [weekday]).sorted()
        }
    }
}

// MARK: - Writing
extension SempTaskRuleDraft {

    /// The ISO weekdays in the order the calendar's week has them.
    static func weekdaysInOrder(calendar: Calendar = .current) -> [Int] {
        // The calendar counts from Sunday as 1, ISO from Monday as 1.
        (0..<7).map { (calendar.firstWeekday + $0 + 5) % 7 + 1 }
    }

    static func weekdayName(_ weekday: Int, short: Bool, calendar: Calendar = .current) -> String {
        let symbols = short ? calendar.shortStandaloneWeekdaySymbols : calendar.standaloneWeekdaySymbols
        // Calendar symbols start on Sunday.
        return symbols[weekday % 7]
    }

    /// A length of time in minutes, `15 min` or `2 h`.
    static func intervalText(minutes: Int, locale: Locale = .current) -> String {
        Duration.seconds(minutes * 60).formatted(
            .units(allowed: [.days, .hours, .minutes], width: .abbreviated).locale(locale)
        )
    }
}
