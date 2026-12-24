import CoreKit
import Foundation

/// How the numbers and the days of a habit read.
enum HabitFormatting {

    // MARK: - Numbers
    /// A share from 0 to 1 as a whole percentage in the person's locale, `–` before any day is judged.
    static func percent(_ share: Double?, locale: Locale = .current) -> String {
        guard let share else { return "–" }
        return share.formatted(.percent.precision(.fractionLength(0)).locale(locale))
    }

    // MARK: - Days
    /// `Thursday, December 3, 2026`, or `day` itself when it is not a day.
    static func longDay(_ day: String, locale: Locale = .current) -> String {
        format(day, .dateTime.weekday(.wide).day().month(.wide).year(), locale: locale)
    }

    /// `Thu, 12/3`, for a day named inside a sentence.
    static func shortDay(_ day: String, locale: Locale = .current) -> String {
        format(day, .dateTime.weekday(.abbreviated).day().month(.defaultDigits), locale: locale)
    }

    /// `Dec`: the month `day` is in.
    static func month(_ day: String, locale: Locale = .current) -> String {
        format(day, .dateTime.month(.abbreviated), locale: locale)
    }

    /// `M`: the first letter of a weekday, 0 for Monday.
    static func weekdayLetter(_ index: Int) -> String {
        Calendar.current.veryShortStandaloneWeekdaySymbols[(index + 1) % 7]
    }

    /// `Mon`: the short name of a weekday, 0 for Monday.
    static func weekdayShort(_ index: Int) -> String {
        Calendar.current.shortStandaloneWeekdaySymbols[(index + 1) % 7]
    }

    static func weekdayName(_ index: Int) -> String {
        Calendar.current.standaloneWeekdaySymbols[(index + 1) % 7]
    }

    // MARK: - Private
    /// The day as a date in a zone of its own, so that no time zone moves it.
    private static func format(_ day: String, _ style: Date.FormatStyle, locale: Locale) -> String {
        guard let number = HabitCalendar.epochDay(day) else { return day }
        var style = style.locale(locale)
        style.timeZone = .gmt
        return Date(timeIntervalSince1970: Double(number) * 86_400).formatted(style)
    }
}

// MARK: - Name
extension HabitRow {

    var title: String {
        name.flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "habits.untitled", bundle: .module)
    }

    var streakText: String {
        String(format: String(localized: "habits.card.streak", bundle: .module), locale: .current, currentStreak)
    }

    /// What completing the open day is called: the day is named when it is not today's.
    func completeText(today: String) -> String {
        guard let openDay, openDay != today else { return String(localized: "habits.complete", bundle: .module) }
        return String(
            format: String(localized: "habits.completeDay", bundle: .module),
            locale: .current,
            HabitFormatting.shortDay(openDay)
        )
    }

    /// What the line of the habit says without its colors: the last weeks, the longest streak and the success rate.
    func spokenSummary(today: String) -> String {
        let weeks = 12
        let columns = HabitCalendar.columns(today: today, weeks: weeks, marks: HabitCalendar.marks(of: days))
        let best = String(
            format: String(localized: "habits.spoken.best", bundle: .module), locale: .current, bestStreak
        )
        let rate = String(
            format: String(localized: "habits.spoken.rate", bundle: .module),
            locale: .current,
            HabitFormatting.percent(rate30)
        )
        return [HabitFormatting.summary(columns), best, rate].joined(separator: ", ")
    }
}

// MARK: - Weeks
extension HabitFormatting {

    /// `Last 12 weeks: 40 done, 3 missed`.
    static func summary(_ columns: [[HabitCalendar.Cell]]) -> String {
        String(
            format: String(localized: "habits.heatmap.summary", bundle: .module),
            locale: .current,
            columns.count,
            HabitCalendar.count(.done, in: columns),
            HabitCalendar.count(.missed, in: columns)
        )
    }
}
