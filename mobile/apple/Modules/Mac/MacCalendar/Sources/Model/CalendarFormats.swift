import Foundation

/// How the calendar writes days and times in the person's locale. A day has no zone, so everything is computed in UTC,
/// which shifts no day.
@MainActor
enum CalendarFormats {

    // MARK: - Properties
    nonisolated static let minutesPerDay = 24 * 60
    private static var calendar = makeCalendar()
    private static var formatters: [String: DateFormatter] = [:]
    private static var clocks: [Int: String] = [:]
    private static var hours: [Int: String] = [:]

    // MARK: - Days
    static func date(_ day: CalDay) -> Date { Date(timeIntervalSince1970: Double(day.number) * 86_400) }

    static func day(_ date: Date) -> CalDay { CalDay(Int((date.timeIntervalSince1970 / 86_400).rounded(.down))) }

    /// `December`, the month alone.
    static func month(_ day: CalDay) -> String { format(day, template: "LLLL") }

    static func shortMonth(_ day: CalDay) -> String { format(day, template: "LLL") }

    /// `Monday, December 21`.
    static func longDay(_ day: CalDay) -> String { format(day, template: "EEEEdMMMM") }

    /// `Monday, December 21, 2026`.
    static func fullDay(_ day: CalDay) -> String { format(day, template: "EEEEdMMMMy") }

    /// `Mon 12/21`, a day beside other words.
    static func shortDay(_ day: CalDay) -> String { formatter("EEEdM").string(from: date(day)) }

    /// `12/21/2026`, the day alone.
    static func numericDay(_ day: CalDay) -> String { formatter("dMy").string(from: date(day)) }

    /// `Mon`, from the ISO weekday.
    static func weekday(_ weekday: Int) -> String {
        capitalized(calendar.shortStandaloneWeekdaySymbols[weekday % 7])
    }

    static func fullWeekday(_ weekday: Int) -> String {
        capitalized(calendar.standaloneWeekdaySymbols[weekday % 7])
    }

    /// `M`, from the ISO weekday.
    static func weekdayInitial(_ weekday: Int) -> String {
        capitalized(calendar.veryShortStandaloneWeekdaySymbols[weekday % 7])
    }

    /// The ISO 8601 week: week 1 holds the year's first Thursday.
    static func week(_ day: CalDay) -> Int {
        let thursday = day.monday + 3
        return (thursday - CalDay(year: thursday.parts.year, month: 1, day: 1)) / 7 + 1
    }

    // MARK: - Times
    /// A time of day as the region writes it; 24:00 closes a day and reads as midnight.
    static func clock(_ minutes: Int) -> String {
        let time = minutes.floorRemainder(by: minutesPerDay)
        if let known = clocks[time] { return known }
        let text = formatter("jmm").string(from: Date(timeIntervalSince1970: Double(time) * 60))
        clocks[time] = text
        return text
    }

    /// `10:00–11:30`.
    static func range(_ start: Int, _ end: Int) -> String { "\(clock(start))–\(clock(end))" }

    /// The label of an hour line: `14:00` where the region writes 24 hours, `2 PM` where it writes 12.
    static func hour(_ hour: Int) -> String {
        if let known = hours[hour] { return known }
        let twelve = (DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: .current) ?? "").contains("a")
        let template = twelve ? "j" : "jmm"
        let text = formatter(template).string(from: Date(timeIntervalSince1970: Double(hour % 24) * 3600))
        hours[hour] = text
        return text
    }

    /// `7 hr, 45 min`.
    static func duration(_ minutes: Int) -> String {
        let formatter = DateComponentsFormatter()
        formatter.unitsStyle = .short
        formatter.allowedUnits = [.day, .hour, .minute]
        return formatter.string(from: TimeInterval(minutes * 60)) ?? ""
    }

    /// Forgets what depends on the region, after it changed.
    static func localeChanged() {
        calendar = makeCalendar()
        formatters = [:]
        clocks = [:]
        hours = [:]
    }

    // MARK: - Private
    private static func makeCalendar() -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        calendar.locale = .current
        return calendar
    }

    private static func format(_ day: CalDay, template: String) -> String {
        capitalized(formatter(template).string(from: date(day)))
    }

    private static func formatter(_ template: String) -> DateFormatter {
        if let known = formatters[template] { return known }
        let made = DateFormatter()
        made.calendar = calendar
        made.timeZone = .gmt
        made.locale = .current
        made.setLocalizedDateFormatFromTemplate(template)
        formatters[template] = made
        return made
    }

    private static func capitalized(_ text: String) -> String {
        text.prefix(1).localizedUppercase + text.dropFirst()
    }
}
