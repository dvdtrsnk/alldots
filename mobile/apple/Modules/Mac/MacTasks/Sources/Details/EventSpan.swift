import CoreKit
import Foundation

/// How long an event lasts and on which day it ends, as its details show it.
enum EventSpan {

    private static let dayMinutes = 24 * 60

    /// From the start to the end over all its days; nil without both times.
    static func minutes(_ state: ItemDetailsState) -> Int? {
        guard let start = clock(state.timeFrom), let end = clock(state.timeTo) else { return nil }
        return days(state) * dayMinutes + end - start
    }

    /// The day the event ends when that is not the day it starts.
    static func lastDay(_ state: ItemDetailsState) -> String? { days(state) > 0 ? state.endDate : nil }

    /// Ends the event on `day`, nil being the day it starts, at the time it ends now. The shared layer moves an end
    /// that would then be before the start.
    static func end(on day: String?, of state: ItemDetailsState) -> ItemDetailsAction? {
        (day ?? state.date).map { .setEnd(date: $0, time: nil) }
    }

    // MARK: - Private
    private static func days(_ state: ItemDetailsState) -> Int {
        guard let first = state.date.flatMap(IsoDay.date), let last = state.endDate.flatMap(IsoDay.date) else {
            return 0
        }
        return max(IsoDay.calendar.dateComponents([.day], from: first, to: last).day ?? 0, 0)
    }

    /// The minutes since midnight of `HH:mm`.
    private static func clock(_ time: String?) -> Int? {
        let parts = (time ?? "").split(separator: ":").compactMap { Int($0) }
        return parts.count == 2 ? parts[0] * 60 + parts[1] : nil
    }
}
