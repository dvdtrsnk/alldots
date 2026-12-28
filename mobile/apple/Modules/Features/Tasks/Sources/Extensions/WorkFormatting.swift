import CoreKit
import Foundation

/// How tasks and events write their days, times and lengths (Principles, "Čas a termíny"): relative words for
/// yesterday, today and tomorrow, otherwise the weekday and the day; start and end as `14:00–15:30`. Values arrive as
/// `yyyy-MM-dd` and `HH:mm`; the words and the order of the date follow the locale.
enum WorkFormatting {

    // MARK: - Days
    /// "Dnes", "Zítra" or "Včera" for those days, nil for any other day (or text that is no day).
    static func relativeWord(_ day: String, today: String, calendar: Calendar = .current) -> String? {
        switch distance(from: today, to: day, calendar: calendar) {
        case -1: String(localized: "day.yesterday", bundle: .module)
        case 0: String(localized: "day.today", bundle: .module)
        case 1: String(localized: "day.tomorrow", bundle: .module)
        default: nil
        }
    }

    /// The word for yesterday, today or tomorrow, otherwise the weekday and the day (`čt 22. 10.`).
    static func dayLabel(
        _ day: String,
        today: String,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        if let word = relativeWord(day, today: today, calendar: calendar) { return word }
        return compactDay(day, today: today, calendar: calendar, locale: locale)
    }

    /// The weekday and the day without a relative word (`čt 22. 10.`), with its year when that is not today's
    /// (`čt 25. 11. 2027`), or `day` itself when it is no day.
    static func compactDay(
        _ day: String,
        today: String,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        guard let date = date(day, calendar: calendar) else { return day }
        let style = Date.FormatStyle.dateTime.weekday(.abbreviated).day().month(.defaultDigits).locale(locale)
        return date.formatted(day.prefix(4) != today.prefix(4) ? style.year() : style)
    }

    /// The day as the Datum row of the sheet writes it: `Dnes, pátek 16. 10.`, or `Pátek 16. 10.`.
    static func longDayLabel(
        _ day: String,
        today: String,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        guard let date = date(day, calendar: calendar) else { return day }
        // A day in another year than today names its year, so a preview reaching into next year reads unambiguously.
        let otherYear = day.prefix(4) != today.prefix(4)
        let style = Date.FormatStyle.dateTime.weekday(.wide).day().month(.defaultDigits).locale(locale)
        let long = date.formatted(otherYear ? style.year() : style)
        if let word = relativeWord(day, today: today, calendar: calendar) {
            return String(format: String(localized: "day.relativeLong", bundle: .module), locale: locale, word, long)
        }
        return long.prefix(1).uppercased(with: locale) + long.dropFirst()
    }

    // MARK: - Times
    /// `14:00–15:30`, `14:00` for a start alone, nil without a start.
    static func timeRange(from start: String?, to end: String?) -> String? {
        guard let start else { return nil }
        guard let end else { return clock(start) }
        return "\(clock(start))–\(clock(end))"
    }

    /// `9:00` for `09:00`: the way the boards write a time.
    static func clock(_ time: String) -> String {
        guard time.hasPrefix("0"), time.count == 5 else { return time }
        return String(time.dropFirst())
    }

    /// `1 h 30 min` for 90 minutes, in the language of the locale.
    static func length(minutes: Int, locale: Locale = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = locale
        let formatter = DateComponentsFormatter()
        formatter.calendar = calendar
        formatter.allowedUnits = [.hour, .minute]
        formatter.unitsStyle = .abbreviated
        return formatter.string(from: TimeInterval(minutes * 60)) ?? "\(minutes)"
    }

    // MARK: - Rows
    /// The line under a task's title, apart from its project, which a row names in a label of its own: when the task
    /// is (or where it was moved from), then how it repeats.
    static func meta(
        for row: TaskRow,
        in group: TaskSectionKind,
        today: String,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        [
            whenText(for: row, in: group, today: today, calendar: calendar, locale: locale),
            repeatText(for: row, calendar: calendar, locale: locale)
        ]
        .filter { !$0.isEmpty }
        .joined(separator: " · ")
    }

    /// Where a task was moved from, or when it is; the group already says today or tomorrow, so those days are left
    /// out of it. Empty for a task with no day and no time.
    static func whenText(
        for row: TaskRow,
        in group: TaskSectionKind,
        today: String,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        if let moved = row.movedFrom {
            return movedText(from: moved, today: today, calendar: calendar, locale: locale)
        }
        return whenParts(of: row, in: group, today: today, calendar: calendar, locale: locale).first ?? ""
    }

    /// `↻ every week`, or an empty text for a task that does not repeat.
    static func repeatText(for row: TaskRow, calendar: Calendar = .current, locale: Locale = .current) -> String {
        guard row.repeats != .never else { return "" }
        let title = RepeatRuleFormatting.title(row.repeats, rule: row.repeatRule, calendar: calendar, locale: locale)
        // Only the first letter: the rest may hold weekday or month names, which English capitalizes.
        return "↻ " + title.prefix(1).lowercased(with: locale) + title.dropFirst()
    }

    /// "přesunuto ze včerejška" or "přesunuto z 13. 10.".
    static func movedText(from day: String, today: String, calendar: Calendar, locale: Locale) -> String {
        if distance(from: today, to: day, calendar: calendar) == -1 {
            return String(localized: "task.movedFromYesterday", bundle: .module)
        }
        let compact = compactDay(day, today: today, calendar: calendar, locale: locale)
        return String(format: String(localized: "task.movedFrom", bundle: .module), locale: locale, compact)
    }

    private static func whenParts(
        of row: TaskRow,
        in group: TaskSectionKind,
        today: String,
        calendar: Calendar,
        locale: Locale
    ) -> [String] {
        var parts: [String] = []
        let groupSaysTheDay = group == .today || group == .tomorrow
        if let date = row.date, !groupSaysTheDay {
            parts.append(dayLabel(date, today: today, calendar: calendar, locale: locale))
        }
        if let range = timeRange(from: row.timeFrom, to: row.timeTo) { parts.append(range) }
        return parts.isEmpty ? [] : [parts.joined(separator: " ")]
    }

    // MARK: - Repeat
    static func repeatTitle(_ repeats: TaskRepeat) -> String {
        switch repeats {
        case .never: String(localized: "repeat.never", bundle: .module)
        case .daily: String(localized: "repeat.daily", bundle: .module)
        case .weekdays: String(localized: "repeat.weekdays", bundle: .module)
        case .weekly: String(localized: "repeat.weekly", bundle: .module)
        case .monthly: String(localized: "repeat.monthly", bundle: .module)
        case .yearly: String(localized: "repeat.yearly", bundle: .module)
        case .custom: String(localized: "repeat.custom", bundle: .module)
        }
    }

    // MARK: - Dates
    /// The date of the `yyyy-MM-dd` day, which is Gregorian whatever `calendar` is, in the time zone of `calendar`; nil
    /// when it is no day.
    static func date(_ day: String, calendar: Calendar) -> Date? {
        let numbers = day.split(separator: "-").compactMap { Int($0) }
        guard numbers.count == 3 else { return nil }
        var gregorian = IsoDay.calendar
        gregorian.timeZone = calendar.timeZone
        return gregorian.date(from: DateComponents(year: numbers[0], month: numbers[1], day: numbers[2]))
    }

    /// The days from `today` to `day`: positive when `day` is later; nil when either is no day.
    static func distance(from today: String, to day: String, calendar: Calendar) -> Int? {
        guard let start = date(today, calendar: calendar), let end = date(day, calendar: calendar) else { return nil }
        return calendar.dateComponents([.day], from: start, to: end).day
    }
}
