import Foundation

/// How a pager's page moves to its place over time, as the pager plays it frame by frame.
protocol CalendarPageCurve: Sendable {

    /// The share of the way the page has come `time` after the move began, which may run past 1 when the page
    /// overshoots; `nil` once the move is over and the page lies in its place.
    func progress(at time: TimeInterval) -> Double?
}

// MARK: - Landing
extension CalendarPageCurve {

    /// `raw`, the curve's share at `time`, eased so that at `end` it lies exactly at its place instead of the hair the
    /// curve is short of or past it by there: a move cut off there would otherwise jump that hair in one frame. The
    /// correction grows with the cube of the time, so the curve's start and its overshoot are left as they are.
    static func landing(_ raw: Double, rawAtEnd: Double, time: TimeInterval, end: TimeInterval) -> Double {
        let share = min(max(time / end, 0), 1)
        return raw + (1 - rawAtEnd) * share * share * share
    }
}
