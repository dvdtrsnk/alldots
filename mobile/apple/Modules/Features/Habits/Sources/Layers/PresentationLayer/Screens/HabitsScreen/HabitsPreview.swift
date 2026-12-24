import CoreKit

/// Habits for previews and for tests that need a believable list: a daily one on a streak, a weekends-only one that
/// shows no gap on weekdays, and an ended one.
enum HabitsPreview {

    static let today = "2026-10-16"

    static var state: HabitsState {
        HabitsState(phase: .content, today: today, habits: [stretch, longRun, ended])
    }

    static let stretch = HabitRow(
        id: "series-stretch",
        name: "Stretch",
        ended: false,
        section: .today,
        currentStreak: 5,
        bestStreak: 12,
        doneCount: 40,
        rate30: 0.83,
        rate90: 0.7,
        rateAll: 0.72,
        weekdayRates: [0.9, 0.8, 0.8, 0.7, 0.7, 0.6, 0.5],
        lastDoneOn: "2026-10-15",
        todayMark: .pending,
        openDay: "2026-10-16",
        currentItemId: "item-stretch",
        days: stretchDays
    )

    static let longRun = HabitRow(
        id: "series-run",
        name: "Long run",
        ended: false,
        section: .running,
        currentStreak: 3,
        bestStreak: 6,
        doneCount: 9,
        rate30: 1,
        rate90: 0.9,
        rateAll: 0.9,
        weekdayRates: [nil, nil, nil, nil, nil, 0.9, 0.9],
        lastDoneOn: "2026-10-11",
        todayMark: nil,
        openDay: nil,
        currentItemId: "item-run",
        days: [
            HabitDayRow(date: "2026-09-27", mark: .done),
            HabitDayRow(date: "2026-10-03", mark: .done),
            HabitDayRow(date: "2026-10-04", mark: .skipped),
            HabitDayRow(date: "2026-10-10", mark: .done),
            HabitDayRow(date: "2026-10-11", mark: .done)
        ]
    )

    static let ended = HabitRow(
        id: "series-ended",
        name: nil,
        ended: true,
        section: .ended,
        currentStreak: 0,
        bestStreak: 4,
        doneCount: 8,
        rate30: nil,
        rate90: 0.5,
        rateAll: 0.5,
        weekdayRates: Array(repeating: nil, count: 7),
        lastDoneOn: "2026-08-02",
        todayMark: nil,
        openDay: nil,
        currentItemId: nil,
        days: []
    )

    private static var stretchDays: [HabitDayRow] {
        let first = HabitCalendar.epochDay("2026-09-20") ?? 0
        return (0..<27).map { offset in
            let mark: HabitMark = offset == 26 ? .pending : (offset % 7 == 3 ? .missed : .done)
            return HabitDayRow(date: HabitCalendar.day(epochDay: first + offset), mark: mark)
        }
    }
}
