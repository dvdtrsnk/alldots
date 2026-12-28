import CoreKit

/// On which day an event ends, as its details show it.
enum EventSpan {

    /// The day the event ends when that is not the day it starts.
    static func lastDay(_ state: ItemDetailsState) -> String? {
        guard let first = state.date, let last = state.endDate, last > first else { return nil }
        return last
    }

    /// Ends the event on `day`, nil being the day it starts, at the time it ends now. The shared layer moves an end
    /// that would then be before the start.
    static func end(on day: String?, of state: ItemDetailsState) -> ItemDetailsAction? {
        (day ?? state.date).map { .setEnd(date: $0, time: nil) }
    }
}
