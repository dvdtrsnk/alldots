import CoreKit
import Foundation

/// How the AI usage words periods, bars and units. The functions take the locale so that a test fixes it.
enum UsageFormat {

    // MARK: - Periods
    /// "7 days", "Total", or the name of a month ("October", "October 2025" in an earlier year).
    static func name(of period: UsagePeriod, locale: Locale = .current, now: Date = .now) -> String {
        switch period {
        case .week: String(localized: "usage.period.week", bundle: .module)
        case .all: String(localized: "usage.period.all", bundle: .module)
        case .month(let month): self.month(month, locale: locale, now: now)
        }
    }

    /// The month `yyyy-MM` as its name in `locale`, with the year unless it is the (UTC) year of `now`.
    static func month(_ key: String, locale: Locale = .current, now: Date = .now) -> String {
        guard let date = date(key) else { return key }
        let style = Date.FormatStyle(locale: locale, timeZone: .gmt).month(.wide)
        let isThisYear = key.prefix(4) == now.formatted(.iso8601.year())
        return date.formatted(isThisYear ? style : style.year()).localizedCapitalized
    }

    /// The label of a bar: a day (`2026-10-21`) as "21. 10." or a month (`2026-10`) as its short name and year.
    static func label(of key: String, locale: Locale = .current) -> String {
        guard let date = date(key) else { return key }
        let style = Date.FormatStyle(locale: locale, timeZone: .gmt)
        return date.formatted(
            isDay(key) ? style.day().month(.defaultDigits) : style.month(.abbreviated).year(.twoDigits)
        )
    }

    static func isDay(_ key: String) -> Bool { key.count == 10 }

    private static func date(_ key: String) -> Date? {
        try? Date(isDay(key) ? key : key + "-01", strategy: .iso8601.year().month().day())
    }

    // MARK: - Units
    /// Millions of tokens with one decimal ("3.9 M"), or thousands below a million ("13 k").
    static func tokens(_ count: Int64, locale: Locale = .current) -> String {
        let millions = Double(count) / 1_000_000
        let (key, value, digits): (String.LocalizationValue, Double, Int) = millions >= 1
            ? ("usage.tokens.million", millions, 1) : ("usage.tokens.thousand", Double(count) / 1_000, 0)
        return SettingsWords.text(key, value.formatted(.number.precision(.fractionLength(digits)).locale(locale)))
    }

    /// The tokens or the minutes of audio a model took; nil when the provider reported neither.
    static func amount(of model: UsageModelItem, locale: Locale = .current) -> String? {
        var parts: [String] = []
        if let input = model.inputTokens, let output = model.outputTokens {
            parts.append(tokens(input + output, locale: locale) + " " + String(localized: "usage.tokens",
                                                                               bundle: .module))
        }
        if let seconds = model.audioSeconds {
            let minutes = (seconds / 60).formatted(.number.precision(.fractionLength(0)).locale(locale))
            parts.append(minutes + " " + String(localized: "usage.minutes", bundle: .module))
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// A fraction as a whole percentage ("62 %").
    static func percent(_ share: Double, locale: Locale = .current) -> String {
        share.formatted(.percent.precision(.fractionLength(0)).locale(locale))
    }
}
