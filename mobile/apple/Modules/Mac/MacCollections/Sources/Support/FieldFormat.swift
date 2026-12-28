import CoreKit
import Foundation

/// Turns the typed values of an item into the short text a cell or a property shows. Dates near today go by name,
/// any other as weekday, day and month. The calendar is that of the ISO days, whatever the region of this Mac uses: a
/// year of another one would be stored as a Gregorian year.
struct FieldFormat {

    // MARK: - Dependencies
    private let calendar: Calendar
    private let locale: Locale
    private let now: Date

    // MARK: - Init
    init(calendar: Calendar = IsoDay.calendar, locale: Locale = .current, now: Date = Date()) {
        self.calendar = calendar
        self.locale = locale
        self.now = now
    }

    // MARK: - Dates
    /// The day an ISO date or date-time starts with, at noon in the calendar's time zone; nil when it is not one.
    func date(fromISO iso: String) -> Date? {
        let day = iso.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard day.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: day[0], month: day[1], day: day[2], hour: 12))
    }

    /// The ISO day of `date`, `YYYY-MM-DD`.
    func iso(from date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// "Today", "Tomorrow", "Yesterday", else "Thu 22. 10." in the person's language, with the year when it is not
    /// this one; the ISO text when unreadable.
    func day(_ iso: String) -> String {
        guard let date = date(fromISO: iso) else { return iso }
        switch daysFromToday(date) {
        case 0: return String(localized: "date.today", bundle: .module)
        case 1: return String(localized: "date.tomorrow", bundle: .module)
        case -1: return String(localized: "date.yesterday", bundle: .module)
        default: break
        }
        return formatted(date, template: calendar.isDate(date, equalTo: now, toGranularity: .year) ? "EEEdM" : "dMy")
    }

    func isToday(_ iso: String) -> Bool {
        date(fromISO: iso).map { daysFromToday($0) == 0 } ?? false
    }

    /// The whole date in words, "Thursday 22 October 2026".
    func fullDay(_ iso: String) -> String {
        date(fromISO: iso).map { formatted($0, template: "EEEEdMMMMy") } ?? iso
    }

    /// The date as a field starts editing from it, "22. 10. 2026".
    func dayDraft(_ iso: String) -> String {
        date(fromISO: iso).map { formatted($0, template: "dMy") } ?? iso
    }

    /// "October 2026", from `YYYY-MM`.
    func month(_ iso: String) -> String {
        date(fromISO: "\(iso)-01").map { formatted($0, template: "LLLLy") } ?? iso
    }

    /// A time of day as the person's clock shows it.
    func time(_ text: String) -> String {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        let clock = DateComponents(year: 2000, month: 1, day: 1, hour: parts.first, minute: parts.dropFirst().first)
        guard parts.count >= 2, let date = calendar.date(from: clock) else { return text }
        return formatted(date, template: "jm")
    }

    // MARK: - Content
    /// The short text of `content`; nil when there is nothing to show.
    func text(for content: FieldContent) -> String? {
        switch content {
        case .empty: nil
        case .text(let text): text
        case .link(let url): Self.shortLink(url)
        case .number(let number): number.formatted(.number.locale(locale))
        case .flag(let isOn): isOn ? String(localized: "field.flag.on", bundle: .module) : nil
        case .day(let iso): day(iso)
        case .clock(let time): self.time(time)
        case .choices(let options): options.map(\.label).joined(separator: ", ")
        case .targets(let targets): targets.map(\.title).joined(separator: ", ")
        case .members(let members): members.isEmpty ? nil : members.map(\.name).joined(separator: ", ")
        case .blob(_, let filename, let mimeType, _): filename ?? mimeType
        }
    }

    /// The pieces of a subtitle joined by a middle dot.
    func subtitle(_ contents: [FieldContent]) -> String {
        contents.compactMap(text).joined(separator: " · ")
    }

    /// A number as a field starts editing from it: every fraction digit it has, no grouping.
    func draft(for number: Double) -> String {
        number.formatted(.number.locale(locale).grouping(.never).precision(.fractionLength(0...15)))
    }

    func fileSize(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }

    /// A link without its scheme and the `www.` nobody reads.
    static func shortLink(_ url: String) -> String {
        var text = url[...]
        for prefix in ["https://", "http://", "www."] where text.hasPrefix(prefix) {
            text = text.dropFirst(prefix.count)
        }
        return text.hasSuffix("/") ? String(text.dropLast()) : String(text)
    }
}

// MARK: - Private
private extension FieldFormat {

    /// How many calendar days `date` is from today; negative for the past.
    func daysFromToday(_ date: Date) -> Int? {
        calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day
    }

    func formatted(_ date: Date, template: String) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.setLocalizedDateFormatFromTemplate(template)
        return formatter.string(from: date)
    }
}
