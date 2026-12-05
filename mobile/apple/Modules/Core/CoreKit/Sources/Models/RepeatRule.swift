import Foundation

/// A repeating task's rule as the person composes it. `afterCompletion` counts the next day from the day the task was
/// done instead of from its own day. Every `interval`-th period repeats. Weekdays are ISO numbers, 1 (Monday) to 7
/// (Sunday); a month day of -1 and an `ordinal` of -1 are the last one. `monthDays` are the days of a monthly rule
/// with `.days`; `ordinal` and `weekday` the "second Tuesday" of a monthly `.weekday` or a yearly rule (with `month`);
/// `ordinal` 1 or -1 the first or last workday of a `.workday` rule. A yearly rule without an `ordinal` falls on
/// `month` and `day`. `dates` are `yyyy-MM-dd`. A series ends on `until` or after `count` occurrences, or never.
public struct RepeatRule: Equatable, Hashable, Sendable {

    /// The period a rule counts in; `dates` is a list of specific days instead.
    public enum Frequency: Equatable, Hashable, Sendable, CaseIterable {
        case daily
        case weekly
        case monthly
        case yearly
        case dates
    }

    /// Which days of the month a monthly rule falls on.
    public enum MonthPattern: Equatable, Hashable, Sendable, CaseIterable {
        case days
        case weekday
        case workday
    }

    public var frequency: Frequency
    public var interval: Int
    public var afterCompletion: Bool
    public var weekdays: [Int]
    public var monthPattern: MonthPattern
    public var monthDays: [Int]
    public var ordinal: Int?
    public var weekday: Int?
    public var month: Int?
    public var day: Int?
    public var dates: [String]
    public var skipWeekends: Bool
    public var until: String?
    public var count: Int?

    public init(
        frequency: Frequency,
        interval: Int = 1,
        afterCompletion: Bool = false,
        weekdays: [Int] = [],
        monthPattern: MonthPattern = .days,
        monthDays: [Int] = [],
        ordinal: Int? = nil,
        weekday: Int? = nil,
        month: Int? = nil,
        day: Int? = nil,
        dates: [String] = [],
        skipWeekends: Bool = false,
        until: String? = nil,
        count: Int? = nil
    ) {
        self.frequency = frequency
        self.interval = interval
        self.afterCompletion = afterCompletion
        self.weekdays = weekdays
        self.monthPattern = monthPattern
        self.monthDays = monthDays
        self.ordinal = ordinal
        self.weekday = weekday
        self.month = month
        self.day = day
        self.dates = dates
        self.skipWeekends = skipWeekends
        self.until = until
        self.count = count
    }
}
