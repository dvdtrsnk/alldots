import CoreKit

/// What the hour grid shows of one day, compared to know whether the day has to be drawn again.
struct TimelineDayContent: Equatable {

    // MARK: - Carried
    /// A block the pointer carries or an event being made, on the part of it that falls on this day.
    struct Carried: Equatable {

        let item: CalendarItem
        let range: ClosedRange<Int>
    }

    // MARK: - Properties
    let day: CalDay
    var items: [CalendarItem] = []
    var sleep: [CalendarSleepPart] = []
    /// Up to when the day is over, in minutes; 0 for a day that has not begun.
    var passed = 0
    var selectedKey: String?
    /// The item being carried, whose place is left.
    var leftId: String?
    var targetId: String?
    var carried: Carried?
    var selectedNight: String?
}

/// What the grid draws of the sleep on one day: a part of a night, or its bedtime reminder.
enum CalendarSleepPart: Equatable {

    /// The evening part is labelled with the bedtime, the morning one with the time of waking.
    case band(CalendarSleep, ClosedRange<Int>, isEvening: Bool)
    case reminder(CalendarSleep, minutes: Int)

    var sleep: CalendarSleep {
        switch self {
        case .band(let sleep, _, _), .reminder(let sleep, _): sleep
        }
    }

    @MainActor var spoken: String {
        switch self {
        case .band(let sleep, _, _): sleep.spoken
        case .reminder(_, let minutes): CalendarItem.words("calendar.sleep.prep", CalendarFormats.clock(minutes))
        }
    }
}

// MARK: - Words
extension CalendarSleep {

    /// The night with its beginning and its end.
    @MainActor var spoken: String {
        String(
            format: String(localized: "calendar.sleep.night", bundle: .module), locale: .current,
            CalendarFormats.clock(bedMinutes), CalendarFormats.clock(wakeMinutes)
        )
    }
}

// MARK: - Sleep
extension CalendarDayState {

    /// The parts of the sleep on this day; while `drag` moves a night, that night where the shared layer cuts it.
    func sleepParts(dragging drag: CalendarSleepDrag?) -> [CalendarSleepPart] {
        let evening = drag.flatMap { date == $0.night ? .some($0.evening) : nil } ?? sleepEvening
        let morning = drag.flatMap { date == $0.morningDay ? .some($0.morning) : nil } ?? sleepMorning
        var parts: [CalendarSleepPart] = []
        for (sleep, isEvening) in [(evening, true), (morning, false)] {
            guard let sleep else { continue }
            if sleep.fromMinutes < sleep.toMinutes {
                parts.append(.band(sleep, sleep.fromMinutes...sleep.toMinutes, isEvening: isEvening))
            }
            if let minutes = sleep.prepMinutes { parts.append(.reminder(sleep, minutes: minutes)) }
        }
        return parts
    }
}

// MARK: - Range
extension CalendarItem {

    /// The minutes of `day` the item covers when it runs from `start` on `date` to `end` on `endDate`; nil when it is
    /// not on that day.
    static func range(
        from date: CalDay, _ start: Int, to endDate: CalDay, _ end: Int, on day: CalDay
    ) -> ClosedRange<Int>? {
        guard day >= date, day <= endDate else { return nil }
        let first = day == date ? start : 0
        let last = day == endDate ? end : CalendarFormats.minutesPerDay
        return first <= last ? first...last : nil
    }
}
