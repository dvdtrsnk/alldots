import CoreKit
import Foundation

/// One night of the chart, in minutes from noon to noon, so that a night never wraps around midnight.
struct SleepNightBar: Equatable, Identifiable {

    // MARK: - Properties
    /// The evening, `YYYY-MM-DD`.
    let night: String
    let bedMinutes: Int
    let wakeMinutes: Int
    let durationMinutes: Int
    let isChanged: Bool
    /// Nil without a goal.
    let meetsGoal: Bool?

    var id: String { night }
    var start: Int { Self.fromNoon(bedMinutes) }
    var end: Int { start + durationMinutes }

    // MARK: - Methods
    static func fromNoon(_ minutes: Int) -> Int { (minutes + 720) % 1_440 }

    /// The nights the calendar's days carry, by their evening: a night shows on the day it starts and on the one it
    /// ends on.
    static func nights(of days: [CalendarDayState]) -> [String: SleepNightBar] {
        let parts = days.flatMap { [$0.sleepEvening, $0.sleepMorning] }.compactMap { $0 }
        return Dictionary(parts.map { ($0.night, SleepNightBar($0)) }) { first, _ in first }
    }
}

// MARK: - Calendar
private extension SleepNightBar {

    init(_ sleep: CalendarSleep) {
        self.init(
            night: sleep.night,
            bedMinutes: sleep.bedMinutes,
            wakeMinutes: sleep.wakeMinutes,
            durationMinutes: sleep.durationMinutes,
            isChanged: sleep.changed,
            meetsGoal: sleep.meetsGoal
        )
    }
}

/// The hours the chart spans: whole hours around every night it shows, at least from ten in the evening to seven.
struct SleepChartRange: Equatable {

    // MARK: - Properties
    /// Minutes from noon.
    let start: Int
    let end: Int
    var length: Int { end - start }
    /// The hours with a line, every second one.
    var hours: [Int] { Array(stride(from: start, through: end, by: 120)) }

    // MARK: - Init
    init(_ nights: [SleepNightBar]) {
        let first = nights.map(\.start).min() ?? 600
        let last = nights.map(\.end).max() ?? 1_140
        start = min(first, 600) / 60 * 60
        let whole = (max(last, 1_140) + 59) / 60 * 60
        // An even number of hours, so that the last line is the edge of the chart.
        end = (whole - start) % 120 == 0 ? whole : whole + 60
    }

    /// The place of `minutes` from 0 at the top to 1 at the bottom.
    func place(_ minutes: Int) -> Double { Double(minutes - start) / Double(length) }
}
