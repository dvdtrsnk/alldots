import CoreKit
import Foundation

/// The end of an event as it is typed next to its last day. The shared layer keeps the end after the start; which day a
/// typed time means is decided here.
enum EventSpan {

    private static let dayMinutes = 24 * 60
    private static let usualMinutes = 60

    /// From the start to the end over all its days; nil without both times.
    static func minutes(_ state: ItemDetailsState) -> Int? {
        guard let start = clock(state.timeFrom), let end = clock(state.timeTo) else { return nil }
        return days(state) * dayMinutes + end - start
    }

    /// The day the event ends when that is not the day it starts.
    static func lastDay(_ state: ItemDetailsState) -> String? { days(state) > 0 ? state.endDate : nil }

    /// Ends the event at the time of day `time`: the first one after the start, so a time before it is on the next day,
    /// or, for an event of a day or longer, on the last day it has. The time it starts at is no end.
    static func end(at time: String, of state: ItemDetailsState) -> ItemDetailsAction? {
        guard let first = state.date, let start = clock(state.timeFrom), let end = clock(time), end != start else {
            return nil
        }
        if (minutes(state) ?? 0) >= dayMinutes { return .setEnd(date: state.endDate ?? first, time: time) }
        return day(first, plus: end > start ? 0 : 1).map { .setEnd(date: $0, time: time) }
    }

    /// Ends the event on `day`; nil is the day it starts. An end that would then be before the start is an hour after
    /// it.
    static func end(on day: String?, of state: ItemDetailsState) -> ItemDetailsAction? {
        guard let first = state.date else { return nil }
        let last = day ?? first
        guard last == first, let start = clock(state.timeFrom), let end = clock(state.timeTo), end <= start else {
            return .setEnd(date: last, time: nil)
        }
        let usual = min(start + usualMinutes, dayMinutes)
        return .setEnd(date: last, time: String(format: "%02d:%02d", usual / 60, usual % 60))
    }

    // MARK: - Private
    private static func days(_ state: ItemDetailsState) -> Int {
        guard let first = state.date.flatMap(IsoDay.date), let last = state.endDate.flatMap(IsoDay.date) else {
            return 0
        }
        return max(IsoDay.calendar.dateComponents([.day], from: first, to: last).day ?? 0, 0)
    }

    private static func day(_ day: String, plus days: Int) -> String? {
        IsoDay.date(from: day)
            .flatMap { IsoDay.calendar.date(byAdding: .day, value: days, to: $0) }
            .map(IsoDay.string)
    }

    /// The minutes since midnight of `HH:mm`.
    private static func clock(_ time: String?) -> Int? {
        let parts = (time ?? "").split(separator: ":").compactMap { Int($0) }
        return parts.count == 2 ? parts[0] * 60 + parts[1] : nil
    }
}
