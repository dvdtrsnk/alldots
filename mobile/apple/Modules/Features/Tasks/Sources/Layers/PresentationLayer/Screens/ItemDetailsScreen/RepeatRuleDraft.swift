import CoreKit
import Foundation

/// What the custom repeat editor shows of a rule: the names of its periods, the order of the week, and the picked days
/// as the system's picker holds them. The rules of the editor are the shared ones (`RepeatRule`).
enum RepeatRuleDraft {

    static func isoWeekdays() -> [Int] {
        // The locale's first weekday leads (Sunday in the US), as the calendar shows the week.
        let first = (Calendar.current.firstWeekday + 5) % 7 + 1
        return (0..<7).map { (first - 1 + $0) % 7 + 1 }
    }

    static func frequencyTitle(_ frequency: RepeatRule.Frequency) -> String {
        switch frequency {
        case .daily: String(localized: "repeat.editor.frequency.daily", bundle: .module)
        case .weekly: String(localized: "repeat.editor.frequency.weekly", bundle: .module)
        case .monthly: String(localized: "repeat.editor.frequency.monthly", bundle: .module)
        case .yearly: String(localized: "repeat.editor.frequency.yearly", bundle: .module)
        case .dates: String(localized: "repeat.editor.frequency.dates", bundle: .module)
        }
    }

    static func components(_ day: String) -> DateComponents? {
        let numbers = day.split(separator: "-").compactMap { Int($0) }
        guard numbers.count == 3 else { return nil }
        return DateComponents(calendar: IsoDay.calendar, year: numbers[0], month: numbers[1], day: numbers[2])
    }

    /// The Gregorian day a picked day stands for, whatever calendar the picker counted it in.
    static func day(_ components: DateComponents) -> String? {
        if let date = components.date { return IsoDay.string(from: date) }
        guard let year = components.year, let month = components.month, let day = components.day else { return nil }
        return String(format: "%04d-%02d-%02d", year, month, day)
    }
}
