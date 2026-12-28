import CoreKit
import Foundation

/// The days the date button of a task's card offers besides a day of the person's own pick.
enum TaskDateChoice: CaseIterable, Equatable {

    case today
    case tomorrow
    /// The coming Saturday; not offered on a Saturday or a Sunday.
    case weekend
    /// The Monday after `today`.
    case nextWeek

    /// The day this choice stands for on `today` (`yyyy-MM-dd`), `nil` when it is not offered then.
    func day(on today: Date, calendar: Calendar = IsoDay.calendar) -> String? {
        switch self {
        case .today:
            return IsoDay.string(from: today)
        case .tomorrow:
            return calendar.date(byAdding: .day, value: 1, to: today).map(IsoDay.string(from:))
        case .weekend:
            guard ![Self.sunday, Self.saturday].contains(calendar.component(.weekday, from: today)) else { return nil }
            return next(weekday: Self.saturday, after: today, calendar: calendar)
        case .nextWeek:
            return next(weekday: Self.monday, after: today, calendar: calendar)
        }
    }

    /// The choices offered on `today`, each with its day.
    static func offered(
        on today: Date,
        calendar: Calendar = IsoDay.calendar
    ) -> [(choice: TaskDateChoice, day: String)] {
        allCases.compactMap { choice in choice.day(on: today, calendar: calendar).map { (choice, $0) } }
    }

    private static let sunday = 1
    private static let monday = 2
    private static let saturday = 7

    private func next(weekday: Int, after today: Date, calendar: Calendar) -> String? {
        calendar.nextDate(after: today, matching: DateComponents(weekday: weekday), matchingPolicy: .nextTime)
            .map(IsoDay.string(from:))
    }
}

/// The times of day the time button offers besides a time of the person's own pick.
enum TaskTimeChoice: CaseIterable, Equatable {

    case morning
    case noon
    case afternoon
    case evening
    case night

    /// The time of day, `HH:mm`.
    var time: String {
        switch self {
        case .morning: "09:00"
        case .noon: "12:00"
        case .afternoon: "15:00"
        case .evening: "18:00"
        case .night: "21:00"
        }
    }
}

/// How the pickers of a task's card write a day or a time.
enum TaskDraftFormat {

    /// The number of the month's day (`23` for `2026-12-23`); `nil` for text that is no day.
    static func dayNumber(_ day: String, calendar: Calendar = IsoDay.calendar) -> Int? {
        IsoDay.date(from: day).map { calendar.component(.day, from: $0) }
    }
}
