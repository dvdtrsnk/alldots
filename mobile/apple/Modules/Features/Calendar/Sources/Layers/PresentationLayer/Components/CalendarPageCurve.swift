import Foundation

/// How a pager's page moves to its place over time, as the pager plays it frame by frame.
protocol CalendarPageCurve: Sendable {

    /// The share of the way the page has come `time` after the move began, which may run past 1 when the page
    /// overshoots; `nil` once the move is over and the page lies in its place.
    func progress(at time: TimeInterval) -> Double?
}
