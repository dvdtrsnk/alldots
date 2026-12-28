import CoreKit
import Foundation

/// Where a new day begins in a conversation.
enum SempDays {

    /// The day over each entry that is the first of its day, by the entry's id. A conversation of today alone needs
    /// none.
    static func starts(
        of entries: [SempEntry],
        now: Date = .now,
        calendar: Calendar = .current
    ) -> [String: Date] {
        var starts: [String: Date] = [:]
        var current: Date?
        for entry in entries {
            let day = entry.createdAt.flatMap(SempTime.date).map(calendar.startOfDay)
            guard let day, day != current else { continue }
            starts[entry.id] = day
            current = day
        }
        let isTodayAlone = starts.count == 1 && current == calendar.startOfDay(for: now)
        return isTodayAlone ? [:] : starts
    }

    /// `Today`, `Yesterday`, or `Friday 18 December`, with the year when it is not this one.
    static func title(
        of day: Date,
        now: Date = .now,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        if calendar.isDate(day, inSameDayAs: now) { return String(localized: "semp.chats.today", bundle: .module) }
        let yesterday = calendar.date(byAdding: .day, value: -1, to: now)
        if let yesterday, calendar.isDate(day, inSameDayAs: yesterday) {
            return String(localized: "semp.chats.yesterday", bundle: .module)
        }
        var style = Date.FormatStyle.dateTime.weekday(.wide).day().month(.wide)
        if !calendar.isDate(day, equalTo: now, toGranularity: .year) { style = style.year() }
        style.locale = locale
        style.timeZone = calendar.timeZone
        let title = day.formatted(style)
        return title.prefix(1).uppercased(with: locale) + title.dropFirst()
    }
}
