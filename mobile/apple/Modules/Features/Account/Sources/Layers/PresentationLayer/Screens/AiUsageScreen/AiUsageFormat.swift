import CoreKit
import Foundation

/// How the AI usage screen words periods, bars and units. Every function takes the locale so that a test fixes it.
enum AiUsageFormat {

    // MARK: - Periods
    /// The chip of a period: "7 days", "All", or the month name ("October", "October 2025" in an earlier year).
    static func chip(_ period: UsagePeriod, locale: Locale = .current, now: Date = Date()) -> String {
        switch period {
        case .week: String(localized: "usage.period.week", bundle: .module)
        case .all: String(localized: "usage.period.all", bundle: .module)
        case .month(let month): monthName(month, locale: locale, now: now) ?? month
        }
    }

    /// The month `yyyy-MM` as its name in `locale`: "October" within the (UTC) year of `now`, "October 2025" otherwise.
    static func monthName(_ month: String, locale: Locale = .current, now: Date = Date()) -> String? {
        guard let date = monthStart(month) else { return nil }
        let style = Date.FormatStyle(locale: locale, timeZone: utc).month(.wide)
        let sameYear = utcCalendar.isDate(date, equalTo: now, toGranularity: .year)
        return date.formatted(sameYear ? style : style.year()).localizedCapitalized
    }

    /// The label of a bar: a day (`2026-10-21`) as "21. 10." or a month (`2026-10`) as its short name and year.
    static func pointLabel(_ key: String, locale: Locale = .current) -> String {
        if let day = dayStart(key) {
            return day.formatted(Date.FormatStyle(locale: locale, timeZone: utc).day().month(.defaultDigits))
        }
        if let month = monthStart(key) {
            return month.formatted(Date.FormatStyle(locale: locale, timeZone: utc).month(.abbreviated).year(.twoDigits))
        }
        return key
    }

    // MARK: - Units
    static func usd(_ value: Double, locale: Locale = .current) -> String {
        AccountFormat.usd(value, locale: locale)
    }

    /// Millions of tokens with one decimal ("3.9 M"), or thousands below a million ("13 k").
    static func tokens(_ count: Int64, locale: Locale = .current) -> String {
        let millions = Double(count) / 1_000_000
        if millions >= 1 {
            let number = millions.formatted(.number.precision(.fractionLength(1)).locale(locale))
            return String(format: String(localized: "usage.tokens.million", bundle: .module), locale: locale, number)
        }
        let number = (Double(count) / 1_000).formatted(.number.precision(.fractionLength(0)).locale(locale))
        return String(format: String(localized: "usage.tokens.thousand", bundle: .module), locale: locale, number)
    }

    /// The calls, tokens and audio minutes of a model, joined by a middle dot.
    static func meta(of model: UsageModelItem) -> String {
        var parts = [String(localized: "usage.calls \(model.callCount)", bundle: .module)]
        if let input = model.inputTokens, let output = model.outputTokens {
            parts.append(tokens(input + output) + " " + String(localized: "usage.tokens", bundle: .module))
        }
        if let seconds = model.audioSeconds {
            parts.append(minutes(seconds) + " " + String(localized: "usage.minutes", bundle: .module))
        }
        return parts.joined(separator: " · ")
    }

    /// Whole minutes of audio.
    static func minutes(_ seconds: Double, locale: Locale = .current) -> String {
        (seconds / 60).formatted(.number.precision(.fractionLength(0)).locale(locale))
    }

    /// A fraction as a whole percentage ("62 %").
    static func percent(_ share: Double, locale: Locale = .current) -> String {
        share.formatted(.percent.precision(.fractionLength(0)).locale(locale))
    }

    // MARK: - Private
    private static let utc = TimeZone(identifier: "UTC") ?? .gmt

    private static var utcCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = utc
        return calendar
    }

    private static func dayStart(_ key: String) -> Date? {
        parse(key, format: "yyyy-MM-dd")
    }

    private static func monthStart(_ key: String) -> Date? {
        parse(key, format: "yyyy-MM")
    }

    private static func parse(_ text: String, format: String) -> Date? {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = utc
        formatter.dateFormat = format
        return formatter.date(from: text)
    }
}
