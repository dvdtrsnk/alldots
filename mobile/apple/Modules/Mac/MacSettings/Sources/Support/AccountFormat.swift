import Foundation

/// How the settings word values. The functions take the locale so that a test fixes it.
enum AccountFormat {

    // MARK: - Money
    /// A price in US dollars with two decimals and the separator of `locale`: `$24.12` or `$24,12`.
    static func usd(_ value: Double, locale: Locale = .current) -> String {
        "$" + value.formatted(.number.precision(.fractionLength(2)).locale(locale))
    }

    // MARK: - Dates
    /// The instant of an ISO 8601 text, or nil for any other text. The server writes microseconds, which the system's
    /// parser does not take, so the fraction is dropped.
    static func instant(_ iso: String) -> Date? {
        ISO8601DateFormatter().date(from: iso.replacing(/\.\d+/, with: ""))
    }

    /// How long ago `iso` was ("2 hr. ago"), "now" within a minute. The server's clock may be ahead of this one.
    static func relative(_ iso: String, now: Date = .now, locale: Locale = .current) -> String? {
        guard let date = instant(iso) else { return nil }
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = locale
        formatter.unitsStyle = .short
        formatter.dateTimeStyle = .named
        return formatter.localizedString(for: now.timeIntervalSince(date) < 60 ? now : date, relativeTo: now)
    }

    /// The day `iso` falls on, numeric ("12. 9. 2026").
    static func day(_ iso: String, locale: Locale = .current, timeZone: TimeZone = .current) -> String? {
        instant(iso)?.formatted(Date.FormatStyle(date: .numeric, time: .omitted, locale: locale, timeZone: timeZone))
    }

    /// The weekday, day, month and clock time of `iso`.
    static func moment(_ iso: String?, locale: Locale = .current, timeZone: TimeZone = .current) -> String? {
        guard let date = iso.flatMap(instant) else { return nil }
        return date.formatted(
            Date.FormatStyle(locale: locale, timeZone: timeZone).weekday(.abbreviated).day().month().hour().minute()
        )
    }

    // MARK: - Durations
    /// `seconds` as a short duration: "15 sec", "2 min".
    static func duration(seconds: Int) -> String {
        Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .abbreviated))
    }

    // MARK: - Identity
    /// The initials of the display name as the person's locale abbreviates it; without a name, the first letters of
    /// the first two words of the address before the `@`.
    static func initials(name: String?, email: String?) -> String {
        let formatter = PersonNameComponentsFormatter()
        if let name, let parts = formatter.personNameComponents(from: name) {
            formatter.style = .abbreviated
            let initials = formatter.string(from: parts)
            if !initials.isEmpty { return initials }
        }
        let words = (email ?? "").prefix { $0 != "@" }.split { !$0.isLetter && !$0.isNumber }
        return words.prefix(2).compactMap(\.first).map { String($0).uppercased() }.joined()
    }

    /// The host of a server's address, or the address itself when it has none.
    static func host(of serverUrl: String?) -> String? {
        serverUrl.map { URL(string: $0)?.host() ?? $0 }
    }
}
