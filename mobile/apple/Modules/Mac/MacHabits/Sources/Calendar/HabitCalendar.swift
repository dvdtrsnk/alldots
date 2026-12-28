import CoreKit
import Foundation

/// Calendar arithmetic on the `YYYY-MM-DD` days the server sends. A day is a plain date with no zone, so it is counted
/// in days since 1970-01-01 and never goes through `Date`: no time zone or daylight saving can move it.
enum HabitCalendar {

    private static let daysInWeek = 7
    /// 1970-01-01 was a Thursday, the fourth day of a week that starts on Monday.
    private static let epochWeekdayOffset = 3

    /// One square of the heatmap. `mark` is `nil` on a day the schedule does not give.
    struct Cell: Equatable, Identifiable {

        let date: String
        let mark: HabitMark?
        let isFuture: Bool

        var id: String { date }
    }

    // MARK: - Days
    /// Days since 1970-01-01 of `day`, or `nil` for text that is not a calendar day.
    static func epochDay(_ day: String) -> Int? {
        let parts = day.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              let year = Int(parts[0]), let month = Int(parts[1]), let dayOfMonth = Int(parts[2]),
              (1...12).contains(month), (1...31).contains(dayOfMonth) else { return nil }
        let shiftedYear = month <= 2 ? year - 1 : year
        let era = (shiftedYear >= 0 ? shiftedYear : shiftedYear - 399) / 400
        let yearOfEra = shiftedYear - era * 400
        let dayOfYear = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + dayOfMonth - 1
        let dayOfEra = yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear
        let result = era * 146_097 + dayOfEra - 719_468
        return self.day(epochDay: result) == day ? result : nil
    }

    /// The `YYYY-MM-DD` text of a day counted since 1970-01-01.
    static func day(epochDay: Int) -> String {
        let shifted = epochDay + 719_468
        let era = (shifted >= 0 ? shifted : shifted - 146_096) / 146_097
        let dayOfEra = shifted - era * 146_097
        let yearOfEra = (dayOfEra - dayOfEra / 1_460 + dayOfEra / 36_524 - dayOfEra / 146_096) / 365
        let dayOfYear = dayOfEra - (365 * yearOfEra + yearOfEra / 4 - yearOfEra / 100)
        let monthIndex = (5 * dayOfYear + 2) / 153
        let dayOfMonth = dayOfYear - (153 * monthIndex + 2) / 5 + 1
        let month = monthIndex < 10 ? monthIndex + 3 : monthIndex - 9
        let year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0)
        return String(format: "%04d-%02d-%02d", year, month, dayOfMonth)
    }

    /// 0 for Monday up to 6 for Sunday.
    static func weekdayIndex(epochDay: Int) -> Int {
        ((epochDay % daysInWeek) + daysInWeek + epochWeekdayOffset) % daysInWeek
    }

    // MARK: - Heatmap
    /// The last `weeks` weeks up to the week of `today`, oldest first, each a column of seven cells from Monday to
    /// Sunday. A day after today is a future cell. Empty for a `today` that is not a day.
    static func columns(today: String, weeks: Int, marks: [String: HabitMark]) -> [[Cell]] {
        guard weeks > 0, let todayNumber = epochDay(today) else { return [] }
        let lastMonday = todayNumber - weekdayIndex(epochDay: todayNumber)
        return (0..<weeks).map { week in
            let monday = lastMonday - (weeks - 1 - week) * daysInWeek
            return (0..<daysInWeek).map { offset in
                let date = day(epochDay: monday + offset)
                return Cell(date: date, mark: marks[date], isFuture: monday + offset > todayNumber)
            }
        }
    }

    /// The marks of `days` by their day.
    static func marks(of days: [HabitDayRow]) -> [String: HabitMark] {
        Dictionary(days.map { ($0.date, $0.mark) }, uniquingKeysWith: { _, latest in latest })
    }

    // MARK: - Lines
    /// The last `count` days up to `today`, oldest first. Empty for a `today` that is not a day.
    static func days(today: String, count: Int, marks: [String: HabitMark]) -> [Cell] {
        guard count > 0, let todayNumber = epochDay(today) else { return [] }
        return (0..<count).map { index in
            let date = day(epochDay: todayNumber - (count - 1 - index))
            return Cell(date: date, mark: marks[date], isFuture: false)
        }
    }

    /// 0 for Monday up to 6 for Sunday, or `nil` for text that is not a day.
    static func weekday(_ day: String) -> Int? { epochDay(day).map(weekdayIndex(epochDay:)) }

    /// The day of the month of `day`, or `nil` for text that is not a day.
    static func dayOfMonth(_ day: String) -> Int? { epochDay(day) == nil ? nil : Int(day.suffix(2)) }

    /// The weeks of `columns` in which a month starts, by their place, with the first day of the month.
    static func monthStarts(_ columns: [[Cell]]) -> [Int: String] {
        var starts: [Int: String] = [:]
        for (index, week) in columns.enumerated() {
            if let first = week.first(where: { $0.date.hasSuffix("-01") }) { starts[index] = first.date }
        }
        return starts
    }

    // MARK: - Counting
    /// How many past cells of `columns` carry `mark`.
    static func count(_ mark: HabitMark, in columns: [[Cell]]) -> Int {
        columns.joined().count { !$0.isFuture && $0.mark == mark }
    }
}
